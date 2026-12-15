import { fromItems, mergeTree, type TreeNode } from "@dev-hub/core/client";
import { describe, expect, it } from "vite-plus/test";
import {
  HELPERS,
  applyHelperEvent,
  helperIds,
  helperNodes,
  leadSignal,
  type HelperSession,
} from "./helpers.ts";

const LEAD_PROJECT = "lead-home";

const session = (over: Partial<HelperSession> & { id: string }): HelperSession => ({
  projectId: "p1",
  parentId: null,
  status: "idle",
  createdAt: "2026-12-14T10:00:00Z",
  ...over,
});

const chat = session({ id: "chat", projectId: LEAD_PROJECT });
const oldChat = session({ id: "chat-0", projectId: LEAD_PROJECT });
const state = (...sessions: HelperSession[]) => fromItems(sessions, (s) => s.id);

describe("helperIds: the lead's helpers (T-65)", () => {
  it("takes a top-level session a lead chat's agent started itself, from any of its chats", () => {
    const sessions = state(
      chat,
      oldChat,
      session({ id: "h1", startedBy: "chat", startedDirectly: true }),
      session({ id: "h2", projectId: "p2", startedBy: "chat-0", startedDirectly: true }),
    );
    expect(helperIds(sessions, LEAD_PROJECT)).toEqual(["h1", "h2"]);
  });

  it("leaves the user's, a schedule's or trigger's, and another session's starts in their project", () => {
    const sessions = state(
      chat,
      session({ id: "mine" }),
      // A schedule or trigger the lead made starts as the user, on its behalf.
      session({ id: "scheduled", startedBy: "chat", startedDirectly: false }),
      session({ id: "old", startedBy: "chat" }),
      // A room lead or any project session is no lead chat.
      session({ id: "room-lead", projectId: "p1" }),
      session({ id: "by-room-lead", startedBy: "room-lead", startedDirectly: true }),
    );
    expect(helperIds(sessions, LEAD_PROJECT)).toEqual([]);
  });

  it("leaves out subsessions, archived ones and the lead's own chats, and all before the lead is known", () => {
    const sessions = state(
      chat,
      session({ id: "sub", parentId: "h1", startedBy: "chat", startedDirectly: true }),
      session({ id: "gone", startedBy: "chat", startedDirectly: true, archivedAt: "2026-12-14" }),
      session({ id: "chat-2", projectId: LEAD_PROJECT, startedBy: "chat", startedDirectly: true }),
    );
    expect(helperIds(sessions, LEAD_PROJECT)).toEqual([]);
    expect(
      helperIds(state(chat, session({ id: "h1", startedBy: "chat", startedDirectly: true })), null),
    ).toEqual([]);
  });
});

describe("helperNodes in the merged tree (T-65)", () => {
  const p1: TreeNode = { kind: "project", id: "p1", parent: null };
  const at = (id: string, keep?: "view"): TreeNode => ({
    kind: "session",
    id,
    parent: { kind: "project", id: "p1" },
    ...(keep && { keep }),
  });
  const merged = (ticketClaims: string[], sessions: TreeNode[]) =>
    mergeTree([
      { source: "projects", snapshot: { nodes: [p1] } },
      {
        source: "tickets",
        order: 10,
        snapshot: {
          nodes: [{ kind: "ticket", id: "T-1", parent: { kind: "project", id: "p1" } }],
          claims: ticketClaims.map((id) => ({
            child: { kind: "session", id },
            parent: { kind: "ticket", id: "T-1" },
          })),
        },
      },
      { source: "sessions", order: 30, snapshot: { nodes: sessions } },
      { source: "lead.helpers", order: 50, snapshot: helperNodes(["h1", "h2"]) },
    ]);

  it("nests a helper under the lead's entry, out of its project's list", () => {
    const shape = merged([], [at("h1"), at("mine")]);
    expect(shape.children.get(HELPERS)).toEqual(["session:h1"]);
    expect(shape.children.get("project:p1")).toEqual(["ticket:T-1", "session:mine"]);
    expect(shape.roots).toEqual(["project:p1"]);
  });

  it("keeps a helper that needs the person under the lead's entry", () => {
    const shape = merged([], [at("h1", "view")]);
    expect(shape.children.get(HELPERS)).toEqual(["session:h1"]);
  });

  it("moves a helper linked to a ticket under that ticket", () => {
    const shape = merged(["h1"], [at("h1"), at("h2")]);
    expect(shape.children.get("ticket:T-1")).toEqual(["session:h1"]);
    expect(shape.children.get(HELPERS)).toEqual(["session:h2"]);
  });
});

