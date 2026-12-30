import { emptyState, fromItems, type ItemState } from "@dev-hub/core/client";
import { describe, expect, it } from "vite-plus/test";
import type { Ticket } from "../contract.ts";
import {
  applyRoomEvent,
  applySessionEvent,
  applyThreadEvent,
  applyTicketEvent,
  boardColumns,
  deriveProjectTickets,
  deriveSessionTickets,
  deriveSummaries,
  liveWork,
  projectLists,
  ticketSessions,
  type SessionLite,
  type SessionStatus,
  type Thread,
} from "./apply.ts";
import { DEFAULT_STRUCTURE } from "../structure.ts";
import { summaryLabel } from "./status.tsx";
import { sessionsValue } from "./views.ts";

const ticket = (id: string, number: number, extra: Partial<Ticket> = {}): Ticket => ({
  id,
  projectId: "p1",
  number,
  key: `T-${number}`,
  title: id,
  state: "todo",
  category: "open",
  stateKnown: true,
  createdAt: "2026-11-25T10:00:00.000Z",
  updatedAt: "2026-11-25T10:00:00.000Z",
  sessionIds: [],
  roomIds: [],
  commentCount: 0,
  source: null,
  fields: {},
  ...extra,
});

const session = (id: string, status: SessionStatus, parentId: string | null = null) => ({
  id,
  projectId: "p1",
  parentId,
  title: id,
  status,
});

const tickets = (...items: Ticket[]) => fromItems(items, (t) => t.id);
const sessions = (...items: SessionLite[]) => fromItems(items, (s) => s.id);
const empty = <T>() => emptyState as ItemState<T>;

describe("the ticket store", () => {
  it("takes tickets.upserted and tickets.removed, and ignores other events", () => {
    let state = applyTicketEvent(empty(), { type: "tickets.upserted", ticket: ticket("a", 1) });
    state = applyTicketEvent(state, { type: "tickets.upserted", ticket: ticket("b", 2) });
    expect(state.ids).toEqual(["a", "b"]);
    const same = applyTicketEvent(state, { type: "sessions.item", sessionId: "s1" });
    expect(same).toBe(state);
    state = applyTicketEvent(state, { type: "tickets.removed", id: "a", projectId: "p1" });
    expect(state.ids).toEqual(["b"]);
  });
});

describe("the session store", () => {
  it("changes only when a shown field does", () => {
    const state = applySessionEvent(empty(), {
      type: "sessions.upserted",
      session: { ...session("s1", "running"), context: { usedTokens: 1, maxTokens: 2 } },
    });
    expect(state.items.get("s1")).toEqual(session("s1", "running"));
    const again = applySessionEvent(state, {
      type: "sessions.upserted",
      session: { ...session("s1", "running"), context: { usedTokens: 9, maxTokens: 2 } },
    });
    expect(again).toBe(state);
    expect(applySessionEvent(state, { type: "sessions.removed", id: "s1" }).ids).toEqual([]);
  });
});

