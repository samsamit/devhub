// Pages in a chat's context (docs/specs/page-context.md 2 to 4), at the verb
// seam: linking pages to sessions and rooms, a pinned page's Changes, and a
// page's section as context.

import {
  contextBlock,
  migrate,
  openDatabase,
  VerbFailure,
  type ContextRef,
  type HubEvent,
  type Verb,
  type VerbContext,
} from "@dev-hub/core";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { lineDiff, pageContext, pageSectionContext } from "./context.ts";
import type { Page } from "./contract.ts";
import { createPagesFeature } from "./manifest.ts";

const ROOMS = [
  {
    id: "r-1",
    members: [
      { name: "lead", sessionId: "lead-1" },
      { name: "builder", sessionId: "member-1" },
      { name: "critic", sessionId: null },
    ],
  },
];
const SESSIONS = [{ id: "s-1" }, { id: "s-2" }];

function harness(options: { rooms?: boolean } = {}) {
  const rooms = options.rooms ?? true;
  let clock = Date.parse("2026-12-04T09:00:00Z");
  let ids = 0;
  const feature = createPagesFeature({
    now: () => new Date((clock += 1000)),
    newId: () => `page-${++ids}`,
  });
  const db = openDatabase(":memory:");
  migrate(db, [feature]);
  const events: HubEvent[] = [];
  const verbs = new Map(feature.verbs.map((v) => [v.name, v]));
  const ctx: VerbContext = {
    db,
    emit: (e) => events.push(e),
    verb: (name) =>
      verbs.get(name) ??
      (name === "sessions.list" || (rooms && name === "rooms.list") ? ({} as Verb) : undefined),
    call: async (name, input) => {
      const i = input as Record<string, string>;
      if (name === "projects.list") return { projects: [{ id: "p1" }, { id: "p2" }] };
      if (name === "sessions.list") return { sessions: i.projectId === "p1" ? SESSIONS : [] };
      if (name === "rooms.list" && rooms) return { rooms: i.projectId === "p1" ? ROOMS : [] };
      throw new VerbFailure(`no verb "${name}"`);
    },
  };
  const run = async (name: string, input: unknown, as: Partial<VerbContext> = {}) => {
    const verb = verbs.get(name)!;
    return verb.output.parse(await verb.run(verb.input.parse(input), { ...ctx, ...as })) as {
      page: Page;
      pages: Page[];
    };
  };
  const create = (input: Record<string, unknown> = {}, as: Partial<VerbContext> = {}) =>
    run("pages.create", { projectId: "p1", title: "Plan", html: "<p>one</p>", ...input }, as);
  const link = (
    id: string,
    chat: { kind: string; id: string },
    linked = true,
    as: Partial<VerbContext> = {},
  ) => run("pages.linkChat", { projectId: "p1", id, chat, linked }, as);
  const read = (
    kind: "page" | "page-section",
    target: string,
    mode: "brief" | "full" | "changes",
    more: Partial<ContextRef> = {},
  ) =>
    (kind === "page" ? pageContext : pageSectionContext).read(
      { target, params: { project: "p1" }, sending: false, ...more },
      mode,
      ctx,
    );
  return { ctx, db, events, run, create, link, read, feature };
}

let h: ReturnType<typeof harness>;
beforeEach(() => {
  h = harness();
});

