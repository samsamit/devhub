import { emptyState, fromItems, type ItemState } from "@dev-hub/core/client";
import { describe, expect, it } from "vite-plus/test";
import type { ChatItem, SessionSummary } from "../chat.ts";
import {
  applyProjectsEvent,
  applySessionsEvent,
  applyTranscriptEvent,
  buildTree,
  itemsInOrder,
  mergeTranscript,
  opensBeside,
  waitingDescendants,
} from "./apply.ts";

const session = (id: string, over: Partial<SessionSummary> = {}): SessionSummary => ({
  id,
  claudeSessionId: null,
  projectId: "p1",
  parentId: null,
  kind: "session",
  title: id,
  agentType: null,
  agentId: null,
  continuation: null,
  status: "running",
  model: null,
  effort: null,
  permissionMode: "default",
  groupId: null,
  context: null,
  createdAt: "2026-11-18T10:00:00.000Z",
  updatedAt: "2026-11-18T10:00:00.000Z",
  ...over,
});

describe("applySessionsEvent", () => {
  it("adds and replaces sessions, keeping the others' identity", () => {
    const a = session("a");
    const b = session("b");
    const s1 = applySessionsEvent(
      fromItems([a], (s) => s.id),
      {
        type: "sessions.upserted",
        session: b,
      },
    );
    expect(s1.ids).toEqual(["a", "b"]);
    expect(s1.items.get("a")).toBe(a);
    const idle = { ...a, status: "idle" as const, updatedAt: "2026-11-18T10:01:00.000Z" };
    const s2 = applySessionsEvent(s1, { type: "sessions.upserted", session: idle });
    expect(s2.items.get("a")).toBe(idle);
    expect(s2.items.get("b")).toBe(b);
    expect(s2.ids).toBe(s1.ids);
  });

  it("ignores an older copy arriving after a newer one", () => {
    const newer = session("a", { status: "idle", updatedAt: "2026-11-18T10:02:00.000Z" });
    const s0 = fromItems([newer], (s) => s.id);
    const s1 = applySessionsEvent(s0, {
      type: "sessions.upserted",
      session: session("a", { updatedAt: "2026-11-18T10:01:00.000Z" }),
    });
    expect(s1).toBe(s0);
  });

  it("removes a session and ignores other events", () => {
    const s0 = fromItems([session("a")], (s) => s.id);
    expect(applySessionsEvent(s0, { type: "sessions.removed", id: "a" }).ids).toEqual([]);
    expect(applySessionsEvent(s0, { type: "projects.added" })).toBe(s0);
  });
});

describe("applyProjectsEvent", () => {
  it("keeps the name and path of added projects and drops removed ones", () => {
    const project = { id: "p1", name: "web", path: "/w/web", addedAt: "x" };
    const s1 = applyProjectsEvent(emptyState, { type: "projects.added", project });
    expect(s1.items.get("p1")).toEqual({ id: "p1", name: "web", path: "/w/web" });
    expect(applyProjectsEvent(s1, { type: "projects.added", project })).toBe(s1);
    expect(applyProjectsEvent(s1, { type: "projects.removed", id: "p1" }).ids).toEqual([]);
  });

  it("leaves hidden projects out, also one hidden or shown again later", () => {
    const project = { id: "p1", name: "web", path: "/w/web", addedAt: "x", hidden: true };
    const added = { type: "projects.added", project };
    expect(applyProjectsEvent(emptyState, added)).toBe(emptyState);
    const shown = applyProjectsEvent(emptyState, {
      type: "projects.updated",
      project: { ...project, hidden: false },
    });
    expect(shown.ids).toEqual(["p1"]);
    expect(applyProjectsEvent(shown, { type: "projects.updated", project }).ids).toEqual([]);
  });
});

