// Tickets (D18, slice 1a) end to end, wired as the composition root wires
// them: real projects, harness, lead and sessions on a fake Agent SDK, with a
// ticket session's own `devhub` server called as Claude would call it. Runs
// only while `tickets` is installed, so removing the feature keeps the suite green.

import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEventBus,
  createRegistry,
  createVerbContext,
  migrate,
  openDatabase,
  resolveEnabled,
  type Feature,
} from "@dev-hub/core";
import { createSessionsFeature } from "@dev-hub/feature-sessions";
import {
  createFakeQuery,
  fakeCatalog,
  sdk,
  type FakeRun,
} from "@dev-hub/feature-sessions/fake-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { installedNames, loadFeatures } from "./hub.ts";

const installed = await loadFeatures(installedNames());
const runs = (name: string) =>
  resolveEnabled(installed, [name]).features.some((f) => f.name === name);
const ticketsInstalled = runs("tickets") && runs("lead");

type Ticket = { id: string; key: string; title: string; state: string; fields: object };

const homes: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

async function ticketsHub() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "dev-hub-tickets-e2e-")));
  homes.push(home);
  vi.stubEnv("CLAUDE_CONFIG_DIR", join(home, "claude-home"));
  vi.stubEnv("DEV_HUB_HOME", home);
  const fake = createFakeQuery(fakeCatalog, { email: "a@example.com" } as never);
  const sessions = createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude" });
  const { createLeadFeature } = (await import("@dev-hub/feature-lead" as string)) as {
    createLeadFeature: (o: { dir: () => string }) => Feature;
  };
  const lead = createLeadFeature({ dir: () => join(home, "lead") });
  const others = await loadFeatures(
    installedNames().filter((n) => !["sessions", "lead"].includes(n)),
  );
  const all = [...others, sessions, lead];
  const features = resolveEnabled(
    all,
    all.map((f) => f.name),
  ).features;
  const registry = createRegistry(features);
  const db = openDatabase(":memory:");
  migrate(db, features);
  const bus = createEventBus();
  const ctx = createVerbContext({ registry, db, bus });
  // The runtime wires `on` handlers; this hub has none, so rooms' events are handed to
  // tickets here, and `settled` waits for what they started.
  const tickets = features.find((f) => f.name === "tickets")!;
  const heard: Promise<unknown>[] = [];
  bus.subscribe((event) => {
    const handler = event.type.startsWith("rooms.") ? tickets.on?.[event.type] : undefined;
    if (handler) heard.push(Promise.resolve(handler(event, ctx)));
  });
  const settled = () => Promise.all(heard.splice(0));
  const call = async <T = Record<string, any>>(name: string, input: unknown) =>
    (await ctx.call!(name, input)) as T;
  const project = async (name: string) => {
    mkdirSync(join(home, name));
    const out = await call<{ project: { id: string } }>("projects.add", { path: join(home, name) });
    return out.project.id;
  };
  const runOf = (sessionId: string): FakeRun =>
    fake.runs.findLast((r) => r.options.env?.DEV_HUB_SESSION_ID === sessionId)!;
  return { home, ctx, call, project, runOf, settled, startTickets: () => tickets.start!(ctx) };
}

/** A session's `devhub` server, called as Claude calls its tools. */
async function toolsOf(run: FakeRun) {
  await vi.waitFor(() => expect(run.mcpServers.devhub).toBeDefined());
  const server = run.mcpServers.devhub as McpSdkServerConfigWithInstance;
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.instance.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    return {
      isError: Boolean(result.isError),
      text: (result.content as { text: string }[])[0]!.text,
    };
  };
  return { client, call };
}

