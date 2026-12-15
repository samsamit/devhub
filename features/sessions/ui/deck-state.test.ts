// The Needs you deck's state over card keys (docs/specs/needs-you.md, 5 and
// 9): the front card stays while others come and go, a card answered
// elsewhere stays in front until the person moves on, an answer by drag or
// key is held for Undo, and the deck empties only once nothing is left.

import { describe, expect, it } from "vite-plus/test";
import {
  deckReduce,
  initialDeck,
  type DeckAction,
  type DeckState,
  type GoneWhy,
} from "./deck-state.ts";

const answered = (): GoneWhy => "answered";
const withdrawn = (): GoneWhy => "withdrawn";

/** The deck over `keys`, opened on `front` (or the first). */
const open = (keys: string[], front: string | null = null) => initialDeck(keys.join("\n"), front);
const order = (keys: string[], why = answered): DeckAction => ({
  type: "order",
  joined: keys.join("\n"),
  why,
});
const run = (state: DeckState, ...actions: DeckAction[]) => actions.reduce(deckReduce, state);
const view = (s: DeckState) => ({ keys: s.keys, front: s.front });

describe("the deck's order", () => {
  it("opens on the remembered card while it waits, else the first", () => {
    expect(view(open(["a/1", "b/1"], "b/1"))).toEqual({ keys: ["a/1", "b/1"], front: "b/1" });
    expect(open(["a/1", "b/1"], "gone/1").front).toBe("a/1");
    expect(open([]).front).toBeNull();
  });

  it("keeps the front card while others join and leave", () => {
    const s = run(open(["a/1", "b/1", "c/1"], "b/1"), order(["b/1", "c/1", "d/1"]));
    expect(view(s)).toEqual({ keys: ["b/1", "c/1", "d/1"], front: "b/1" });
    expect(s.stale).toBeNull();
    expect(s.leaving).toBeNull();
  });

  it("an empty deck that gets a card puts it in front", () => {
    expect(run(open([]), order(["a/1"])).front).toBe("a/1");
  });
});

describe("a front card answered or withdrawn elsewhere", () => {
  it("stays in front, in its place, with its note, until the person moves on", () => {
    let s = run(open(["a/1", "b/1", "c/1"], "b/1"), order(["a/1", "c/1", "d/1"]));
    expect(view(s)).toEqual({ keys: ["a/1", "b/1", "c/1", "d/1"], front: "b/1" });
    expect(s.stale).toEqual({ key: "b/1", why: "answered" });
    expect(s.note).toBe("Answered elsewhere.");
    expect(s.leaving).toBeNull();
    // More changes keep it where it was.
    s = run(s, order(["c/1", "d/1"]));
    expect(view(s)).toEqual({ keys: ["b/1", "c/1", "d/1"], front: "b/1" });
    // Moving on drops it.
    s = run(s, { type: "step", by: 1 });
    expect(view(s)).toEqual({ keys: ["c/1", "d/1"], front: "c/1" });
    expect(s.stale).toBeNull();
    expect(s.leaving).toEqual({ key: "b/1", motion: "up" });
  });

  it("says Withdrawn when its session ended", () => {
    const s = run(open(["a/1", "b/1"]), order(["b/1"], withdrawn));
    expect(s.stale).toEqual({ key: "a/1", why: "withdrawn" });
    expect(s.note).toBe("Withdrawn.");
  });

  it("dismissing it brings the next forward, or the one before at the end", () => {
    let s = run(open(["a/1", "b/1"], "b/1"), order(["a/1"]));
    s = run(s, { type: "dismiss", motion: "right" });
    expect(view(s)).toEqual({ keys: ["a/1"], front: "a/1" });
    expect(s.leaving).toEqual({ key: "b/1", motion: "right" });
  });

  it("as the last card, keeps the deck open until dismissed, then empties it", () => {
    let s = run(open(["a/1"]), order([]));
    expect(s.emptied).toBe(false);
    expect(s.front).toBe("a/1");
    s = run(s, { type: "dismiss", motion: "left" });
    expect(s.front).toBeNull();
    expect(s.emptied).toBe(true);
  });

  it("turns Answered elsewhere into Withdrawn once its session's end arrives", () => {
    let ended = false;
    const why = (): GoneWhy => (ended ? "withdrawn" : "answered");
    let s = run(open(["a/1", "b/1"]), order(["a/waiting", "b/1"], why));
    expect(s.stale?.why).toBe("answered");
    ended = true;
    s = run(s, order(["b/1"], why));
    expect(s.stale).toEqual({ key: "a/1", why: "withdrawn" });
    expect(s.note).toBe("Withdrawn.");
  });

  it("a To review card looked at elsewhere says Seen elsewhere", () => {
    const s = run(
      open(["a/review", "b/1"]),
      order(["b/1"], () => "seen"),
    );
    expect(s.stale).toEqual({ key: "a/review", why: "seen" });
    expect(s.note).toBe("Seen elsewhere.");
  });

  it("a waiting card in front turns into its request's card once that is known", () => {
    const s = run(open(["a/waiting", "b/1"]), order(["a/r1", "b/1"]));
    expect(view(s)).toEqual({ keys: ["a/r1", "b/1"], front: "a/r1" });
    expect(s.stale).toBeNull();
  });

  it("a card that wasn't in front just leaves", () => {
    const s = run(open(["a/1", "b/1"]), order(["a/1"]));
    expect(view(s)).toEqual({ keys: ["a/1"], front: "a/1" });
    expect(s.stale).toBeNull();
  });
});