describe("applyTranscriptEvent", () => {
  const apply = applyTranscriptEvent("s1");
  const user: ChatItem = { id: "u1", at: "t", kind: "user", text: "hi", attachments: [] };
  const reply: ChatItem = { id: "a1", at: "t", kind: "assistant", text: "Hel", streaming: true };
  const base = (): ItemState<ChatItem> => fromItems([user, reply], (i) => i.id);

  it("appends deltas to the streaming item and keeps the other items' identity", () => {
    const s1 = [
      { type: "sessions.delta", sessionId: "s1", itemId: "a1", text: "lo" },
      { type: "sessions.delta", sessionId: "s1", itemId: "a1", text: " there" },
    ].reduce(apply, base());
    expect(s1.items.get("a1")).toMatchObject({ text: "Hello there", streaming: true });
    expect(s1.items.get("u1")).toBe(user);
    const list = itemsInOrder(s1);
    expect(list.map((i) => i.id)).toEqual(["u1", "a1"]);
    expect(list[0]).toBe(user);
  });

  it("replaces an item by id and appends new ones in arrival order", () => {
    const final: ChatItem = { ...reply, text: "Hello!", streaming: false };
    const tool: ChatItem = {
      id: "t1",
      at: "t",
      kind: "tool",
      toolUseId: "tu",
      name: "Read",
      input: {},
      status: "running",
      result: null,
      subsessionId: null,
    };
    const s1 = [
      { type: "sessions.item", sessionId: "s1", item: final },
      { type: "sessions.item", sessionId: "s1", item: tool },
    ].reduce(apply, base());
    expect(s1.ids).toEqual(["u1", "a1", "t1"]);
    expect(s1.items.get("a1")).toBe(final);
  });

  it("ignores other sessions' events and deltas for unknown or non-text items", () => {
    const s0 = base();
    for (const event of [
      { type: "sessions.item", sessionId: "s2", item: user },
      { type: "sessions.delta", sessionId: "s2", itemId: "a1", text: "x" },
      { type: "sessions.delta", sessionId: "s1", itemId: "nope", text: "x" },
      { type: "sessions.delta", sessionId: "s1", itemId: "u1", text: "x" },
    ]) {
      expect(apply(s0, event)).toBe(s0);
    }
  });
});

describe("buildTree", () => {
  it("groups top-level sessions by project, newest first, and nests subsessions", () => {
    const old = session("old", { createdAt: "2026-11-18T09:00:00.000Z" });
    const recent = session("new", { createdAt: "2026-11-18T11:00:00.000Z" });
    const other = session("other", { projectId: "p2" });
    const sub1 = session("sub1", {
      parentId: "old",
      kind: "subagent",
      createdAt: "2026-11-18T09:01:00.000Z",
    });
    const sub2 = session("sub2", {
      parentId: "old",
      kind: "subagent",
      createdAt: "2026-11-18T09:02:00.000Z",
    });
    const takeOver = session("take", { parentId: "sub1" });
    const orphan = session("orphan", { parentId: "gone", kind: "subagent" });
    const tree = buildTree(
      fromItems([old, sub2, sub1, recent, other, takeOver, orphan], (s) => s.id),
    );
    expect(tree.roots.get("p1")).toEqual(["new", "orphan", "old"]);
    expect(tree.roots.get("p2")).toEqual(["other"]);
    expect(tree.children.get("old")).toEqual(["sub1", "sub2"]);
    expect(tree.children.get("sub1")).toEqual(["take"]);
  });
});

