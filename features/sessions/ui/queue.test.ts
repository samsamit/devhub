import { emptyState, type HubEvent, type ItemState } from "@dev-hub/core/client";
import { describe, expect, it } from "vite-plus/test";
import type { ChatItem, SessionSummary } from "../chat.ts";
import type { Attention } from "./notifications.ts";
import {
  applyRequestEvent,
  fromRequests,
  deckCards,
  frontAfter,
  heldBack,
  shownKeys,
  touchesRequests,
  type Asking,
} from "./queue.ts";

const permission = (requestId: string, at: string, status = "pending") =>
  ({
    id: `request:${requestId}`,
    at,
    kind: "permission",
    requestId,
    toolName: "Bash",
    input: { command: "ls" },
    status,
  }) as ChatItem;
const question = (requestId: string, at: string, status = "pending") =>
  ({
    id: `request:${requestId}`,
    at,
    kind: "question",
    requestId,
    questions: [],
    status,
    answers: null,
  }) as ChatItem;
const item = (sessionId: string, it: ChatItem): HubEvent =>
  ({ type: "sessions.item", sessionId, item: it }) as HubEvent;
const session = (id: string, status: SessionSummary["status"], updatedAt = "t") =>
  ({ id, status, updatedAt, parentId: null }) as SessionSummary;
const upserted = (s: SessionSummary): HubEvent =>
  ({ type: "sessions.upserted", session: s }) as HubEvent;

const run = (events: HubEvent[], from: ItemState<Asking> = emptyState) =>
  events.reduce(applyRequestEvent, from);

describe("applyRequestEvent", () => {
  it("adds a session's pending permission or question", () => {
    const state = run([item("a", permission("r1", "t1")), item("b", question("r2", "t2"))]);
    expect(state.ids).toEqual(["a", "b"]);
    expect(state.items.get("a")?.requests.map((r) => r.requestId)).toEqual(["r1"]);
    expect(state.items.get("b")?.requests[0]?.kind).toBe("question");
  });

  it("drops a request once answered, and the session with its last one", () => {
    const two = run([item("a", permission("r1", "t1")), item("a", permission("r2", "t2"))]);
    expect(two.items.get("a")?.requests.map((r) => r.requestId)).toEqual(["r1", "r2"]);
    const one = run([item("a", permission("r1", "t1", "allowed"))], two);
    expect(one.items.get("a")?.requests.map((r) => r.requestId)).toEqual(["r2"]);
    const none = run([item("a", permission("r2", "t2", "denied"))], one);
    expect(none.ids).toEqual([]);
  });

  it("drops an answered question", () => {
    const state = run([
      item("a", question("r1", "t1")),
      item("a", question("r1", "t1", "answered")),
    ]);
    expect(state.ids).toEqual([]);
  });

  it("keeps the other sessions' entries as they are", () => {
    const before = run([item("a", permission("r1", "t1")), item("b", permission("r2", "t2"))]);
    const after = run([item("b", permission("r3", "t3"))], before);
    expect(after.items.get("a")).toBe(before.items.get("a"));
    expect(after.items.get("b")).not.toBe(before.items.get("b"));
    expect(after.ids).toBe(before.ids);
  });

  it("leaves the state alone for anything else", () => {
    const before = run([item("a", permission("r1", "t1"))]);
    const text = { id: "m1", at: "t", kind: "assistant", text: "Hi", streaming: false } as ChatItem;
    const events = [
      item("a", text),
      upserted(session("a", "waiting")),
      upserted(session("a", "running")),
      { type: "sessions.delta", sessionId: "a", itemId: "m1", text: "x" } as HubEvent,
      item("a", permission("r9", "t9", "denied")),
    ];
    expect(run(events, before)).toBe(before);
  });

  it("forgets a session that was removed or ended", () => {
    const before = run([item("a", permission("r1", "t1")), item("b", permission("r2", "t2"))]);
    expect(run([{ type: "sessions.removed", id: "a" } as HubEvent], before).ids).toEqual(["b"]);
    expect(run([upserted(session("b", "stopped"))], before).ids).toEqual(["a"]);
  });
});

describe("touchesRequests", () => {
  it("is true only for events that can change the requests", () => {
    expect(touchesRequests(item("a", permission("r1", "t1")))).toBe(true);
    expect(touchesRequests({ type: "sessions.removed", id: "a" } as HubEvent)).toBe(true);
    expect(touchesRequests(upserted(session("a", "idle")))).toBe(true);
    expect(touchesRequests(upserted(session("a", "running")))).toBe(false);
    expect(
      touchesRequests({
        type: "sessions.delta",
        sessionId: "a",
        itemId: "m",
        text: "x",
      } as HubEvent),
    ).toBe(false);
  });
});

describe("fromRequests", () => {
  it("groups the loaded requests by session", () => {
    const state = fromRequests([
      { sessionId: "a", item: permission("r1", "t1") },
      { sessionId: "b", item: question("r2", "t2") },
      { sessionId: "a", item: permission("r3", "t3") },
    ]);
    expect(state.ids).toEqual(["a", "b"]);
    expect(state.items.get("a")?.requests.map((r) => r.requestId)).toEqual(["r1", "r3"]);
  });
});