describe("leadSignal: the lead entry's most urgent state, its helpers' too (T-65)", () => {
  const h = (id: string, status: string, unread?: boolean) =>
    session({ id, status, ...(unread ? { unread } : {}) });

  it("is nothing when nothing needs a look", () => {
    expect(leadSignal({ status: "idle" }, [h("a", "idle")])).toBeNull();
    expect(leadSignal(null, [])).toBeNull();
  });

  it("puts a waiting helper first, then an error, naming the first helper in that state", () => {
    expect(leadSignal({ status: "running" }, [h("a", "error"), h("b", "waiting")])).toEqual({
      kind: "waiting",
      own: false,
      sessionId: "b",
      helpers: 1,
    });
    expect(leadSignal({ status: "idle" }, [h("a", "error"), h("b", "error")])).toEqual({
      kind: "error",
      own: false,
      sessionId: "a",
      helpers: 2,
    });
  });

  it("counts the chat and its helpers apart when both are in that state", () => {
    expect(leadSignal({ status: "waiting" }, [h("a", "waiting")])).toEqual({
      kind: "waiting",
      own: true,
      sessionId: "a",
      helpers: 1,
    });
    expect(leadSignal({ status: "error" }, [])).toEqual({
      kind: "error",
      own: true,
      sessionId: null,
      helpers: 0,
    });
  });

  it("says the chat is at work, then unread, then a helper at work", () => {
    expect(leadSignal({ status: "running" }, [h("a", "idle", true)])).toEqual({
      kind: "running",
      own: true,
      helpers: 0,
    });
    expect(
      leadSignal({ status: "idle" }, [
        h("a", "idle", true),
        h("b", "idle", true),
        h("c", "running"),
      ]),
    ).toEqual({ kind: "unread", own: false, helpers: 2 });
    expect(leadSignal({ status: "idle", unread: true }, [])).toEqual({
      kind: "unread",
      own: true,
      helpers: 0,
    });
    expect(leadSignal({ status: "idle" }, [h("a", "running"), h("b", "starting")])).toEqual({
      kind: "running",
      own: false,
      helpers: 2,
    });
  });
});

describe("applyHelperEvent", () => {
  it("keeps what the helpers need from sessions.upserted, and drops removed sessions", () => {
    const s = {
      id: "h1",
      projectId: "p1",
      parentId: null,
      status: "running",
      startedBy: "chat",
      startedDirectly: true,
      title: "x",
      createdAt: "2026-12-14T10:00:00Z",
    };
    const one = applyHelperEvent(state(), { type: "sessions.upserted", session: s });
    expect(one.items.get("h1")).toEqual({
      id: "h1",
      projectId: "p1",
      parentId: null,
      status: "running",
      startedBy: "chat",
      startedDirectly: true,
      createdAt: "2026-12-14T10:00:00Z",
    });
    // A title change leaves the state as it was (D13).
    expect(
      applyHelperEvent(one, { type: "sessions.upserted", session: { ...s, title: "y" } }),
    ).toBe(one);
    expect(applyHelperEvent(one, { type: "sessions.removed", id: "h1" }).items.has("h1")).toBe(
      false,
    );
  });
});