describe("the per-ticket summary", () => {
  it("counts the sessions in the most urgent status: needs you, then error, then running", () => {
    const t = tickets(
      ticket("a", 1, { sessionIds: ["s1", "s2", "s3"] }),
      ticket("b", 2, { sessionIds: ["s4"] }),
      ticket("c", 3),
    );
    const s = sessions(
      session("s1", "running"),
      session("s2", "starting"),
      session("s3", "idle"),
      session("s4", "error"),
    );
    const state = deriveSummaries(empty(), t, s);
    expect(state.items.get("a")).toEqual({ total: 3, urgent: "running", count: 2, active: true });
    expect(state.items.get("b")).toEqual({ total: 1, urgent: "error", count: 1, active: false });
    expect(state.items.get("c")).toEqual({ total: 0, urgent: null, count: 0, active: false });
  });

  it("reads a subsession's status into its parent's, and keeps unchanged summaries' identity", () => {
    const t = tickets(
      ticket("a", 1, { sessionIds: ["s1"] }),
      ticket("b", 2, { sessionIds: ["s2"] }),
    );
    const s = sessions(
      session("s1", "idle"),
      session("s2", "idle"),
      session("sub", "waiting", "s1"),
    );
    const first = deriveSummaries(empty(), t, s);
    expect(first.items.get("a")).toEqual({ total: 1, urgent: "waiting", count: 1, active: true });
    // s2 goes running: only b's summary is a new object.
    const next = deriveSummaries(
      first,
      t,
      applySessionEvent(s, { type: "sessions.upserted", session: session("s2", "running") }),
    );
    expect(next.items.get("a")).toBe(first.items.get("a"));
    expect(next.items.get("b")).toEqual({ total: 1, urgent: "running", count: 1, active: true });
    // Nothing changed: the same state comes back.
    expect(deriveSummaries(first, t, s)).toBe(first);
  });

  it("says a ticket is active while one session runs, even when another failed (T-16)", () => {
    const t = tickets(ticket("a", 1, { sessionIds: ["s1", "s2"] }));
    const s = sessions(session("s1", "running"), session("s2", "error"));
    expect(deriveSummaries(empty(), t, s).items.get("a")).toEqual({
      total: 2,
      urgent: "error",
      count: 1,
      active: true,
    });
  });

  it("counts a linked room's members, its own lead included, and marks them in the badge's index (T-57)", () => {
    const room = (status: "open" | "closed", sincePerson = 0) => ({
      type: "rooms.upserted",
      room: {
        id: "r1",
        projectId: "p1",
        title: "Review",
        status,
        sincePerson,
        members: [
          { name: "builder", role: "dev-hub:builder", sessionId: "m1" },
          { name: "reviewer", role: "dev-hub:reviewer", sessionId: null },
          { name: "lead", role: "lead", sessionId: "lead" },
        ],
      },
    });
    const rooms = applyRoomEvent(empty(), room("open"));
    expect(rooms.items.get("r1")?.sessionIds).toEqual(["m1", "lead"]);
    // A message bumps the room's count, which the tickets UI doesn't show: nothing changes.
    expect(applyRoomEvent(rooms, room("open", 3))).toBe(rooms);
    expect(applyRoomEvent(rooms, room("closed")).items.get("r1")?.status).toBe("closed");
    const t = tickets(ticket("a", 1, { sessionIds: ["s1"], roomIds: ["r1", "gone"] }));
    const s = sessions(
      session("s1", "idle"),
      session("m1", "running"),
      session("lead", "waiting"),
      session("sub", "idle", "m1"),
    );
    // The room's lead asks the person: the ticket needs you.
    const summary = deriveSummaries(empty(), t, s, rooms).items.get("a");
    expect(summary).toEqual({ total: 3, urgent: "waiting", active: true, count: 1 });
    expect(sessionsValue(summary)).toBe("needsYou");
    const index = deriveSessionTickets(empty(), t, s, rooms);
    expect([...index.items.keys()].toSorted()).toEqual(["lead", "m1", "s1", "sub"]);
    // Rooms off (an empty store): only the direct link counts.
    expect(deriveSummaries(empty(), t, s).items.get("a")).toMatchObject({ total: 1 });
    expect(applyRoomEvent(rooms, { type: "rooms.removed", roomId: "r1" }).ids).toEqual([]);
  });

  it("needs you while a room member's subagent asks, and not once it is answered (T-57)", () => {
    const rooms = fromItems(
      [{ id: "r1", projectId: "p1", title: "R", status: "open" as const, sessionIds: ["m1"] }],
      (r) => r.id,
    );
    const t = tickets(ticket("a", 1, { roomIds: ["r1"] }));
    const asking = sessions(session("m1", "running"), session("sub", "waiting", "m1"));
    const first = deriveSummaries(empty(), t, asking, rooms);
    expect(sessionsValue(first.items.get("a"))).toBe("needsYou");
    const answered = applySessionEvent(asking, {
      type: "sessions.upserted",
      session: session("sub", "running", "m1"),
    });
    const next = deriveSummaries(first, t, answered, rooms).items.get("a");
    expect(next).toMatchObject({ urgent: "running" });
    expect(sessionsValue(next)).toBe("running");
  });

  it("reads a linked room proposal as needing you, alone or beside running work (T-37)", () => {
    const lite = (id: string, status: "proposed" | "open" | "closed") => ({
      id,
      projectId: "p1",
      title: id,
      status,
      sessionIds: [] as string[],
    });
    const rooms = fromItems(
      [lite("r1", "proposed"), lite("r2", "proposed"), lite("r3", "closed")],
      (r) => r.id,
    );
    const alone = ticket("a", 1, { roomIds: ["r1"] });
    const summary = deriveSummaries(empty(), tickets(alone), sessions(), rooms).items.get("a");
    expect(summary).toEqual({ total: 1, urgent: "waiting", count: 1, active: true });
    expect(sessionsValue(summary)).toBe("needsYou");
    expect(summaryLabel(summary)).toBe("Needs you");
    // Two proposals and a running session: the proposals are what needs you.
    const busy = ticket("b", 2, { sessionIds: ["s1"], roomIds: ["r1", "r2", "r3"] });
    expect(
      deriveSummaries(empty(), tickets(busy), sessions(session("s1", "running")), rooms).items.get(
        "b",
      ),
    ).toEqual({ total: 3, urgent: "waiting", count: 2, active: true });
    // A closed proposal is nothing to OK.
    const closed = ticket("c", 3, { roomIds: ["r3"] });
    expect(
      deriveSummaries(empty(), tickets(closed), sessions(), rooms).items.get("c"),
    ).toMatchObject({ total: 0, urgent: null });
  });

  it("counts a member that is also linked directly once", () => {
    const rooms = fromItems(
      [{ id: "r1", projectId: "p1", title: "R", status: "open" as const, sessionIds: ["m1"] }],
      (r) => r.id,
    );
    const t = ticket("a", 1, { sessionIds: ["m1"], roomIds: ["r1"] });
    expect(ticketSessions(t, rooms)).toEqual(["m1"]);
    const s = sessions(session("m1", "waiting"));
    expect(deriveSummaries(empty(), tickets(t), s, rooms).items.get("a")).toEqual({
      total: 1,
      urgent: "waiting",
      active: true,
      count: 1,
    });
  });

  it("finds the live work Start goes to: the most urgent, then the latest live session, then a room (T-97)", () => {
    const room = (id: string, status: "open" | "paused" | "closed") => ({
      id,
      projectId: "p1",
      title: id,
      status,
      sessionIds: [],
    });
    const none = fromItems<ReturnType<typeof room>>([], (r) => r.id);
    const t = ticket("a", 1, { sessionIds: ["s1", "s2", "gone"], roomIds: ["r1", "r2", "off"] });
    const at = (one: SessionStatus, two: SessionStatus, rooms = none) =>
      liveWork(t, sessions(session("s1", one), session("s2", two)), rooms)?.id ?? null;
    for (const live of ["starting", "running", "waiting", "idle"] as const) {
      expect(at(live, "stopped"), live).toBe("s1");
    }
    for (const over of ["stopped", "error"] as const) expect(at(over, over), over).toBeNull();
    expect(at("idle", "idle")).toBe("s2");
    // Archiving stops nothing, but the person put it away.
    const away = { ...session("s1", "idle"), archivedAt: "2026-12-16T10:00:00.000Z" };
    expect(liveWork(t, sessions(away), none)).toBeNull();
    // As the summary beside it says: the one that needs the person, though a newer one is live.
    expect(at("waiting", "running")).toBe("s1");
    const rooms = fromItems([room("r1", "paused"), room("r2", "closed")], (r) => r.id);
    expect(at("stopped", "stopped", rooms)).toBe("r1");
    expect(at("idle", "stopped", rooms)).toBe("s1");
    const asking = fromItems([{ ...room("r1", "open"), sessionIds: ["m1"] }], (r) => r.id);
    const member = sessions(session("s1", "running"), session("m1", "waiting"));
    expect(liveWork(t, member, asking)).toEqual({ kind: "room", id: "r1" });
  });

  it("ends on a cycle in parentId, still counting each session in it", () => {
    const t = tickets(ticket("a", 1, { sessionIds: ["s1"] }));
    const s = sessions(session("s1", "idle", "k2"), session("k1", "idle", "s1"), {
      ...session("k2", "waiting", "k1"),
    });
    expect(deriveSummaries(empty(), t, s).items.get("a")).toEqual({
      total: 1,
      urgent: "waiting",
      active: true,
      count: 1,
    });
  });

  it("leaves a room member's error out: its lead hears of it (contact permissions)", () => {
    const t = tickets(ticket("a", 1, { sessionIds: ["m1"] }));
    const s = applySessionEvent(empty(), {
      type: "sessions.upserted",
      session: { ...session("m1", "error"), contact: "permissions" },
    });
    expect(deriveSummaries(empty(), t, s).items.get("a")).toMatchObject({ urgent: null });
  });

  it("leaves a subsession's past error out: its parent went on (T-70)", () => {
    const t = tickets(ticket("a", 1, { sessionIds: ["s1"] }));
    const s = sessions(session("s1", "idle"), session("sub", "error", "s1"));
    expect(deriveSummaries(empty(), t, s).items.get("a")).toEqual({
      total: 1,
      urgent: null,
      count: 0,
      active: false,
    });
  });
});

