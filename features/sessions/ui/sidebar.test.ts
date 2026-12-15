import { fromItems } from "@dev-hub/core/client";
import { describe, expect, it } from "vite-plus/test";
import type { SessionGroup, SessionSummary } from "../chat.ts";
import { applyGroupsEvent, buildTree, placementKey, sortGroups } from "./apply.ts";
import { dropAction, highlightParts, leadIn, stepGroup } from "./sidebar.ts";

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
  status: "idle",
  model: null,
  effort: null,
  permissionMode: "default",
  groupId: null,
  context: null,
  createdAt: "2026-11-18T10:00:00.000Z",
  updatedAt: "2026-11-18T10:00:00.000Z",
  ...over,
});

const group = (id: string, order: number, name = id, projectId = "p1"): SessionGroup => ({
  id,
  name,
  order,
  projectId,
});

describe("buildTree with groups", () => {
  it("shows grouped sessions under their group, newest first, and the rest under projects", () => {
    const a = session("a", { groupId: "g1", createdAt: "2026-11-18T09:00:00.000Z" });
    const b = session("b", { groupId: "g1", projectId: "p2" });
    const c = session("c");
    const sub = session("sub", { parentId: "a", kind: "subagent", groupId: null });
    const lost = session("lost", { groupId: "gone" });
    const tree = buildTree(
      fromItems([a, b, c, sub, lost], (s) => s.id),
      new Set(["g1"]),
    );
    expect(tree.grouped.get("g1")).toEqual(["b", "a"]);
    expect(tree.roots.get("p1")).toEqual(["c", "lost"]);
    expect(tree.roots.get("p2")).toBeUndefined();
    // A subsession stays with its parent, wherever that is.
    expect(tree.children.get("a")).toEqual(["sub"]);
  });

  it("rebuilds only when a session moves: placementKey ignores status changes", () => {
    const s0 = fromItems([session("a"), session("b")], (s) => s.id);
    const key = placementKey(s0);
    const s1 = { ...s0, items: new Map(s0.items).set("a", session("a", { status: "running" })) };
    expect(placementKey(s1)).toBe(key);
    const s2 = { ...s0, items: new Map(s0.items).set("a", session("a", { groupId: "g" })) };
    expect(placementKey(s2)).not.toBe(key);
  });
});

describe("applyGroupsEvent", () => {
  it("keeps groups in their order and removes deleted ones", () => {
    let state = fromItems([group("x", 0), group("y", 1)], (g) => g.id);
    state = applyGroupsEvent(state, { type: "sessions.groupUpserted", group: group("x", 2) });
    expect(state.ids).toEqual(["y", "x"]);
    state = applyGroupsEvent(state, { type: "sessions.groupUpserted", group: group("z", 1) });
    expect(state.ids).toEqual(["y", "z", "x"]);
    const same = applyGroupsEvent(state, { type: "sessions.groupUpserted", group: group("z", 1) });
    expect(same).toBe(state);
    state = applyGroupsEvent(state, { type: "sessions.groupRemoved", id: "y" });
    expect(state.ids).toEqual(["z", "x"]);
  });

  it("sorts a loaded list", () => {
    const state = sortGroups(fromItems([group("b", 1), group("a", 0)], (g) => g.id));
    expect(state.ids).toEqual(["a", "b"]);
  });
});

