// The Needs you deck's state over card keys (docs/specs/needs-you.md, 5 and
// 9), pure so it can be tested alone. NeedsYou.tsx feeds it the order (the
// stores' cards, as keys) and what the person does; it decides which card is
// in front, which one plays its exit, and when the deck empties.
//
// - The front card stays while others join and leave.
// - A front card answered or withdrawn elsewhere stays in front (stale), in
//   its place, until the person moves on.
// - A card answered here by drag or key leaves at once; a permission's answer
//   is parked for Undo, and stays out of the deck until the order drops it.

import { frontAfter, heldBack, shownKeys } from "./queue.ts";

/** How a card leaves (and so how the next comes in). */
export type Motion = "up" | "down" | "left" | "right";
/** How a card went elsewhere: answered, its session ended, or (a To review card) looked at. */
export type GoneWhy = "answered" | "withdrawn" | "seen";

const NOTE: Record<GoneWhy, string> = {
  answered: "Answered elsewhere.",
  withdrawn: "Withdrawn.",
  seen: "Seen elsewhere.",
};
export type Decision = "allow" | "deny";

export type DeckState = {
  /** The order this state was made for, joined; the deck's raw keys. */
  joined: string;
  order: readonly string[];
  /** Sessions whose waiting card is held back (queue.ts's `heldBack`). */
  held: ReadonlySet<string>;
  /** Cards answered here by drag or key: out of the deck until the order drops them. */
  answered: ReadonlySet<string>;
  /** The permission answer waiting out its Undo. */
  parked: { key: string; decision: Decision } | null;
  /** The cards shown, in order. */
  keys: readonly string[];
  front: string | null;
  /** The front card, gone from the order, kept until the person moves on. */
  stale: { key: string; why: GoneWhy } | null;
  /** Answered by the card's own buttons: its leaving is no news, and goes this way. */
  mine: { key: string; motion: Motion } | null;
  /** How the front card came in; null when the deck opened on it. */
  entered: Motion | null;
  /** The card playing its exit where the front card is. */
  leaving: { key: string; motion: Motion } | null;
  /** What the status region says about the last change. */
  note: string;
  /** The deck has had cards. */
  seen: boolean;
  /** The deck had cards and has none left, with no Undo waiting: it closes. */
  emptied: boolean;
};

export type DeckAction =
  /** The stores' order changed; `why` says how a card that left went. */
  | { type: "order"; joined: string; why: (key: string) => GoneWhy }
  | { type: "step"; by: 1 | -1 }
  /** Move on from a stale card. */
  | { type: "dismiss"; motion: Motion }
  /** The card's own buttons sent an answer (it leaves when the order drops it). */
  | { type: "answering"; key: string; motion: Motion }
  | { type: "answerFailed"; key: string }
  /** A drag or key answered the front card: it leaves now; `hold` parks a permission's answer. */
  | { type: "sentHere"; key: string; motion: Motion; hold?: Decision }
  | { type: "unpark" }
  | { type: "sent"; key: string }
  | { type: "sendFailed"; key: string; message: string }
  | { type: "left"; key: string };

const split = (joined: string) => (joined ? joined.split("\n") : []);

/** The cards to show: the order without held-back waiting cards and cards answered here. */
const baseOf = (
  order: readonly string[],
  held: ReadonlySet<string>,
  answered: ReadonlySet<string>,
) => shownKeys(order, held).filter((k) => !answered.has(k));

/** `base` with `key` put back where it was in `before`, among the cards that stayed. */
function placed(before: readonly string[], base: readonly string[], key: string): string[] {
  if (base.includes(key)) return [...base];
  const at = before.indexOf(key);
  const stays = new Set(base);
  const index = at < 0 ? base.length : before.slice(0, at).filter((k) => stays.has(k)).length;
  return [...base.slice(0, index), key, ...base.slice(index)];
}

/** How the next card comes in after one leaves `motion`'s way. */
const entering = (motion: Motion): Motion => (motion === "down" ? "down" : "up");

function finish(state: DeckState): DeckState {
  const seen = state.seen || state.keys.length > 0;
  const emptied = state.emptied || (seen && state.keys.length === 0 && state.parked === null);
  return seen === state.seen && emptied === state.emptied ? state : { ...state, seen, emptied };
}

export function initialDeck(joined: string, remembered: string | null): DeckState {
  const keys = split(joined);
  return finish({
    joined,
    order: keys,
    held: new Set(),
    answered: new Set(),
    parked: null,
    keys,
    front: frontAfter([], keys, remembered),
    stale: null,
    mine: null,
    entered: null,
    leaving: null,
    note: "",
    seen: false,
    emptied: false,
  });
}