describe("the session-to-ticket index", () => {
  it("maps each linked session to its ticket, and keeps entries whose link didn't change", () => {
    const first = deriveSessionTickets(
      empty(),
      tickets(ticket("a", 1, { sessionIds: ["s1", "s2"] }), ticket("b", 2)),
    );
    expect(Object.fromEntries(first.items)).toEqual({
      s1: { ticketId: "a" },
      s2: { ticketId: "a" },
    });
    const moved = deriveSessionTickets(
      first,
      tickets(ticket("a", 1, { sessionIds: ["s1"] }), ticket("b", 2, { sessionIds: ["s2"] })),
    );
    expect(moved.items.get("s1")).toBe(first.items.get("s1"));
    expect(moved.items.get("s2")).toEqual({ ticketId: "b" });
    expect(
      deriveSessionTickets(
        moved,
        tickets(
          ticket("a", 1, { sessionIds: ["s1"] }),
          ticket("b", 2, { sessionIds: ["s2"], title: "renamed" }),
        ),
      ),
    ).toBe(moved);
  });
});

describe("the session-to-ticket index for subsessions", () => {
  it("gives every level of subsession its top-level session's ticket, unchanged by status", () => {
    const t = tickets(ticket("a", 1, { sessionIds: ["s1"] }));
    const s = sessions(
      session("s1", "idle"),
      session("sub", "running", "s1"),
      session("deep", "idle", "sub"),
      session("free", "idle"),
    );
    const first = deriveSessionTickets(empty(), t, s);
    expect(Object.fromEntries(first.items)).toEqual({
      s1: { ticketId: "a" },
      sub: { ticketId: "a" },
      deep: { ticketId: "a" },
    });
    const busy = applySessionEvent(s, {
      type: "sessions.upserted",
      session: session("deep", "running", "sub"),
    });
    expect(deriveSessionTickets(first, t, busy)).toBe(first);
  });
});

