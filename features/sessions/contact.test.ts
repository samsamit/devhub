// How a session may reach the person (docs/specs/room-one-chat.md 3.2): its
// `contact`. `all` (the default) asks and its turns are news; `asks` (a room's
// lead) asks, and only a failure is news; `permissions` (a room's member)
// never asks a question and none of its turns are news. Permissions always
// reach the person: only they can approve one.

import { migrate, openDatabase, type DatabaseSync, type VerbContext } from "@dev-hub/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { SessionSummary } from "./chat.ts";
import { createFakeQuery, sdk, type FakeRun } from "./fake-sdk.ts";
import { createSessionsFeature } from "./manifest.ts";

const PROJECT = { id: "p1", name: "repo", path: "/work/repo", addedAt: "2026-01-01T00:00:00Z" };

let db: DatabaseSync;
let fake: ReturnType<typeof createFakeQuery>;
let feature: ReturnType<typeof createSessionsFeature>;
let ctx: VerbContext;

const make = () => createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude" });

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db, [createSessionsFeature()]);
  fake = createFakeQuery();
  feature = make();
  ctx = { db, emit: () => {}, call: async () => ({ projects: [PROJECT] }) };
  vi.stubEnv("DEV_HUB_SHUTDOWN_WAIT_MS", "");
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  await feature.stop?.("shutdown");
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function verb<T = Record<string, unknown>>(
  name: string,
  input: unknown,
  as: VerbContext = ctx,
): Promise<T> {
  const v = feature.verbs.find((x) => x.name === `sessions.${name}`)!;
  return v.output.parse(await v.run(v.input.parse(input), as)) as T;
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const lastRun = (): FakeRun => fake.runs.at(-1)!;
const get = async (id: string) =>
  (await verb<{ sessions: SessionSummary[] }>("list", {})).sessions.find((s) => s.id === id)!;

const ROLE = {
  name: "critic",
  prompt: "You critique.",
  systemPrompt: "replace" as const,
  tools: ["Read", "AskUserQuestion"],
  agent: "dev-hub:critic",
};

/** A session the person follows (opened once), its first turn running. */
async function running(input: Record<string, unknown> = {}) {
  const { session } = await verb<{ session: SessionSummary }>("start", {
    projectId: "p1",
    prompt: "Go",
    ...input,
  });
  const run = lastRun();
  run.push(sdk.init(`claude-${session.id}`));
  await settle();
  await verb("viewing", { window: "w", ids: [session.id] });
  await verb("viewing", { window: "w", ids: [] });
  return { session, run };
}

async function finish(run: FakeRun) {
  run.push(sdk.assistant("m1", [sdk.text("Done.")]));
  run.push(sdk.result("r1", false));
  await settle();
}

describe("contact", () => {
  it("is `all` unless the start names another, and is carried on the summary", async () => {
    const plain = await running();
    expect(plain.session.contact).toBe("all");
    const member = await running({ contact: "permissions" });
    expect(member.session.contact).toBe("permissions");
  });

  it("`permissions` launches without AskUserQuestion, even when the role lists it", async () => {
    const { session, run } = await running({ contact: "permissions", role: ROLE });
    const main = run.options.agents?.["role-critic"];
    expect(main?.disallowedTools).toContain("AskUserQuestion");
    expect(run.options.disallowedTools).toContain("AskUserQuestion");
    // Should the CLI ask anyway, the host refuses it rather than asking the person.
    const answer = await run.ask("AskUserQuestion", {
      questions: [{ question: "Which?", header: "Pick", multiSelect: false, options: [] }],
    });
    expect(answer).toMatchObject({ behavior: "deny" });
    expect((await get(session.id)).status).not.toBe("waiting");
  });

  it("`asks` and `all` keep AskUserQuestion", async () => {
    for (const contact of ["asks", "all"]) {
      const { run } = await running({ contact });
      expect(run.options.disallowedTools ?? []).not.toContain("AskUserQuestion");
    }
  });

  it("`permissions` still asks the person for a permission", async () => {
    const { session, run } = await running({ contact: "permissions" });
    void run.ask("Bash", { command: "rm -rf build" });
    await vi.waitFor(async () => expect((await get(session.id)).status).toBe("waiting"));
  });

  it("`permissions`: neither a finished nor a failed turn makes it unread", async () => {
    const done = await running({ contact: "permissions" });
    await finish(done.run);
    expect((await get(done.session.id)).unread).toBe(false);
    const failed = await running({ contact: "permissions" });
    failed.run.fail(new Error("boom"));
    await vi.waitFor(async () => expect((await get(failed.session.id)).status).toBe("error"));
    expect((await get(failed.session.id)).unread).toBe(false);
  });

  it("`asks`: a failure makes it unread, a finished turn doesn't", async () => {
    const done = await running({ contact: "asks" });
    await finish(done.run);
    expect((await get(done.session.id)).unread).toBe(false);
    const failed = await running({ contact: "asks" });
    failed.run.fail(new Error("boom"));
    await vi.waitFor(async () =>
      expect(await get(failed.session.id)).toMatchObject({ status: "error", unread: true }),
    );
  });

  it("is the person's alone: on start, and setContact", async () => {
    const agent = { ...ctx, caller: "agent" as const };
    await expect(
      verb("start", { projectId: "p1", prompt: "Go", contact: "all" }, agent),
    ).rejects.toThrow(/only the user/);
    expect(feature.verbs.find((v) => v.name === "sessions.setContact")?.agents).toBe(false);
  });

  it("setContact changes it, and the next launch follows", async () => {
    const { session, run } = await running();
    await finish(run);
    const { session: set } = await verb<{ session: SessionSummary }>("setContact", {
      id: session.id,
      contact: "permissions",
    });
    expect(set.contact).toBe("permissions");
    await verb("stop", { id: session.id });
    await settle();
    await verb("send", { id: session.id, text: "Again" });
    await settle();
    expect(lastRun().options.disallowedTools).toContain("AskUserQuestion");
  });
});

describe("markUnread unlessViewed", () => {
  it("marks it unread unless a focused window shows it", async () => {
    const { session, run } = await running({ contact: "asks" });
    await finish(run);
    await verb("viewing", { window: "w", ids: [session.id] });
    await verb("markUnread", { id: session.id, unlessViewed: true });
    expect((await get(session.id)).unread).toBe(false);
    await verb("viewing", { window: "w", ids: [] });
    await verb("markUnread", { id: session.id, unlessViewed: true });
    expect((await get(session.id)).unread).toBe(true);
  });
});