describe("stepping", () => {
  it("moves by one without wrapping", () => {
    let s = open(["a/1", "b/1"]);
    s = run(s, { type: "step", by: -1 });
    expect(s.front).toBe("a/1");
    s = run(s, { type: "step", by: 1 });
    expect(s.front).toBe("b/1");
    expect(s.leaving).toEqual({ key: "a/1", motion: "up" });
    s = run(s, { type: "step", by: 1 });
    expect(s.front).toBe("b/1");
    s = run(s, { type: "step", by: -1 });
    expect(s.leaving).toEqual({ key: "b/1", motion: "down" });
    expect(s.entered).toBe("down");
  });
});

describe("answered here by the card's own buttons", () => {
  it("leaves once the order drops it, flying its way, with no news", () => {
    let s = run(open(["a/1", "b/1"]), { type: "answering", key: "a/1", motion: "left" });
    expect(s.front).toBe("a/1");
    s = run(s, order(["b/1"]));
    expect(view(s)).toEqual({ keys: ["b/1"], front: "b/1" });
    expect(s.leaving).toEqual({ key: "a/1", motion: "left" });
    expect(s.stale).toBeNull();
    expect(s.note).toBe("");
  });

  it("a failed answer makes a later leaving news again", () => {
    let s = run(
      open(["a/1", "b/1"]),
      { type: "answering", key: "a/1", motion: "right" },
      { type: "answerFailed", key: "a/1" },
    );
    s = run(s, order(["b/1"]));
    expect(s.stale?.key).toBe("a/1");
  });

  it("the last card answered empties the deck", () => {
    const s = run(open(["a/1"]), { type: "answering", key: "a/1", motion: "right" }, order([]));
    expect(s.emptied).toBe(true);
  });
});

describe("answered by drag or key: held for Undo", () => {
  const parked = () =>
    run(open(["a/1", "b/1", "c/1"]), {
      type: "sentHere",
      key: "a/1",
      motion: "right",
      hold: "allow",
    });

  it("flies the card off at once and holds its answer", () => {
    const s = parked();
    expect(view(s)).toEqual({ keys: ["b/1", "c/1"], front: "b/1" });
    expect(s.parked).toEqual({ key: "a/1", decision: "allow" });
    expect(s.leaving).toEqual({ key: "a/1", motion: "right" });
  });

  it("Undo brings the card back in front, in its place", () => {
    const s = run(parked(), { type: "unpark" });
    expect(view(s)).toEqual({ keys: ["a/1", "b/1", "c/1"], front: "a/1" });
    expect(s.parked).toBeNull();
    expect(s.leaving).toEqual({ key: "b/1", motion: "down" });
  });

  it("Undo of a request that went meanwhile says so and changes nothing else", () => {
    const s = run(parked(), order(["b/1", "c/1"]), { type: "unpark" });
    expect(view(s)).toEqual({ keys: ["b/1", "c/1"], front: "b/1" });
    expect(s.parked).toBeNull();
    expect(s.note).toBe("It was answered elsewhere meanwhile.");
  });

  it("once sent, the card stays out while the order still holds it", () => {
    let s = run(parked(), { type: "sent", key: "a/1" });
    expect(s.parked).toBeNull();
    s = run(s, order(["a/1", "b/1", "c/1", "d/1"]));
    expect(view(s)).toEqual({ keys: ["b/1", "c/1", "d/1"], front: "b/1" });
    s = run(s, order(["b/1", "c/1", "d/1"]));
    expect(s.stale).toBeNull();
  });

  it("a failed send brings the card back in front with the error", () => {
    const s = run(parked(), { type: "sendFailed", key: "a/1", message: "Session gone" });
    expect(view(s)).toEqual({ keys: ["a/1", "b/1", "c/1"], front: "a/1" });
    expect(s.parked).toBeNull();
    expect(s.note).toBe("Couldn't send the answer: Session gone");
  });

  it("the last card held keeps the deck open for Undo; sending empties it", () => {
    let s = run(open(["a/1"]), {
      type: "sentHere",
      key: "a/1",
      motion: "left",
      hold: "deny",
    });
    expect(s.front).toBeNull();
    expect(s.emptied).toBe(false);
    s = run(s, { type: "sent", key: "a/1" });
    expect(s.emptied).toBe(true);
  });

  it("a question submitted by drag leaves at once with nothing held", () => {
    const s = run(open(["a/1", "b/1"]), { type: "sentHere", key: "a/1", motion: "right" });
    expect(s.parked).toBeNull();
    expect(view(s)).toEqual({ keys: ["b/1"], front: "b/1" });
  });
});

describe("waiting cards held back after an answer (T-3)", () => {
  it("a session's waiting card doesn't flash up between its answer and its status", () => {
    const s = run(
      open(["a/1", "b/1"]),
      { type: "answering", key: "a/1", motion: "right" },
      order(["a/waiting", "b/1"]),
    );
    expect(view(s)).toEqual({ keys: ["b/1"], front: "b/1" });
  });
});