describe("ticket ids by state", () => {
  it("lists each project's tickets per state in key order, changing only on add, remove or move", () => {
    const t = tickets(
      ticket("c", 3, { state: "doing" }),
      ticket("a", 1),
      ticket("b", 2, { state: "doing" }),
      ticket("x", 1, { projectId: "p2", state: "done", category: "done" }),
    );
    const first = deriveProjectTickets(empty(), t);
    expect(first.items.get("p1")!.byState).toEqual({ todo: ["a"], doing: ["b", "c"] });
    expect(first.items.get("p2")!.byState).toEqual({ done: ["x"] });
    // A title change moves nothing.
    const renamed = applyTicketEvent(t, {
      type: "tickets.upserted",
      ticket: ticket("a", 1, { title: "new" }),
    });
    expect(deriveProjectTickets(first, renamed)).toBe(first);
    // A move changes p1's lists that moved, and nothing in p2.
    const moved = applyTicketEvent(t, {
      type: "tickets.upserted",
      ticket: ticket("a", 1, { state: "doing" }),
    });
    const next = deriveProjectTickets(first, moved);
    expect(next.items.get("p1")!.byState).toEqual({ doing: ["a", "b", "c"] });
    expect(next.items.get("p2")).toBe(first.items.get("p2"));
  });
});