describe("dropAction", () => {
  const sessions = new Map([
    ["top", session("top")],
    ["grouped", session("grouped", { groupId: "g1" })],
    ["sub", session("sub", { parentId: "top", kind: "subagent" })],
    ["theirs", session("theirs", { projectId: "p2" })],
  ]);
  // g1 and g3 are p1's, g2 is p2's.
  const groups = fromItems(
    [group("g1", 0), group("g2", 1, "g2", "p2"), group("g3", 2)],
    (g) => g.id,
  );

  it("moves a top-level session into a group of its own project only", () => {
    expect(dropAction("session:top", "sessions.group:g3", sessions, groups)).toEqual({
      verb: "moveToGroup",
      id: "top",
      groupId: "g3",
    });
    expect(dropAction("session:top", "sessions.group:g2", sessions, groups)).toBeNull();
    expect(dropAction("session:grouped", "sessions.group:g1", sessions, groups)).toBeNull();
  });

  it("moves a session to the group of the session it's dropped on, or out of its group", () => {
    expect(dropAction("session:top", "session:grouped", sessions, groups)).toEqual({
      verb: "moveToGroup",
      id: "top",
      groupId: "g1",
    });
    expect(dropAction("session:grouped", "session:top", sessions, groups)).toEqual({
      verb: "moveToGroup",
      id: "grouped",
      groupId: null,
    });
    expect(dropAction("session:grouped", "session:theirs", sessions, groups)).toBeNull();
    expect(dropAction("session:top", "session:top", sessions, groups)).toBeNull();
    expect(dropAction("session:top", "project:p1", sessions, groups)).toBeNull();
  });

  it("leaves alone a session another feature placed (under a ticket or a room)", () => {
    const own = (id: string) => id !== "top";
    expect(dropAction("session:top", "sessions.group:g3", sessions, groups, own)).toBeNull();
    expect(dropAction("session:grouped", "session:top", sessions, groups, own)).toBeNull();
    expect(dropAction("session:grouped", "sessions.group:g3", sessions, groups, own)).toEqual({
      verb: "moveToGroup",
      id: "grouped",
      groupId: "g3",
    });
  });

  it("never moves subsessions or unknown things", () => {
    expect(dropAction("session:sub", "sessions.group:g1", sessions, groups)).toBeNull();
    expect(dropAction("session:nope", "sessions.group:g1", sessions, groups)).toBeNull();
    expect(dropAction("session:top", undefined, sessions, groups)).toBeNull();
    expect(dropAction("bogus", "sessions.group:g1", sessions, groups)).toBeNull();
  });

  it("reorders a group into the place of another of its project's groups", () => {
    expect(dropAction("sessions.group:g3", "sessions.group:g1", sessions, groups)).toEqual({
      verb: "reorderGroups",
      ids: ["g3", "g1", "g2"],
    });
    expect(dropAction("sessions.group:g1", "sessions.group:g3", sessions, groups)).toEqual({
      verb: "reorderGroups",
      ids: ["g2", "g3", "g1"],
    });
    expect(dropAction("sessions.group:g1", "sessions.group:g2", sessions, groups)).toBeNull();
    expect(dropAction("sessions.group:g1", "sessions.group:g1", sessions, groups)).toBeNull();
  });

  it("steps a group up or down among its project's groups", () => {
    expect(stepGroup(groups, "g3", -1)).toEqual(["g3", "g2", "g1"]);
    expect(stepGroup(groups, "g1", 1)).toEqual(["g3", "g2", "g1"]);
    expect(stepGroup(groups, "g1", -1)).toBeNull();
    expect(stepGroup(groups, "g3", 1)).toBeNull();
    expect(stepGroup(groups, "g2", 1)).toBeNull();
  });
});

describe("highlightParts", () => {
  it("marks every case-insensitive match", () => {
    expect(highlightParts("Fix the parser, Parser!", "parser")).toEqual([
      { text: "Fix the ", match: false },
      { text: "parser", match: true },
      { text: ", ", match: false },
      { text: "Parser", match: true },
      { text: "!", match: false },
    ]);
  });

  it("starts a long snippet near its match, at a word", () => {
    expect(leadIn("short lexer", "lexer")).toBe("short lexer");
    expect(leadIn("The tokenizer drops a trailing newline; I patched lexer.ts.", "LEXER")).toBe(
      "…I patched lexer.ts.",
    );
  });

  it("leaves text without a query or a match whole", () => {
    expect(highlightParts("abc", " ")).toEqual([{ text: "abc", match: false }]);
    expect(highlightParts("abc", "x")).toEqual([{ text: "abc", match: false }]);
    expect(highlightParts("", "x")).toEqual([]);
  });
});