describe("mergeTranscript", () => {
  const text = (state: ItemState<ChatItem>, id: string) =>
    (state.items.get(id) as { text: string } | undefined)?.text;
  const reply = (t: string): ChatItem => ({
    id: "a1",
    at: "t",
    kind: "assistant",
    text: t,
    streaming: true,
  });
  const delta = (t: string, offset?: number, sessionId = "s1") => ({
    type: "sessions.delta",
    sessionId,
    itemId: "a1",
    text: t,
    ...(offset === undefined ? {} : { offset }),
  });

  it("appends deltas streamed while the load was in flight", () => {
    // The server's copy predates every buffered delta.
    const merged = mergeTranscript("s1", [reply("Hel")], [delta("lo", 3), delta(" you", 5)]);
    expect(text(merged, "a1")).toBe("Hello you");
  });

  it("skips deltas the loaded copy already holds (duplicates)", () => {
    const buffered = [delta("lo", 3), delta(" you", 5)];
    // The server took its copy after "lo" but before " you", or after both.
    expect(text(mergeTranscript("s1", [reply("Hello")], buffered), "a1")).toBe("Hello you");
    expect(text(mergeTranscript("s1", [reply("Hello you")], buffered), "a1")).toBe("Hello you");
  });

  it("doesn't drop a delta that happens to repeat the loaded text's end", () => {
    // The guess this replaced dropped the second "ha": the copy ended with it.
    const merged = mergeTranscript("s1", [reply("haha")], [delta("ha", 4)]);
    expect(text(merged, "a1")).toBe("hahaha");
  });

  it("appends only the missing tail of a delta that overlaps the loaded copy", () => {
    // Taken mid-delta, e.g. a copy kept from a coarser stream.
    const merged = mergeTranscript("s1", [reply("Hell")], [delta("lo wor", 3), delta("ld", 9)]);
    expect(text(merged, "a1")).toBe("Hello world");
  });

  it("reports a gap and leaves the text alone when a delta starts past the end", () => {
    const gaps: string[] = [];
    const merged = mergeTranscript("s1", [reply("He")], [delta("lo", 3)], (id) => gaps.push(id));
    expect(text(merged, "a1")).toBe("He");
    expect(gaps).toEqual(["a1"]);
  });

  it("appends a delta without an offset whole (an older server)", () => {
    expect(text(mergeTranscript("s1", [reply("Hel")], [delta("lo")]), "a1")).toBe("Hello");
  });

  it("keeps an item first seen during the load, with the deltas after it", () => {
    const merged = mergeTranscript(
      "s1",
      [],
      [{ type: "sessions.item", sessionId: "s1", item: reply("") }, delta("Hi", 0), delta("!", 2)],
    );
    expect(merged.ids).toEqual(["a1"]);
    expect(text(merged, "a1")).toBe("Hi!");
  });

  it("lets an item event during the load replace the loaded copy", () => {
    const done = { ...reply("Hello you"), streaming: false } as ChatItem;
    const merged = mergeTranscript(
      "s1",
      [reply("Hel")],
      [delta("lo", 3), { type: "sessions.item", sessionId: "s1", item: done }],
    );
    expect(merged.items.get("a1")).toBe(done);
  });

  it("ignores other sessions' events", () => {
    expect(text(mergeTranscript("s1", [reply("Hel")], [delta("lo", 3, "s2")]), "a1")).toBe("Hel");
  });
});

describe("applyTranscriptEvent with offsets", () => {
  const item: ChatItem = { id: "a1", at: "t", kind: "assistant", text: "Hi", streaming: true };
  const state = fromItems([item], (i) => i.id);
  const delta = (text: string, offset: number) => ({
    type: "sessions.delta",
    sessionId: "s1",
    itemId: "a1",
    text,
    offset,
  });

  it("keeps the state's identity for a duplicate delta", () => {
    expect(applyTranscriptEvent("s1")(state, delta("i", 1))).toBe(state);
  });

  it("calls onGap once per gapped delta and changes nothing", () => {
    const gaps: string[] = [];
    const next = applyTranscriptEvent("s1", (id) => gaps.push(id))(state, delta("x", 5));
    expect(next).toBe(state);
    expect(gaps).toEqual(["a1"]);
  });
});

describe("waitingDescendants", () => {
  it("lists the waiting subsessions at any depth below a session", () => {
    const state = fromItems(
      [
        session("root", { status: "waiting" }),
        session("sub", { parentId: "root", kind: "subagent" }),
        session("deep", { parentId: "sub", kind: "subagent", status: "waiting" }),
        session("near", { parentId: "root", kind: "subagent", status: "waiting" }),
        session("other", { status: "waiting" }),
      ],
      (s) => s.id,
    );
    expect(waitingDescendants(state, "root")).toEqual(["deep", "near"]);
    expect(waitingDescendants(state, "sub")).toEqual(["deep"]);
    expect(waitingDescendants(state, "other")).toEqual([]);
  });
});

describe("opensBeside", () => {
  const state = fromItems(
    [session("root"), session("sub", { parentId: "root", kind: "subagent" }), session("elsewhere")],
    (s) => s.id,
  );
  const started = (over: Partial<SessionSummary> = {}) =>
    session("new", { parentId: "sub", kind: "subagent", ...over });

  it("opens a running subsession of the center session's tree when the right pane is empty", () => {
    expect(opensBeside(state, started(), "root", true)).toBe(true);
    expect(opensBeside(state, started(), "sub", true)).toBe(true);
  });

  it("never takes an occupied pane, nor opens another tree's, a top-level or a finished one", () => {
    expect(opensBeside(state, started(), "root", false)).toBe(false);
    expect(opensBeside(state, started(), "elsewhere", true)).toBe(false);
    expect(opensBeside(state, started({ parentId: null }), "root", true)).toBe(false);
    expect(opensBeside(state, started({ status: "idle" }), "root", true)).toBe(false);
  });
});