describe("the board's columns", () => {
  it("has one column per state in order, labelled, keeps each list's identity, and adds Unknown last", () => {
    const lists = { byState: { doing: ["b"], archived: ["z"], todo: ["a"] } };
    const columns = boardColumns(lists, DEFAULT_STRUCTURE);
    expect(columns.map((c) => [c.label, c.state, c.done, c.ids])).toEqual([
      ["Todo", "todo", false, ["a"]],
      ["Doing", "doing", false, ["b"]],
      ["Done", "done", true, []],
      ["Unknown", null, false, ["z"]],
    ]);
    expect(columns[0]!.ids).toBe(lists.byState.todo);
    expect(boardColumns(undefined, DEFAULT_STRUCTURE).map((c) => c.ids.length)).toEqual([0, 0, 0]);
  });
});

describe("what the tree lists", () => {
  it("puts work under way first, then the earlier open states and unknown ones; done folds apart", () => {
    const lists = {
      byState: { todo: ["t1", "t4"], doing: ["t2"], done: ["t3"], blocked: ["t5"] },
    };
    expect(projectLists(lists, DEFAULT_STRUCTURE)).toEqual({
      open: ["t2", "t1", "t4", "t5"],
      done: ["t3"],
    });
    expect(projectLists({ byState: {} }, DEFAULT_STRUCTURE)).toEqual({ open: [], done: [] });
  });

  it("words a summary: needs you, then error, then running; nothing when all are quiet", () => {
    const s = (urgent: "waiting" | "error" | "running" | null, count: number) => ({
      total: 3,
      urgent,
      count,
    });
    expect(summaryLabel(s("waiting", 1))).toBe("Needs you");
    expect(summaryLabel(s("waiting", 2))).toBe("2 need you");
    expect(summaryLabel(s("error", 1))).toBe("Error");
    expect(summaryLabel(s("error", 3))).toBe("3 errors");
    expect(summaryLabel(s("running", 2))).toBe("2 running");
    expect(summaryLabel(s(null, 0))).toBe("");
    expect(summaryLabel(undefined)).toBe("");
  });
});