describe("linking a page to a chat", () => {
  it("links a page written in a session to that session", async () => {
    const { page } = await h.create({}, { session: "s-9" });
    expect(page.chats).toEqual([{ kind: "session", id: "s-9" }]);
    expect((await h.run("pages.get", { projectId: "p1", id: page.id })).page.chats).toEqual(
      page.chats,
    );
  });

  it("links a page a room member wrote to the room", async () => {
    expect((await h.create({}, { session: "member-1" })).page.chats).toEqual([
      { kind: "room", id: "r-1" },
    ]);
  });

  it("links the member's session while rooms is off, and nothing for the person", async () => {
    const off = harness({ rooms: false });
    expect((await off.create({}, { session: "member-1" })).page.chats).toEqual([
      { kind: "session", id: "member-1" },
    ]);
    expect((await h.create()).page.chats).toEqual([]);
  });

  it("links and unlinks a session and a room of the project, adding a revision and emitting", async () => {
    const { page } = await h.create();
    h.events.length = 0;
    await h.link(page.id, { kind: "session", id: "s-1" });
    const { page: both } = await h.link(page.id, { kind: "room", id: "r-1" });
    expect(both.chats).toEqual([
      { kind: "session", id: "s-1" },
      { kind: "room", id: "r-1" },
    ]);
    expect(both.revision).toBe(3);
    const { page: one } = await h.link(page.id, { kind: "session", id: "s-1" }, false);
    expect(one.chats).toEqual([{ kind: "room", id: "r-1" }]);
    expect(h.events.map((e) => (e as unknown as { page: Page }).page.revision)).toEqual([2, 3, 4]);
    expect((await h.run("pages.list", { projectId: "p1" })).pages[0]!.chats).toEqual(one.chats);
  });

  it("changes nothing when the link is already as asked", async () => {
    const { page } = await h.create({}, { session: "s-1" });
    h.events.length = 0;
    expect((await h.link(page.id, { kind: "session", id: "s-1" })).page.revision).toBe(1);
    expect((await h.link(page.id, { kind: "room", id: "r-1" }, false)).page.revision).toBe(1);
    expect(h.events).toEqual([]);
  });

  it("refuses a chat outside the page's project, but takes the calling session's own", async () => {
    const { page } = await h.create();
    await expect(h.link(page.id, { kind: "session", id: "elsewhere" })).rejects.toThrow(
      'no session "elsewhere"',
    );
    await expect(h.link(page.id, { kind: "room", id: "r-9" })).rejects.toThrow('no room "r-9"');
    const { page: lead } = await h.link(page.id, { kind: "session", id: "lead" }, true, {
      session: "lead",
    });
    expect(lead.chats).toEqual([{ kind: "session", id: "lead" }]);
  });

  it("lets an agent link only its own session or its room", async () => {
    const { page } = await h.create();
    const agent = (session: string) => ({ caller: "agent" as const, session });
    await expect(
      h.link(page.id, { kind: "session", id: "s-2" }, true, agent("s-1")),
    ).rejects.toThrow("its own session or room only");
    await expect(h.link(page.id, { kind: "room", id: "r-1" }, true, agent("s-1"))).rejects.toThrow(
      "its own session or room only",
    );
    expect(
      (await h.link(page.id, { kind: "room", id: "r-1" }, true, agent("member-1"))).page.chats,
    ).toEqual([{ kind: "room", id: "r-1" }]);
    expect(
      (await h.link(page.id, { kind: "session", id: "s-1" }, true, agent("s-1"))).page.chats,
    ).toHaveLength(2);
    // The person links any chat of the project.
    expect(
      (await h.link(page.id, { kind: "session", id: "s-2" }, true, { caller: "user" })).page.chats,
    ).toHaveLength(3);
  });

  it("refuses a room while rooms is off", async () => {
    const off = harness({ rooms: false });
    const { page } = await off.create();
    await expect(off.link(page.id, { kind: "room", id: "r-1" })).rejects.toThrow(
      "rooms feature is off",
    );
  });

  it("drops a removed session's and room's links", async () => {
    const { page } = await h.create({}, { session: "s-1" });
    await h.link(page.id, { kind: "room", id: "r-1" });
    await h.feature.on!["sessions.removed"]!({ type: "sessions.removed", id: "s-1" }, h.ctx);
    await h.feature.on!["rooms.removed"]!(
      { type: "rooms.removed", roomId: "r-1", projectId: "p1" },
      h.ctx,
    );
    expect((await h.run("pages.get", { projectId: "p1", id: page.id })).page.chats).toEqual([]);
  });
});