describe("deckCards", () => {
  const sessions = new Map(
    [
      session("a", "waiting", "t5"),
      session("b", "waiting", "t1"),
      session("c", "waiting", "t3"),
      session("done", "idle", "t4"),
      session("failed", "error", "t2"),
    ].map((s) => [s.id, s]),
  );
  const attention: Attention = new Map([
    ["done", "finished"],
    ["a", "waiting"],
    ["failed", "error"],
    ["b", "waiting"],
    ["c", "waiting"],
  ]);
  const asking = run([
    item("a", permission("r1", "t0")),
    item("b", question("r2", "t2")),
    item("a", permission("r3", "t4")),
  ]);
  const cards = deckCards(attention, asking, sessions);

  it("has one card per request, across sessions by when each was asked, oldest first", () => {
    // c's request isn't known (yet): its card goes by the session's last change.
    expect(cards.filter((c) => c.kind !== "review").map((c) => c.key)).toEqual([
      "a/r1",
      "b/r2",
      "c/waiting",
      "a/r3",
    ]);
    expect(cards[0]).toEqual({ key: "a/r1", kind: "request", sessionId: "a", requestId: "r1" });
    expect(cards[2]).toEqual({ key: "c/waiting", kind: "waiting", sessionId: "c" });
  });

  it("puts the finished and failed sessions to review last, oldest first", () => {
    expect(cards.slice(-2)).toEqual([
      { key: "failed/review", kind: "review", sessionId: "failed" },
      { key: "done/review", kind: "review", sessionId: "done" },
    ]);
  });

  it("holds every session the title counts, and only those", () => {
    expect(new Set(cards.map((c) => (c.kind === "item" ? c.id : c.sessionId)))).toEqual(
      new Set(attention.keys()),
    );
  });

  it("puts the features' items among the requests by when each began waiting (T-37)", () => {
    const items = [
      { kind: "room", id: "r1", since: "t1" },
      { kind: "candidate", id: "c1", since: "t9" },
    ];
    const keys = deckCards(attention, asking, sessions, items).map((c) => c.key);
    expect(keys).toEqual([
      "a/r1",
      "@room/r1",
      "b/r2",
      "c/waiting",
      "a/r3",
      "@candidate/c1",
      "failed/review",
      "done/review",
    ]);
    expect(deckCards(attention, asking, sessions, items)[1]).toEqual({
      key: "@room/r1",
      kind: "item",
      item: "room",
      id: "r1",
    });
  });

  it("leaves out a request of a session the title doesn't count", () => {
    const more = run([item("x", permission("r9", "t0"))], asking);
    expect(
      deckCards(attention, more, sessions).some((c) => c.kind !== "item" && c.sessionId === "x"),
    ).toBe(false);
  });
});

describe("frontAfter", () => {
  const deck = ["a", "b", "c", "d"];

  it("keeps the front card while it stays, whatever arrives or leaves around it", () => {
    expect(frontAfter(deck, ["b", "c", "d", "e"], "c")).toBe("c");
    expect(frontAfter(deck, ["a", "c"], "c")).toBe("c");
  });

  it("brings forward the card that followed the one that left", () => {
    expect(frontAfter(deck, ["a", "c", "d"], "b")).toBe("c");
    expect(frontAfter(deck, ["a", "d"], "b")).toBe("d");
  });

  it("goes back to the card before when the last one left", () => {
    expect(frontAfter(deck, ["a", "b", "c"], "d")).toBe("c");
  });

  it("is the first card with no front yet or a front never seen, and null for an empty deck", () => {
    expect(frontAfter([], deck, null)).toBe("a");
    expect(frontAfter([], deck, "zz")).toBe("a");
    expect(frontAfter(deck, [], "b")).toBeNull();
  });
});

describe("heldBack", () => {
  it("holds back the waiting card a session shows between its answer and its status", () => {
    const held = heldBack(["a/r1", "b/r2"], ["a/waiting", "b/r2"], new Set());
    expect([...held]).toEqual(["a"]);
    expect(shownKeys(["a/waiting", "b/r2"], held)).toEqual(["b/r2"]);
  });

  it("lets go once the session leaves the deck or asks again", () => {
    const held = new Set(["a"]);
    expect([...heldBack(["a/waiting", "b/r2"], ["b/r2"], held)]).toEqual([]);
    expect([...heldBack(["a/waiting"], ["a/r3"], held)]).toEqual([]);
  });

  it("keeps a waiting card the session showed from the start", () => {
    const held = heldBack(["c/waiting"], ["c/waiting", "d/r1"], new Set());
    expect(shownKeys(["c/waiting", "d/r1"], held)).toEqual(["c/waiting", "d/r1"]);
  });

  it("is the same set while nothing changes", () => {
    const held = new Set(["a"]);
    expect(heldBack(["a/waiting"], ["a/waiting"], held)).toBe(held);
  });
});