describe.skipIf(!ticketsInstalled)("tickets", () => {
  it("keeps the link of an archived session when it starts (the sweep drops only deleted ones)", async () => {
    const h = await ticketsHub();
    const projectId = await h.project("work");
    const { ticket } = await h.call<{ ticket: Ticket }>("tickets.create", {
      projectId,
      title: "A",
    });
    const { session } = await h.call<{ session: { id: string } }>("tickets.start", {
      projectId,
      ticketId: ticket.id,
    });
    await h.call("sessions.archive", { id: session.id });
    await h.startTickets();
    const got = await h.call<{ ticket: { sessionIds: string[] } }>("tickets.get", {
      projectId,
      ticketId: ticket.id,
    });
    expect(got.ticket.sessionIds).toEqual([session.id]);
    // Deleted, it goes.
    await h.call("sessions.remove", { id: session.id });
    await h.startTickets();
    const after = await h.call<{ ticket: { sessionIds: string[] } }>("tickets.get", {
      projectId,
      ticketId: ticket.id,
    });
    expect(after.ticket.sessionIds).toEqual([]);
  });

  it("a ticket session's system prompt carries its ticket; a link takes effect at the next launch (T-63)", async () => {
    const h = await ticketsHub();
    const projectId = await h.project("work");
    const { ticket } = await h.call<{ ticket: Ticket }>("tickets.create", {
      projectId,
      title: "Export invoices",
    });
    const { session } = await h.call<{ session: { id: string } }>("tickets.start", {
      projectId,
      ticketId: ticket.id,
    });
    const appended = (id: string) =>
      (h.runOf(id).options.systemPrompt as { append?: string } | undefined)?.append;
    expect(appended(session.id)).toMatch(/^# dev-hub session brief/);
    expect(appended(session.id)).toContain(`- key: "${ticket.key}"`);
    expect(appended(session.id)).toContain('- title: "Export invoices"');
    const { brief } = await h.call<{ brief: { text: string } }>("sessions.brief", {
      id: session.id,
    });
    expect(brief.text).toBe(appended(session.id));

    // A plain session linked while it runs keeps its prompt until it launches again.
    const { session: plain } = await h.call<{ session: { id: string } }>("sessions.start", {
      projectId,
      prompt: "Hi",
    });
    expect(appended(plain.id)).toBeUndefined();
    await h.call("tickets.link", { projectId, sessionId: plain.id, ticketId: ticket.id });
    expect(appended(plain.id)).toBeUndefined();
    await h.call("sessions.stop", { id: plain.id });
    await h.call("sessions.send", { id: plain.id, text: "Again" });
    expect(appended(plain.id)).toContain(`- key: "${ticket.key}"`);
    // Unlinked, its next launch has no brief.
    await h.call("tickets.link", { projectId, sessionId: plain.id, ticketId: null });
    await h.call("sessions.stop", { id: plain.id });
    await h.call("sessions.send", { id: plain.id, text: "Third" });
    expect(appended(plain.id)).toBeUndefined();
    expect((await h.call<{ brief: unknown }>("sessions.brief", { id: plain.id })).brief).toBeNull();
  });

  it("a ticket session writes only its own ticket's fields and thread, and not once unlinked", async () => {
    const h = await ticketsHub();
    const projectId = await h.project("work");
    // The project opts in to a comment thread (slice 2) through core's customisation verb.
    const { customisation } = await h.call<{ customisation: { document: { fields: object[] } } }>(
      "hub.customise",
      {
        project: projectId,
        feature: "tickets",
        name: "structure",
        document: {
          states: [
            { name: "todo", category: "open" },
            { name: "done", category: "done" },
          ],
          fields: [
            { name: "description", label: "Description", type: "markdown", options: "" },
            { name: "discussion", label: "Discussion", type: "comments", options: "" },
          ],
        },
      },
    );
    expect(customisation.document.fields).toHaveLength(2);
    const { ticket } = await h.call<{ ticket: Ticket }>("tickets.create", {
      projectId,
      title: "Export",
    });
    const { ticket: other } = await h.call<{ ticket: Ticket }>("tickets.create", {
      projectId,
      title: "Other",
    });
    const { session } = await h.call<{ session: { id: string } }>("tickets.start", {
      projectId,
      ticketId: ticket.id,
    });
    const run = h.runOf(session.id);
    // The first turn already has the tool: the binding went in with the start.
    const tools = await toolsOf(run);
    expect(await run.allows("mcp__devhub__tickets_setFields")).toBe(true);
    const { tools: listed } = await tools.client.listTools();
    const setFields = listed.find((t) => t.name === "tickets_setFields")!;
    expect(Object.keys(setFields.inputSchema.properties ?? {})).toEqual(["fields"]);
    // tickets_get is bound to its project: its own ticket needs no ids (LOCAL-58), and it
    // reads the project's other tickets by key (LOCAL-64), never another project's.
    const getTool = listed.find((t) => t.name === "tickets_get")!;
    expect(Object.keys(getTool.inputSchema.properties ?? {})).toEqual(["ticketId"]);
    expect(getTool.inputSchema.required ?? []).toEqual([]);
    expect(await run.allows("mcp__devhub__tickets_get")).toBe(true);
    const read = await tools.call("tickets_get", {});
    expect(read.isError).toBe(false);
    expect(JSON.parse(read.text)).toMatchObject({ ticket: { id: ticket.id, title: "Export" } });
    const readOther = await tools.call("tickets_get", { ticketId: other.key });
    expect(readOther.isError).toBe(false);
    expect(JSON.parse(readOther.text)).toMatchObject({ ticket: { id: other.id, title: "Other" } });
    const elsewhere = await h.project("elsewhere");
    const { ticket: foreign } = await h.call<{ ticket: Ticket }>("tickets.create", {
      projectId: elsewhere,
      title: "Foreign",
    });
    for (const args of [{ ticketId: foreign.id }, { ticketId: foreign.id, projectId: elsewhere }]) {
      const refused = await tools.call("tickets_get", args);
      expect(refused.isError).toBe(true);
      expect(refused.text).not.toMatch(/Foreign/);
    }

    const out = await tools.call("tickets_setFields", {
      fields: { description: "Parser done." },
      ticketId: other.id,
      title: "Hijacked",
      state: "done",
    });
    expect(JSON.parse(out.text)).toEqual({ key: ticket.key, set: ["description"] });
    const get = async (id: string) =>
      (await h.call<{ ticket: Ticket }>("tickets.get", { projectId, ticketId: id })).ticket;
    expect(await get(ticket.id)).toMatchObject({
      title: "Export",
      state: "todo",
      fields: { description: "Parser done." },
    });
    expect((await get(other.id)).fields).toEqual({});

    // The bound comment: only the text is Claude's; the ticket and the author are dev-hub's.
    const comment = listed.find((t) => t.name === "tickets_comment")!;
    expect(Object.keys(comment.inputSchema.properties ?? {})).toEqual(["text"]);
    const posted = await tools.call("tickets_comment", { text: "Parser done; see the plan." });
    expect(posted.isError).toBe(false);
    const { comments } = await h.call<{ comments: { author: object; text: string }[] }>(
      "tickets.comments",
      { projectId, ticketId: ticket.id },
    );
    expect(comments).toEqual([
      expect.objectContaining({
        author: { kind: "session", sessionId: session.id, title: "T-1 · Export" },
        text: "Parser done; see the plan.",
      }),
    ]);
    expect(await get(ticket.id)).toMatchObject({ commentCount: 1 });

    await h.call("tickets.link", { projectId, sessionId: session.id, ticketId: null });
    const refused = await tools.call("tickets_setFields", { fields: { description: "Again" } });
    expect(refused).toMatchObject({
      isError: true,
      text: expect.stringMatching(/no longer linked/),
    });
    const late = await tools.call("tickets_comment", { text: "Again" });
    expect(late).toMatchObject({ isError: true, text: expect.stringMatching(/no longer linked/) });
    await tools.client.close();
  });

  it("the lead can't start work on a ticket in a project it doesn't see", async () => {
    const h = await ticketsHub();
    const seen = await h.project("seen");
    const hidden = await h.project("hidden");
    const { ticket } = await h.call<{ ticket: Ticket }>("tickets.create", {
      projectId: hidden,
      title: "Secret",
    });
    const { sessionId } = await h.call<{ sessionId: string }>("lead.start", {});
    await h.call("lead.setVisible", { projectIds: [seen] });
    await h.call("sessions.send", { id: sessionId, text: "Hi" });
    const run = h.runOf(sessionId);
    run.push(sdk.init(`claude-${sessionId}`));
    run.push(sdk.result());
    const tools = await toolsOf(run);
    const out = await tools.call("tickets_start", { projectId: hidden, ticketId: ticket.id });
    expect(out).toMatchObject({ isError: true, text: expect.stringMatching(/isn't one/) });
    // In a project it sees, it may: the session is the lead's.
    const { ticket: open } = await h.call<{ ticket: Ticket }>("tickets.create", {
      projectId: seen,
      title: "Open",
    });
    const ok = await tools.call("tickets_start", { projectId: seen, ticketId: open.key });
    expect(ok.isError).toBe(false);
    const started = JSON.parse(ok.text) as { session: { id: string } };
    const { sessions } = await h.call<{ sessions: { id: string; startedBy?: string | null }[] }>(
      "sessions.list",
      {},
    );
    expect(sessions.find((s) => s.id === started.session.id)?.startedBy).toBe(sessionId);
    await tools.client.close();
  });

  it("in the user's start mode auto, the lead steers the ticket work it started, and its next chat does too", async () => {
    const h = await ticketsHub();
    const projectId = await h.project("work");
    await h.call("sessions.setStartMode", { mode: "auto" });
    const { ticket } = await h.call<{ ticket: Ticket }>("tickets.create", {
      projectId,
      title: "Auto",
    });
    const startLeadChat = async (sessionId: string) => {
      await h.call("lead.setVisible", { projectIds: [projectId] });
      await h.call("sessions.send", { id: sessionId, text: "Hi" });
      const run = h.runOf(sessionId);
      run.push(sdk.init(`claude-${sessionId}`));
      run.push(sdk.result());
      return toolsOf(run);
    };
    const { sessionId: leadId } = await h.call<{ sessionId: string }>("lead.start", {});
    const lead = await startLeadChat(leadId);
    const ok = await lead.call("tickets_start", { projectId, ticketId: ticket.key });
    expect(ok.isError, ok.text).toBe(false);
    const work = (JSON.parse(ok.text) as { session: { id: string } }).session;
    const { sessions } = await h.call<{ sessions: { id: string; permissionMode: string }[] }>(
      "sessions.list",
      {},
    );
    expect(sessions.find((s) => s.id === work.id)?.permissionMode).toBe("auto");
    h.runOf(work.id).push(sdk.init("claude-work"));
    h.runOf(work.id).push(sdk.result());

    const sent = await lead.call("sessions_send", { id: work.id, text: "Next step" });
    expect(sent.isError, sent.text).toBe(false);
    const stopped = await lead.call("sessions_stop", { id: work.id });
    expect(stopped.isError, stopped.text).toBe(false);

    // A new chat of the lead's continues the old one: it steers the old chat's work too.
    const { sessionId: nextId } = await h.call<{ sessionId: string }>("lead.newChat", {});
    const next = await startLeadChat(nextId);
    const again = await next.call("sessions_send", { id: work.id, text: "Go on" });
    expect(again.isError, again.text).toBe(false);

    // Past auto, the session is the user's alone again.
    await h.call("sessions.setPermissionMode", { id: work.id, mode: "acceptEdits" });
    const refused = await next.call("sessions_send", { id: work.id, text: "And more" });
    expect(refused.isError).toBe(true);
    await lead.client.close();
    await next.client.close();
  });

  it.skipIf(!runs("rooms"))(
    "a room's member, started after the link, writes its ticket and still posts to its room",
    async () => {
      const h = await ticketsHub();
      const projectId = await h.project("work");
      const library = join(h.home, "library");
      await (
        await loadFeatures(["library"])
      )[0]!.start!(h.ctx);
      mkdirSync(join(library, "agents"), { recursive: true });
      writeFileSync(
        join(library, "agents", "builder.md"),
        "---\nname: builder\ndescription: Builds\n---\n\nYou build.\n",
      );
      const { ticket } = await h.call<{ ticket: Ticket }>("tickets.create", {
        projectId,
        title: "Export",
      });
      // The documented flow: the brief into the room's goal, the room created for the ticket.
      const { brief } = await h.call<{ brief: string }>("tickets.get", {
        projectId,
        ticketId: ticket.key,
      });
      await h.call("lead.setVisible", { projectIds: [projectId] });
      const { room: open } = await h.call<{
        room: { id: string; members: { name: string; sessionId: string }[] };
      }>("rooms.create", {
        projectId,
        title: "Export crew",
        goal: `${brief}\n\nBuilder: write the export.`,
        members: [{ name: "builder", role: "dev-hub:builder" }],
        ticketId: ticket.key,
      });
      const room = open;
      const linked = await h.call<{ ticket: { roomIds: string[] } }>("tickets.get", {
        projectId,
        ticketId: ticket.key,
      });
      expect(linked.ticket.roomIds).toEqual([room.id]);
      await h.settled();
      const member = open.members[0]!.sessionId;
      const run = h.runOf(member);
      expect(JSON.stringify(run.sent[0]?.message.content)).toContain(
        'This session works on ticket T-1 \\"Export\\"',
      );
      // Its first turn runs without the tool; it comes with the rebuild once the turn ends.
      run.push(sdk.init(`claude-${member}`));
      run.push(sdk.result());
      const names = async () => {
        const { client } = await toolsOf(run);
        const { tools } = await client.listTools();
        await client.close();
        return tools.map((t) => t.name);
      };
      await vi.waitFor(async () => expect(await names()).toContain("tickets_setFields"));
      const tools = await toolsOf(run);
      const out = await tools.call("tickets_setFields", { fields: { description: "Written." } });
      expect(out.isError).toBe(false);
      const { ticket: now } = await h.call<{ ticket: Ticket }>("tickets.get", {
        projectId,
        ticketId: ticket.id,
      });
      expect(now.fields).toEqual({ description: "Written." });
      // rooms_post is bound beside it, untouched.
      expect(await tools.call("rooms_post", { to: "lead", text: "Done." })).toMatchObject({
        isError: false,
      });
      // A member added later gets the ticket's brief and, from its second turn, the tools.
      const { room: grown } = await h.call<{
        room: { members: { name: string; sessionId: string }[] };
      }>("rooms.addMember", { projectId, roomId: room.id, name: "b2", role: "dev-hub:builder" });
      await h.settled();
      const later = grown.members.find((m) => m.name === "b2")!.sessionId;
      const laterRun = h.runOf(later);
      expect(JSON.stringify(laterRun.options)).toContain("works on ticket T-1");
      laterRun.push(sdk.init(`claude-${later}`));
      laterRun.push(sdk.result());
      await vi.waitFor(async () => {
        const { client } = await toolsOf(h.runOf(later));
        const { tools: listed } = await client.listTools();
        await client.close();
        expect(listed.map((t) => t.name)).toContain("tickets_setFields");
      });
      // Unlinked, the member's ticket tool refuses.
      await h.call("tickets.link", { projectId, roomId: room.id, ticketId: null });
      const refused = await tools.call("tickets_setFields", { fields: { description: "x" } });
      expect(refused).toMatchObject({ isError: true, text: expect.stringMatching(/no longer/) });
      await tools.client.close();
    },
  );

  it.skipIf(!runs("rooms"))(
    "starts a ticket in a room: refused until the lead sees the project, then its lead has the ticket",
    async () => {
      const h = await ticketsHub();
      const projectId = await h.project("work");
      const { ticket } = await h.call<{ ticket: Ticket }>("tickets.create", {
        projectId,
        title: "Export",
        fields: { description: "Customers need a CSV." },
      });
      const start = () =>
        h.call("tickets.start", {
          projectId,
          ticketId: "T-1",
          as: "room",
          prompt: "Parser first.",
        });
      await expect(start()).rejects.toThrow(/lead can't see project/);
      expect((await h.call("rooms.list", {})).rooms).toEqual([]);
      await h.call("lead.setVisible", { projectIds: [projectId] });
      const { room } = await start();
      await h.settled();
      expect(room).toMatchObject({ title: "T-1 · Export", status: "open" });
      expect(room.members.map((m: { name: string }) => m.name)).toEqual(["lead"]);
      expect(
        (await h.call("tickets.get", { projectId, ticketId: ticket.id })).ticket,
      ).toMatchObject({ sessionIds: [], roomIds: [room.id] });
      const lead = room.members[0].sessionId;
      await vi.waitFor(() => expect(h.runOf(lead)?.sent.length).toBeGreaterThan(0));
      const first = JSON.stringify(h.runOf(lead).sent[0]!.message.content);
      expect(first).toContain("Customers need a CSV.");
      expect(first).toContain("Parser first.");
    },
  );
});
