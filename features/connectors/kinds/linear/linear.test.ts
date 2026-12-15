// The Linear kind's pieces below the engine: the client's failures and what
// they may say, how an issue becomes a record, and the check script, on the
// fake Linear. The verbs and the engine are tested end to end in
// app/connectors*.test.ts with the real tickets feature.

import { describe, expect, it } from "vite-plus/test";
import { ConnectorError } from "../../engine/kind.ts";
import { runCheck } from "./check.ts";
import { request, type Fetch } from "./client.ts";
import { createFakeLinear } from "./fake-linear.ts";
import { createLinearKind } from "./kind.ts";

const KEY = "lin_api_UNITTESTKEY000000000000";
const key = { reveal: () => KEY };
const now = () => Date.parse("2026-11-30T09:00:00Z");

function fake() {
  const linear = createFakeLinear({ now });
  linear.addKey(KEY);
  linear.addTeam("ENG", "Engineering");
  return linear;
}

const fails = async (promise: Promise<unknown>) => {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ConnectorError);
  return error as ConnectorError;
};

describe("the client", () => {
  it("sends the key bare, as a personal API key", async () => {
    const linear = fake();
    const { data } = await request(linear.fetch, key, "Viewer", {}, now);
    expect(data.organization.name).toBe("Acme");
    expect(linear.requests[0]!.bare).toBe(true);
  });

  it("says why it failed, in words that hold no part of the key", async () => {
    const linear = fake();
    const cases = [
      ["network", "network", "Linear can't be reached"],
      ["server", "network", "Linear answered with an error (HTTP 503)"],
      ["rate", "rate", "Linear's rate limit"],
      ["refused", "key", "Linear refused the key"],
      ["errors", "source", "Linear answered with an error: Something broke for [secret]"],
    ] as const;
    for (const [failure, kind, message] of cases) {
      linear.fail(failure);
      const error = await fails(request(linear.fetch, key, "Teams", {}, now));
      expect([error.kind, error.message]).toEqual([kind, message]);
    }
  });

  it("takes Retry-After for a rate limit", async () => {
    const linear = fake();
    linear.fail("rate");
    const error = await fails(request(linear.fetch, key, "Teams", {}, now));
    expect(error.retryAt).toBe(now() + 120_000);
  });

  it("refuses an answer of another shape", async () => {
    const odd: Fetch = async () => ({
      status: 200,
      headers: { get: () => null },
      text: async () => JSON.stringify({ data: { viewer: { id: 1 } } }),
    });
    const error = await fails(request(odd, key, "Viewer", {}, now));
    expect(error.message).toMatch(/isn't what dev-hub expects/);
  });
});

describe("the Linear kind", () => {
  const kind = createLinearKind();
  const conn = (linear: ReturnType<typeof fake>, userId = "") => ({
    id: "linear-acme",
    values: {},
    learned: { userId },
    secret: async () => key,
    fetch: linear.fetch,
    now,
    folder: "/tmp",
  });

  it("orders a team's states by type then position, unknown types last", async () => {
    const linear = fake();
    linear.addState("ENG", { name: "Odd", type: "something_new", position: 0 });
    const [team] = await kind.targets(conn(linear));
    expect(team!.states!.map((s) => [s.name, s.category])).toEqual([
      ["Triage", "open"],
      ["Backlog", "open"],
      ["Todo", "open"],
      ["In Progress", "open"],
      ["In Review", "open"],
      ["Done", "done"],
      ["Canceled", "done"],
      // Types Linear has that the order doesn't name sort last, by position.
      ["Odd", "open"],
      ["Duplicate", "done"],
    ]);
  });

  it("lets an issue in by the rule only when it is open, and marks the trash and moves gone", async () => {
    const linear = fake();
    const me = linear.addKey("other", "Bob");
    const [team] = await kind.targets(conn(linear));
    const link = (rule: Record<string, string>) => ({ target: team!.id, rule, states: [] });
    const issue = linear.addIssue("ENG", { title: "t", assignee: me, labels: ["Bug"] });
    const read = async (rule: Record<string, string>, userId = "") =>
      (await kind.get(conn(linear, userId), link(rule), [issue.id])).records[0]!;
    expect((await read({ whose: "anyone" })).matches).toBe(true);
    expect((await read({ whose: "me" }, "nobody")).matches).toBe(false);
    expect((await read({ whose: "me" }, me.id)).matches).toBe(true);
    expect((await read({ whose: "anyone", label: "bug" })).matches).toBe(true);
    expect((await read({ whose: "anyone", label: "feature" })).matches).toBe(false);
    linear.archive(issue.id);
    expect((await read({ whose: "anyone" })).matches).toBe(false);
    linear.trash(issue.id);
    expect((await read({ whose: "anyone" })).gone).toEqual({
      why: "deleted",
      note: "Deleted in Linear",
    });
  });
});

describe("the check script", () => {
  it("sends only queries, reports shapes, and never prints the key", async () => {
    const linear = fake();
    linear.addIssue("ENG", { title: "One" });
    const lines: string[] = [];
    const ok = await runCheck({ key: KEY, fetch: linear.fetch, out: (l) => lines.push(l), now });
    expect(ok).toBe(true);
    const text = lines.join("\n");
    expect(text).toContain("Viewer: shape as expected");
    expect(text).toContain("team ENG (Engineering): state types triage, backlog, unstarted");
    expect(text).not.toContain(KEY);
    // Every operation is one of the client's queries, never a mutation.
    expect(new Set(linear.requests.map((r) => r.operation))).toEqual(
      new Set(["Viewer", "Teams", "Issues", "Comments"]),
    );
  });

  it("reports a refused key without the key", async () => {
    const linear = fake();
    const lines: string[] = [];
    const ok = await runCheck({
      key: "lin_api_nope",
      fetch: linear.fetch,
      out: (l) => lines.push(l),
      now,
    });
    expect(ok).toBe(false);
    expect(lines.join("\n")).toBe("Viewer: FAILED: Linear refused the key");
  });
});
