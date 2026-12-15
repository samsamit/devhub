// An enrichment end to end (docs/specs/enrichment.md): the sample pages
// command (a fake of a review tool) made by the person in Settings fills a
// project's Triage, Plan and PR link fields with the tabs each ticket has
// published, on a timer, at once on Refresh, when a ticket moves and when its
// session's turn ends; the fields are read-only to everyone else, agents can
// neither set the command nor point it at a field, and a changed command
// stops it until the person confirms it.

import { createRequire } from "node:module";
import { appendFileSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { cleanUp, linearHub, linearInstalled, MINUTE } from "./connectors-harness.ts";

afterEach(cleanUp);

type Docs = Record<string, { triage?: boolean; approach?: boolean; pr?: boolean }>;
const BASE = "https://review.example.app/p";

const STRUCTURE = {
  states: [
    { name: "todo", category: "open" },
    { name: "doing", category: "open" },
    { name: "done", category: "done" },
  ],
  fields: [
    { name: "description", label: "Description", type: "markdown", options: "" },
    { name: "plan", label: "Plan", type: "link", options: "" },
    { name: "triage", label: "Triage", type: "link", options: "" },
    { name: "reviewplan", label: "Review plan", type: "link", options: "" },
    { name: "pr", label: "PR", type: "link", options: "" },
  ],
};

async function pagesHub(
  docs: Docs & Record<string, { leak?: boolean }>,
  extra: { args?: string[]; secret?: string } = {},
) {
  const h = await linearHub();
  // Copied, so a test may change the command's file without touching the repo's sample.
  const sample = createRequire(import.meta.url).resolve(
    "@dev-hub/feature-connectors/pages-enrichment",
  );
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dev-hub-pages-")));
  const command = join(dir, "pages-enrichment.mjs");
  writeFileSync(command, readFileSync(sample), { mode: 0o755 });
  const file = join(dir, "pages.json");
  const write = (all: object) => writeFileSync(file, JSON.stringify(all));
  write(docs);
  await h.call("hub.customise", {
    project: h.projectId,
    feature: "tickets",
    name: "structure",
    document: STRUCTURE,
  });
  const ticket = async (title: string) =>
    (
      await h.call<{ ticket: { id: string; key: string } }>("tickets.create", {
        projectId: h.projectId,
        title,
      })
    ).ticket;
  const one = await ticket("Published triage and plan");
  const two = await ticket("Nothing published");
  const { connection } = await h.call<{
    connection: { id: string; label: string; enriches: { name: string }[] | null };
  }>("connectors.add", {
    kind: "custom",
    label: "Review pages",
    values: { command, args: ["--file", file, ...(extra.args ?? []), "--base", BASE] },
    ...(extra.secret ? { secret: extra.secret } : {}),
  });
  const fields = async (key: string) => (await h.ticket(key)).fields;
  /** Waits until the enrichment has answered for `n` tickets more than before. */
  const answered = async (before: number, n = 1) =>
    vi.waitFor(
      () =>
        expect(
          h.events.filter((e) => e.type === "connectors.enriched").length,
        ).toBeGreaterThanOrEqual(before + n),
      { timeout: 5_000 },
    );
  const count = () => h.events.filter((e) => e.type === "connectors.enriched").length;
  const enrich = () =>
    h.call<{ enrichment: { id: string; fields: { name: string; field: string | null }[] } }>(
      "connectors.enrich",
      {
        projectId: h.projectId,
        connectionId: connection.id,
        fields: { triage: "triage", plan: "reviewplan", pr: "pr" },
      },
    );
  return { h, command, file, write, one, two, connection, fields, answered, count, enrich };
}

describe.skipIf(!linearInstalled)(
  "connectors: an enrichment fills fields from the person's command",
  () => {
    it("shows a link to each published tab, and none for a ticket without one", async () => {
      const c = await pagesHub({});
      c.write({ "T-1": { triage: true, approach: true } });
      expect(c.connection.enriches?.map((e) => e.name)).toEqual(["triage", "plan", "pr"]);
      const before = c.count();
      const { enrichment } = await c.enrich();
      expect(enrichment.fields).toEqual([
        { name: "triage", label: "Triage", field: "triage" },
        { name: "plan", label: "Plan", field: "reviewplan" },
        { name: "pr", label: "PR", field: "pr" },
      ]);
      await c.answered(before, 2);
      expect(await c.fields("T-1")).toEqual({
        triage: `${BASE}/T-1?tab=triage`,
        reviewplan: `${BASE}/T-1`,
      });
      expect(await c.fields("T-2")).toEqual({});
      const ticket = await c.h.ticket("T-1");
      expect((ticket as unknown as { enriched: unknown }).enriched).toEqual([
        {
          feature: "connectors",
          owner: enrichment.id,
          label: "Review pages",
          fields: ["pr", "reviewplan", "triage"],
        },
      ]);
      const { tickets } = await c.h.call<{
        tickets: { ticketId: string; statuses: { label: string; error: string | null }[] }[];
      }>("connectors.enriched", { projectId: c.h.projectId, ticketId: "T-2" });
      expect(tickets.map((t) => t.ticketId)).toEqual([c.two.id]);
      const all = await c.h.call<{ tickets: object[] }>("connectors.enriched", {
        projectId: c.h.projectId,
      });
      expect(all.tickets).toHaveLength(2);
      expect(tickets[0]!.statuses).toEqual([
        expect.objectContaining({
          label: "Review pages",
          error: null,
          checkedAt: expect.any(String),
        }),
      ]);
      const { enrichments } = await c.h.call<{ enrichments: object[] }>("connectors.enrichments", {
        projectId: c.h.projectId,
      });
      expect(enrichments).toEqual([
        expect.objectContaining({ label: "Review pages", tickets: 2, failing: 0, error: null }),
      ]);
    });

    it("a newly published tab appears within one interval, or at once on Refresh", async () => {
      const c = await pagesHub({});
      const before = c.count();
      await c.enrich();
      await c.answered(before, 2);
      // Refresh asks now, and waits for the answer.
      c.write({ "T-2": { pr: true } });
      const { statuses } = await c.h.call<{ statuses: { error: string | null }[] }>(
        "connectors.refreshTicket",
        { projectId: c.h.projectId, ticketId: "T-2" },
      );
      expect(statuses[0]!.error).toBeNull();
      expect(await c.fields("T-2")).toEqual({ pr: `${BASE}/T-2?tab=pr` });
      // The next round, one interval (the connection's 5 minutes) on.
      c.write({ "T-1": { approach: true }, "T-2": { pr: true } });
      const later = c.count();
      c.h.pass(5 * MINUTE);
      await c.answered(later, 2);
      expect(await c.fields("T-1")).toEqual({ reviewplan: `${BASE}/T-1` });
      // A tab taken down clears its field.
      c.write({});
      await c.h.call("connectors.refreshTicket", { projectId: c.h.projectId, ticketId: "T-1" });
      expect(await c.fields("T-1")).toEqual({});
    });

    it("asks at once when a ticket's state changes, and a closed ticket keeps its links", async () => {
      const c = await pagesHub({});
      const before = c.count();
      await c.enrich();
      await c.answered(before, 2);
      c.write({ "T-1": { triage: true } });
      const moved = c.count();
      await c.h.call("tickets.update", {
        projectId: c.h.projectId,
        ticketId: "T-1",
        state: "doing",
      });
      await c.answered(moved);
      expect(await c.fields("T-1")).toEqual({ triage: `${BASE}/T-1?tab=triage` });
      // Closed: no longer asked, and what it showed stays.
      c.write({});
      await c.h.call("tickets.update", {
        projectId: c.h.projectId,
        ticketId: "T-1",
        state: "done",
      });
      const closed = c.count();
      c.h.pass(5 * MINUTE);
      await c.answered(closed, 1);
      expect(await c.fields("T-1")).toEqual({ triage: `${BASE}/T-1?tab=triage` });
    });

    it("asks when one of the ticket's sessions ends its turn", async () => {
      const c = await pagesHub({});
      const before = c.count();
      await c.enrich();
      await c.answered(before, 2);
      c.write({ "T-2": { approach: true } });
      const { session: started } = await c.h.call<{ session: { id: string } }>("tickets.start", {
        projectId: c.h.projectId,
        ticketId: "T-2",
      });
      // The fake SDK ends no turn by itself: the session's turn is told as the host tells it.
      const session = { id: started.id, projectId: c.h.projectId };
      c.h.ctx.emit({ type: "sessions.upserted", session: { ...session, status: "running" } });
      const asked = c.count();
      c.h.ctx.emit({ type: "sessions.upserted", session: { ...session, status: "idle" } });
      await c.answered(asked);
      expect(await c.fields("T-2")).toEqual({ reviewplan: `${BASE}/T-2` });
    });

    it("its fields are read-only to everyone, and only the person sets it up", async () => {
      const c = await pagesHub({ "T-1": { approach: true } });
      const before = c.count();
      await c.enrich();
      await c.answered(before, 2);
      const set = {
        projectId: c.h.projectId,
        ticketId: "T-1",
        fields: { reviewplan: "docs/x.md" },
      };
      await expect(c.h.call("tickets.setFields", set)).rejects.toThrow(/filled by Review pages/);
      await expect(c.h.agent.call!("tickets.setFields", set)).rejects.toThrow(
        /filled by Review pages/,
      );
      // No agent can set or change the command, nor point its values at another field.
      const id = c.connection.id;
      for (const [verb, input] of [
        ["connectors.add", { kind: "custom", values: { command: c.command } }],
        ["connectors.edit", { id }],
        [
          "connectors.enrich",
          { projectId: c.h.projectId, connectionId: id, fields: { plan: "plan" } },
        ],
        ["connectors.unenrich", { projectId: c.h.projectId, connectionId: id }],
        [
          "tickets.enrich",
          { projectId: c.h.projectId, feature: "connectors", owner: "x", label: "x", fields: [] },
        ],
      ] as const) {
        await expect(c.h.agent.call!(verb, input)).rejects.toThrow(/user's|agents can't/);
      }
      // Agents may read and refresh.
      await c.h.agent.call!("connectors.refreshTicket", {
        projectId: c.h.projectId,
        ticketId: "T-1",
      });
      // The person's setup is checked: a value the command lacks, a field the project lacks.
      const enrich = (fields: object) =>
        c.h.call("connectors.enrich", { projectId: c.h.projectId, connectionId: id, fields });
      await expect(enrich({ nope: "pr" })).rejects.toThrow(/no value "nope"/);
      await expect(enrich({ pr: "nope" })).rejects.toThrow(/no field "nope"/);
      await expect(enrich({ pr: "pr", triage: "pr" })).rejects.toThrow(/one value only/);
      // A connection in use as an enrichment can't be removed.
      await expect(c.h.call("connectors.remove", { id })).rejects.toThrow(/as an enrichment/);
    });

    it("removing it hands the fields back, values kept; changing the mapping releases a field", async () => {
      const c = await pagesHub({ "T-1": { triage: true, approach: true } });
      const before = c.count();
      await c.enrich();
      await c.answered(before, 2);
      await c.h.call("connectors.enrich", {
        projectId: c.h.projectId,
        connectionId: c.connection.id,
        fields: { plan: "reviewplan", triage: null, pr: "pr" },
      });
      await c.h.call("tickets.setFields", {
        projectId: c.h.projectId,
        ticketId: "T-1",
        fields: { triage: null },
      });
      expect(
        (
          await c.h.call<{ removed: boolean }>("connectors.unenrich", {
            projectId: c.h.projectId,
            connectionId: c.connection.id,
          })
        ).removed,
      ).toBe(true);
      const ticket = await c.h.ticket("T-1");
      expect(ticket.fields).toEqual({ reviewplan: `${BASE}/T-1` });
      expect(ticket).not.toHaveProperty("enriched");
      await c.h.call("tickets.setFields", {
        projectId: c.h.projectId,
        ticketId: "T-1",
        fields: { reviewplan: null },
      });
    });

    it("a failing answer is the ticket's; a changed command stops it until the person confirms it", async () => {
      const c = await pagesHub({});
      c.write({ signedOut: true });
      const before = c.count();
      await c.enrich();
      await c.answered(before, 1);
      const { enrichments } = await c.h.call<{ enrichments: { error: string | null }[] }>(
        "connectors.enrichments",
        { projectId: c.h.projectId },
      );
      expect(enrichments[0]!.error).toMatch(/not signed in/);
      // Confirming the connection (the person's edit) asks again.
      c.write({ "T-1": { pr: true } });
      await c.h.call("connectors.edit", { id: c.connection.id });
      await vi.waitFor(async () =>
        expect(await c.fields("T-1")).toEqual({ pr: `${BASE}/T-1?tab=pr` }),
      );
      // The file changes: nothing runs until the person confirms it.
      appendFileSync(c.command, "\n// changed by someone\n");
      c.write({});
      const { statuses } = await c.h.call<{ statuses: { error: string | null }[] }>(
        "connectors.refreshTicket",
        { projectId: c.h.projectId, ticketId: "T-1" },
      );
      expect(statuses[0]!.error).toMatch(/command changed/);
      expect(await c.fields("T-1")).toEqual({ pr: `${BASE}/T-1?tab=pr` });
      const { connections } = await c.h.call<{ connections: { state: string }[] }>(
        "connectors.connections",
        {},
      );
      expect(connections[0]!.state).toBe("changed");
      await c.h.call("connectors.edit", { id: c.connection.id });
      await vi.waitFor(async () => expect(await c.fields("T-1")).toEqual({}));
    });

    it("removed while it asks: the answer under way writes nothing, and the fields stay free", async () => {
      const c = await pagesHub({}, { args: ["--delay", "600"] });
      const before = c.count();
      await c.enrich();
      await c.answered(before, 2);
      c.write({ "T-1": { pr: true } });
      const asking = c.h
        .call("connectors.refreshTicket", { projectId: c.h.projectId, ticketId: "T-1" })
        .catch(() => null);
      await new Promise((r) => setTimeout(r, 150));
      await c.h.call("connectors.unenrich", {
        projectId: c.h.projectId,
        connectionId: c.connection.id,
      });
      await asking;
      const ticket = await c.h.ticket("T-1");
      expect(ticket).not.toHaveProperty("enriched");
      await c.h.call("tickets.setFields", {
        projectId: c.h.projectId,
        ticketId: "T-1",
        fields: { pr: "https://example.com/mine" },
      });
    });

    it("refuses a value its field can't take, as that ticket's failure", async () => {
      const c = await pagesHub(
        { "T-1": { pr: true } },
        { args: ["--base", "javascript:alert(1)//x"] },
      );
      const before = c.count();
      await c.enrich();
      await c.answered(before, 2);
      expect(await c.fields("T-1")).toEqual({});
      const { tickets } = await c.h.call<{ tickets: { statuses: { error: string | null }[] }[] }>(
        "connectors.enriched",
        { projectId: c.h.projectId, ticketId: "T-1" },
      );
      expect(tickets[0]!.statuses[0]!.error).toMatch(/can't be used: .*is neither/);
    });

    it("never puts the connection's secret in a field", async () => {
      const secret = "s3cr3t-token-value";
      const c = await pagesHub({ "T-1": { approach: true, leak: true } }, { secret });
      const before = c.count();
      await c.enrich();
      await c.answered(before, 2);
      expect(await c.fields("T-1")).toEqual({ reviewplan: `${BASE}/T-1#[secret]` });
      expect(JSON.stringify(c.h.events)).not.toContain(secret);
    });

    it("a field the ticket source fills can't become an enrichment's", async () => {
      const c = await pagesHub({ "T-1": { approach: true } });
      await c.h.call("tickets.adopt", {
        projectId: c.h.projectId,
        feature: "tracker",
        label: "Tracker",
        items: [
          {
            sourceId: "x1",
            key: "ENG-1",
            title: "Synced",
            state: "todo",
            fields: { reviewplan: "https://tracker.example/1" },
          },
        ],
      });
      await expect(c.enrich()).rejects.toThrow(/reviewplan is Tracker's/);
    });
  },
);