/** `state` with the front card moved to `target`, the old one leaving `motion`'s way. */
function moveTo(state: DeckState, target: string | null, motion: Motion): DeckState {
  const old = state.front;
  return {
    ...state,
    front: target,
    entered: target === null ? state.entered : entering(motion),
    leaving: old !== null && old !== target ? { key: old, motion } : state.leaving,
  };
}

/** Drops a stale card that is no longer in front. */
function dropStale(state: DeckState): DeckState {
  if (!state.stale || state.stale.key === state.front) return state;
  const key = state.stale.key;
  return { ...state, stale: null, keys: state.keys.filter((k) => k !== key) };
}

function reorder(state: DeckState, joined: string, why: (key: string) => GoneWhy): DeckState {
  const order = split(joined);
  const held = heldBack(state.order, order, state.held);
  const now = new Set(order);
  const answered = new Set([...state.answered].filter((k) => now.has(k)));
  const base = baseOf(order, held, answered);
  const next = { ...state, joined, order, held, answered };
  const front = state.front;
  if (front === null) return { ...next, keys: base, front: base[0] ?? null };
  if (base.includes(front)) {
    return { ...next, keys: base, stale: state.stale?.key === front ? null : state.stale };
  }
  if (state.stale?.key === front) {
    // How it went can show only later: a stopped session's request goes before its status.
    const gone = why(front);
    const stale = gone === state.stale.why ? state.stale : { key: front, why: gone };
    const note = stale === state.stale ? state.note : NOTE[gone];
    return { ...next, keys: placed(state.keys, base, front), stale, note };
  }
  if (state.mine?.key === front) {
    const target = frontAfter(state.keys, base, front);
    return { ...moveTo({ ...next, keys: base, mine: null, note: "" }, target, state.mine.motion) };
  }
  // A session's waiting card becomes its request's card once that is known.
  if (front.endsWith("/waiting")) {
    const session = front.slice(0, front.indexOf("/") + 1);
    const asked = base.find((k) => k.startsWith(session));
    if (asked !== undefined) return { ...next, keys: base, front: asked };
  }
  // Gone elsewhere: it stays in front, in its place, until the person moves on.
  const gone = why(front);
  return {
    ...next,
    keys: placed(state.keys, base, front),
    stale: { key: front, why: gone },
    note: NOTE[gone],
  };
}

function reduce(state: DeckState, action: DeckAction): DeckState {
  switch (action.type) {
    case "order":
      return action.joined === state.joined ? state : reorder(state, action.joined, action.why);
    case "step": {
      const at = state.front === null ? -1 : state.keys.indexOf(state.front);
      const target = at < 0 ? undefined : state.keys[at + action.by];
      if (target === undefined) return state;
      return dropStale({ ...moveTo(state, target, action.by > 0 ? "up" : "down"), note: "" });
    }
    case "dismiss": {
      const key = state.stale?.key;
      if (key === undefined || key !== state.front) return state;
      const keys = state.keys.filter((k) => k !== key);
      const target = frontAfter(state.keys, keys, key);
      return { ...moveTo({ ...state, keys, stale: null }, target, action.motion), note: "" };
    }
    case "answering":
      return { ...state, mine: { key: action.key, motion: action.motion } };
    case "answerFailed":
      return state.mine?.key === action.key ? { ...state, mine: null } : state;
    case "sentHere": {
      if (action.key !== state.front) return state;
      const answered = new Set(state.answered).add(action.key);
      const keys = state.keys.filter((k) => k !== action.key);
      const target = frontAfter(state.keys, keys, action.key);
      return moveTo(
        {
          ...state,
          answered,
          keys,
          parked: action.hold ? { key: action.key, decision: action.hold } : state.parked,
          note: "",
        },
        target,
        action.motion,
      );
    }
    case "unpark": {
      const parked = state.parked;
      if (!parked) return state;
      return comeBack(state, parked.key, "It was answered elsewhere meanwhile.", "");
    }
    case "sent":
      return state.parked?.key === action.key ? { ...state, parked: null } : state;
    case "sendFailed":
      return comeBack(state, action.key, "", `Couldn't send the answer: ${action.message}`);
    case "left":
      return state.leaving?.key === action.key ? { ...state, leaving: null } : state;
  }
}

/** A card answered here comes back in front (Undo, a failed send); `goneNote` when it can't. */
function comeBack(state: DeckState, key: string, goneNote: string, note: string): DeckState {
  const answered = new Set(state.answered);
  answered.delete(key);
  const parked = state.parked?.key === key ? null : state.parked;
  const base = baseOf(state.order, state.held, answered);
  if (!base.includes(key)) return { ...state, answered, parked, note: goneNote || note };
  // A stale front card goes behind for good: the person moved on from it.
  return { ...moveTo({ ...state, answered, parked, keys: base, stale: null }, key, "down"), note };
}

export function deckReduce(state: DeckState, action: DeckAction): DeckState {
  return finish(reduce(state, action));
}