describe("sessionNodes", () => {
  it("gives groups, then top-level sessions newest first under their group or project, then Elsewhere", async () => {
    const { sessionNodes } = await import("./tree-source.ts");
    const old = session("old", { createdAt: "2026-11-18T09:00:00.000Z", groupId: "g1" });
    const fresh = session("fresh", { createdAt: "2026-11-18T11:00:00.000Z" });
    const sub = session("sub", { parentId: "old", kind: "subagent" });
    // A group of another project doesn't hold it: it shows under its project.
    const stray = session("stray", { projectId: "p2", groupId: "g1" });
    const nodes = sessionNodes(
      fromItems([old, fresh, sub, stray], (s) => s.id),
      fromItems([group("g1", 0)], (g) => g.id),
      fromItems([{ id: "p1" }, { id: "p2" }], (p) => p.id),
    );
    expect(nodes).toEqual([
      { kind: "sessions.group", id: "g1", parent: { kind: "project", id: "p1" } },
      { kind: "session", id: "fresh", parent: { kind: "project", id: "p1" } },
      { kind: "session", id: "stray", parent: { kind: "project", id: "p2" } },
      // The person's grouping wins over a ticket's claim.
      { kind: "session", id: "old", parent: { kind: "sessions.group", id: "g1" }, keep: "place" },
      { kind: "sessions.elsewhere", id: "p1", parent: { kind: "project", id: "p1" }, order: 95 },
      { kind: "sessions.elsewhere", id: "p2", parent: { kind: "project", id: "p2" }, order: 95 },
    ]);
  });

  it("leaves an archived session out, and its subsessions with it", async () => {
    const { sessionNodes } = await import("./tree-source.ts");
    const nodes = sessionNodes(
      fromItems(
        [
          session("kept"),
          session("gone", { archivedAt: "2026-12-01T00:00:00.000Z" }),
          session("kid", { parentId: "gone", kind: "subagent" }),
          session("grandkid", { parentId: "kid", kind: "subagent" }),
          // A descendant whose parent isn't held would stand as a top-level one; its root hides it.
          session("orphan", { parentId: "missing", kind: "subagent" }),
        ],
        (s) => s.id,
      ),
      fromItems<SessionGroup>([], (g) => g.id),
      fromItems<{ id: string }>([], (p) => p.id),
    );
    expect(nodes.filter((n) => n.kind === "session").map((n) => n.id)).toEqual(["kept", "orphan"]);
  });

  it("keeps in view a session that needs the person or failed unseen, wherever a claim puts it", async () => {
    const { sessionNodes } = await import("./tree-source.ts");
    const nodes = sessionNodes(
      fromItems(
        [
          session("asks", { status: "waiting" }),
          session("failed", { status: "error", createdAt: "2026-11-18T09:00:00.000Z" }),
          session("seen", { status: "error", createdAt: "2026-11-18T08:00:00.000Z" }),
        ],
        (s) => s.id,
      ),
      fromItems<SessionGroup>([], (g) => g.id),
      fromItems<{ id: string }>([], (p) => p.id),
      new Map([["failed", "error" as const]]),
    );
    expect(nodes.map((n) => [n.id, n.keep])).toEqual([
      ["asks", "view"],
      ["failed", "view"],
      ["seen", undefined],
    ]);
  });
});

describe("sessionsSource", () => {
  it("keeps a failed session in view until it stops needing the person, live, and nothing else rebuilds", async () => {
    const { sessionsSource } = await import("./tree-source.ts");
    const { sessionsStore } = await import("./data.ts");
    const { sessionsLoaded, sessionChanged } = await import("./notifications.ts");
    const at = (n: number) => `2026-11-18T10:0${n}:00.000Z`;
    const a = session("a", { status: "running", updatedAt: at(0) });
    const b = session("b", { updatedAt: at(0) });
    sessionsStore.reset(fromItems([a, b], (s) => s.id));
    sessionsLoaded([a, b]);
    let heard = 0;
    const off = sessionsSource.subscribe(() => heard++);
    const keepOf = (id: string) =>
      sessionsSource.getSnapshot().nodes.find((n) => n.id === id)?.keep;
    expect(keepOf("a")).toBeUndefined();

    const failed = { ...a, status: "error" as const, updatedAt: at(1) };
    sessionsStore.reset(fromItems([failed, b], (s) => s.id));
    sessionChanged(failed);
    expect(heard).toBeGreaterThan(0);
    expect(keepOf("a")).toBe("view");

    // Another session's status changes nothing the tree shows: the same snapshot.
    const before = sessionsSource.getSnapshot();
    const busy = { ...b, status: "running" as const, updatedAt: at(2) };
    sessionsStore.reset(fromItems([failed, busy], (s) => s.id));
    sessionChanged(busy);
    expect(sessionsSource.getSnapshot()).toBe(before);

    // Running again: it no longer needs the person, so it may follow its ticket out.
    const again = { ...failed, status: "running" as const, updatedAt: at(3) };
    sessionsStore.reset(fromItems([again, busy], (s) => s.id));
    sessionChanged(again);
    expect(keepOf("a")).toBeUndefined();
    off();
  });

  it("takes a session out of the tree when an upsert archives it, and back when it is unarchived", async () => {
    const { sessionsSource } = await import("./tree-source.ts");
    const { sessionsStore } = await import("./data.ts");
    const s = session("live-a");
    sessionsStore.reset(fromItems([s], (x) => x.id));
    const has = () => sessionsSource.getSnapshot().nodes.some((n) => n.id === "live-a");
    expect(has()).toBe(true);
    sessionsStore.dispatch({
      type: "sessions.upserted",
      session: { ...s, archivedAt: "2026-12-01T00:00:00.000Z" },
    });
    sessionsStore.flush();
    expect(has()).toBe(false);
    sessionsStore.dispatch({ type: "sessions.upserted", session: { ...s, archivedAt: null } });
    sessionsStore.flush();
    expect(has()).toBe(true);
  });
});