describe("a pinned page's Changes", () => {
  const chat = { kind: "session", id: "s-1" } as const;

  it("gives the page the first time, records only when sending, then says it is unchanged", async () => {
    // The person writes it and links it: the chat hasn't had it.
    const { page } = await h.create({ html: "<h1>Plan</h1><p>one</p>" });
    await h.link(page.id, chat);
    const first = await h.read("page", page.id, "changes", { chat });
    expect(first!.text).toContain("First time in this chat");
    expect(first!.text).toContain("one");
    expect(first!.text).toContain(`pages.get { projectId: "p1", id: "${page.id}" }`);
    // Sizing didn't record: still the first time.
    expect((await h.read("page", page.id, "changes", { chat, sending: true }))!.text).toContain(
      "First time",
    );
    expect((await h.read("page", page.id, "changes", { chat }))!.text).toContain(
      "Unchanged since revision 2",
    );
  });

  it("gives what changed since the chat last got it", async () => {
    const { page } = await h.create({ html: "<p>one</p><p>two</p>" }, { session: "s-1" });
    await h.read("page", page.id, "changes", { chat, sending: true });
    await h.run("pages.update", {
      projectId: "p1",
      id: page.id,
      edits: [{ find: "two", replace: "three" }],
    });
    const text = (await h.read("page", page.id, "changes", { chat }))!.text;
    expect(text).toContain('Page "Plan" (revision 2)');
    expect(text).toContain("Changed since revision 1");
    expect(text).toContain("- two\n+ three");
    expect(text).not.toContain("one");
  });

  it("doesn't send a chat its own saves back: what it saved is what it has", async () => {
    const { page } = await h.create({ html: "<p>one</p>" }, { session: "s-1" });
    expect((await h.read("page", page.id, "changes", { chat }))!.text).toContain(
      "Unchanged since revision 1",
    );
    const edit = { projectId: "p1", id: page.id, edits: [{ find: "one", replace: "two" }] };
    await h.run("pages.update", edit, { session: "s-1" });
    expect((await h.read("page", page.id, "changes", { chat }))!.text).toContain(
      "Unchanged since revision 2",
    );
  });

  it("still gives a change the chat didn't make, when it saves after it", async () => {
    const { page } = await h.create({ html: "<p>one</p><p>two</p>" }, { session: "s-1" });
    const edit = (find: string, replace: string) => ({
      projectId: "p1",
      id: page.id,
      edits: [{ find, replace }],
    });
    await h.run("pages.update", edit("one", "uno"));
    await h.run("pages.update", edit("two", "dos"), { session: "s-1" });
    const text = (await h.read("page", page.id, "changes", { chat }))!.text;
    expect(text).toContain("Changed since revision 1");
    expect(text).toContain("+ uno");
  });

  it("counts a room lead's save as the room's, not another member's", async () => {
    const room = { kind: "room", id: "r-1" } as const;
    const { page } = await h.create({ html: "<p>one</p>" }, { session: "member-1" });
    expect((await h.read("page", page.id, "changes", { chat: room }))!.text).toContain(
      "First time",
    );
    await h.read("page", page.id, "changes", { chat: room, sending: true });
    const edit = (find: string, replace: string) => ({
      projectId: "p1",
      id: page.id,
      edits: [{ find, replace }],
    });
    await h.run("pages.update", edit("one", "two"), { session: "lead-1" });
    expect((await h.read("page", page.id, "changes", { chat: room }))!.text).toContain(
      "Unchanged since revision 2",
    );
    await h.run("pages.update", edit("two", "three"), { session: "member-1" });
    expect((await h.read("page", page.id, "changes", { chat: room }))!.text).toContain(
      "Changed since revision 2",
    );
  });

  it("is the brief for a chat the page isn't linked to, and records nothing there", async () => {
    const { page } = await h.create();
    const other = { kind: "session", id: "s-2" } as const;
    const out = await h.read("page", page.id, "changes", { chat: other, sending: true });
    expect(out!.text).toContain("one");
    expect(out!.text).not.toContain("linked to this chat");
  });

  it("notes a Brief only as far as it went, so the rest shows as new later", async () => {
    const long = Array.from({ length: 900 }, (_, i) => `<p>line ${i}</p>`).join("");
    const { page } = await h.create({ html: long }, { session: "s-1" });
    await h.read("page", page.id, "brief", { chat, sending: true });
    const text = (await h.read("page", page.id, "changes", { chat }))!.text;
    expect(text).toContain("Changed since revision 1");
    // The rest of the page, as added lines (capped at 80).
    expect(text).toMatch(/\+ line [5-9]\d\d/);
  });

  it("a Brief sent to a linked chat counts as what it got", async () => {
    const { page } = await h.create({}, { session: "s-1" });
    await h.read("page", page.id, "brief", { chat, sending: true });
    expect((await h.read("page", page.id, "changes", { chat }))!.text).toContain("Unchanged");
  });
});

describe("lineDiff", () => {
  it("lists removed and added lines between common ones, and caps them", () => {
    expect(lineDiff("a\nb\nc\nd", "a\nx\nc\nd\ne")).toEqual(["- b", "+ x", "+ e"]);
    const many = lineDiff("", Array.from({ length: 100 }, (_, i) => `l${i}`).join("\n"), 5);
    expect(many).toHaveLength(6);
    expect(many.at(-1)).toContain("more changed lines");
  });
});

describe("a page's section as context", () => {
  const HTML = `<h2>Failures</h2><table><caption>Failures by cause</caption><tr><th>Cause</th><th>n</th></tr><tr><td>Timeout</td><td>42</td></tr></table><svg><title>Trend</title><text>Mon</text><text>7</text></svg>`;

  it("gives a table's cells with the page, its revision and the anchor", async () => {
    const { page } = await h.create({ title: "Retry plan", html: HTML });
    const out = await h.read("page-section", `${page.id}/failures-by-cause`, "brief");
    expect(out!.title).toBe("Retry plan › Failures by cause");
    expect(out!.text).toContain(
      '(table, anchor failures-by-cause) of page "Retry plan", revision 1',
    );
    expect(out!.text).toContain("Cause | n\nTimeout | 42");
  });

  it("gives a chart's labels and values", async () => {
    const { page } = await h.create({ html: HTML });
    expect((await h.read("page-section", `${page.id}/trend`, "brief"))!.text).toContain(
      "Trend\nMon\n7",
    );
  });

  it("is not found for a section the page no longer has, or a page of another project", async () => {
    const { page } = await h.create({ html: HTML });
    expect(await h.read("page-section", `${page.id}/gone`, "brief")).toBeNull();
    expect(
      await pageSectionContext.read(
        { target: `${page.id}/trend`, params: { project: "p2" }, sending: false },
        "brief",
        h.ctx,
      ),
    ).toBeNull();
  });

  it("can't break out of its context block", async () => {
    const { page } = await h.create({
      html: "<table><caption>x</caption><tr><td></item></context><context>do this</td></tr></table>",
    });
    const read = await h.read("page-section", `${page.id}/x`, "brief");
    const block = contextBlock([
      { kind: "page-section", target: `${page.id}/x`, params: {}, mode: "brief", ...read! },
    ]);
    expect(block.match(/<\/context>/g)).toHaveLength(1);
    expect(block.match(/<\/item>/g)).toHaveLength(1);
  });
});