describe("a ticket's thread (applyThreadEvent)", () => {
  const c = (seq: number) => ({
    seq,
    at: "2026-11-25T10:00:00.000Z",
    author: { kind: "person" as const },
    text: `c${seq}`,
  });
  const page = (seqs: number[], more: boolean, older = false) => ({
    type: "tickets.threadPage" as const,
    ticketId: "t1",
    comments: seqs.map(c),
    more,
    older,
  });
  const commented = (seq: number) => ({
    type: "tickets.commented",
    ticketId: "t1",
    projectId: "p1",
    comment: c(seq),
  });
  const seqs = (s: ItemState<Thread>) => s.items.get("t1")?.comments.map((x) => x.seq);

  it("ignores comments for a thread no page holds, and appends to a held one once", () => {
    expect(applyThreadEvent(emptyState, commented(1))).toBe(emptyState);
    let s = applyThreadEvent(emptyState, page([1, 2], false));
    s = applyThreadEvent(s, commented(3));
    expect(seqs(s)).toEqual([1, 2, 3]);
    expect(applyThreadEvent(s, commented(3))).toBe(s);
  });

  it("merges a page with what came meanwhile, and an older page before it, keeping more right", () => {
    let s = applyThreadEvent(emptyState, page([5, 6], true));
    s = applyThreadEvent(s, commented(7));
    // A reload of the latest that raced the event: nothing is lost or doubled.
    s = applyThreadEvent(s, page([6, 7], true));
    expect(seqs(s)).toEqual([5, 6, 7]);
    s = applyThreadEvent(s, page([3, 4], false, true));
    expect(seqs(s)).toEqual([3, 4, 5, 6, 7]);
    expect(s.items.get("t1")!.more).toBe(false);
    // A newer page doesn't bring back "more" once the oldest is held.
    s = applyThreadEvent(s, page([6, 7], true));
    expect(s.items.get("t1")!.more).toBe(false);
  });

  it("drops a deleted ticket's thread", () => {
    const s = applyThreadEvent(emptyState, page([1], false));
    const gone = applyThreadEvent(s, { type: "tickets.removed", id: "t1", projectId: "p1" });
    expect(gone.items.size).toBe(0);
  });
});

describe("unread (T-56)", () => {
  const unread = (id: string, status: SessionStatus, extra: Partial<SessionLite> = {}) => ({
    ...session(id, status),
    unread: true,
    ...extra,
  });

  it("takes an unread change of a session, which the store copies", () => {
    const s = sessions(session("s1", "idle"));
    const next = applySessionEvent(s, { type: "sessions.upserted", session: unread("s1", "idle") });
    expect(next).not.toBe(s);
    expect(next.items.get("s1")?.unread).toBe(true);
  });

  it("counts a ticket's unread sessions, but not one waiting or failed", () => {
    const t = tickets(
      ticket("a", 1, { sessionIds: ["s1", "s2"] }),
      ticket("b", 2, { sessionIds: ["s3", "s4"] }),
    );
    const s = sessions(
      unread("s1", "idle"),
      unread("s2", "stopped"),
      unread("s3", "waiting"),
      unread("s4", "error"),
    );
    const state = deriveSummaries(empty(), t, s);
    expect(state.items.get("a")?.unread).toBe(2);
    expect(state.items.get("b")?.unread).toBeUndefined();
    expect(summaryLabel(state.items.get("a"))).toBe("2 unread");
  });

  it("puts needs you and errors before unread, and unread before running", () => {
    const t = tickets(ticket("a", 1, { sessionIds: ["s1", "s2"] }));
    const label = (...list: SessionLite[]) =>
      summaryLabel(deriveSummaries(empty(), t, sessions(...list)).items.get("a"));
    expect(label(unread("s1", "idle"), session("s2", "running"))).toBe("Unread");
    expect(label(unread("s1", "idle"), session("s2", "waiting"))).toBe("Needs you");
    expect(label(unread("s1", "idle"), session("s2", "error"))).toBe("Error");
    expect(label(session("s1", "idle"), session("s2", "idle"))).toBe("");
  });

  it("makes a new summary only when the count changes", () => {
    const t = tickets(ticket("a", 1, { sessionIds: ["s1"] }));
    const first = deriveSummaries(empty(), t, sessions(unread("s1", "idle")));
    expect(deriveSummaries(first, t, sessions(unread("s1", "idle")))).toBe(first);
    const read = deriveSummaries(first, t, sessions(session("s1", "idle")));
    expect(read.items.get("a")?.unread).toBeUndefined();
  });
});
