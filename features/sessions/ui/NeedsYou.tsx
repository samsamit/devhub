// Needs you: everything waiting for the user as a stack of cards floating over
// the panes, which stay as they were (spec: docs/specs/needs-you.md). One card
// per request (a permission or a question, from subagents and room members
// too) and per item other features add (a room proposal, a candidate: core's
// needs-you.ts), oldest first, each answerable in place; then the finished and
// failed sessions not looked at since, to open. Its sessions
// are the ones the page title counts (notifications.ts), so the two never
// differ. `QueueCount` is the sidebar's way in, `openNeedsYou` the command's.
//
// The front card is dragged: right and left answer (a permission's answer held
// for Undo), up and down step; the keys and buttons do the same. The deck's
// state is deck-state.ts's reducer over card keys, the drag rules swipe.ts's.
// The deck subscribes to the order only, as one string; each card to its own
// session and request (D13).

import {
  ariaShortcut,
  focusPane,
  isMac,
  isTypingTarget,
  needsYouKind,
  needsYouNow,
  observable,
  openView,
  subscribeNeedsYou,
  useItem,
  useNeedsYouCount,
  type PaneId,
  type ViewRef,
} from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  SidebarButton,
  Skeleton,
} from "@dev-hub/core/ui";
import { ChevronDownIcon, ChevronUpIcon, CircleCheckIcon, HandIcon, XIcon } from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { ask } from "./chat/PermissionCard.tsx";
import { DeckCard } from "./DeckCard.tsx";
import {
  answer,
  askingStore,
  retryList,
  sessionsStore,
  useRequestsError,
  useSessionsList,
} from "./data.ts";
import {
  deckReduce,
  initialDeck,
  type DeckState,
  type GoneWhy,
  type Motion,
} from "./deck-state.ts";
import { attentionNow, subscribeAttention, useAttentionCount } from "./notifications.ts";
import { deckCards, type DeckCard as Card, type RequestItem } from "./queue.ts";
import { shortcutText } from "./shortcut-text.ts";
import type { Release } from "./swipe.ts";
import { rest, useDeckDrag } from "./use-deck-drag.ts";

export const QUEUE_SHORTCUT = "g n";
/** How long a permission answered by drag or key waits for Undo before it is sent. */
export const UNDO_MS = 5000;

const shown = observable(false);
/** The card in front when the deck last closed: it opens there again while it waits. */
let remembered: string | null = null;
/**
 * What had focus when the deck opened, where focus goes back to when it closes.
 * Radix's own return would find nothing when that was the Needs you row, gone
 * once nothing waits.
 */
let returnTo: Element | null = null;
/** Sends an answer still held for Undo at once; set while one is held. */
let flushHeld: (() => void) | null = null;
/** Whether a deck is on screen to show a failed send; else the deck opens again to show it. */
let deckShown = false;
/** A held answer that failed after the deck closed: the reopened deck says so. */
let failedAfterClose: string | null = null;

/** Opens the deck over the panes (the panes stay as they are). */
export function openNeedsYou() {
  if (!shown.get()) returnTo = document.activeElement;
  shown.set(true);
}
/** The card a session's request mention opens on: its first request, else its waiting card. */
export function cardFor(sessionId: string, order: readonly string[]): string | null {
  const mine = order.filter((key) => key.startsWith(`${sessionId}/`));
  return (
    mine.find((key) => !key.endsWith("/waiting") && !key.endsWith("/review")) ?? mine[0] ?? null
  );
}

/**
 * Opens the deck on a session's card (a request mention's Answer), for the
 * person to answer there with the deck's own buttons; it answers nothing.
 */
export function openNeedsYouAt(sessionId: string) {
  if (!shown.get()) {
    const key = cardFor(sessionId, readOrder().split("\n"));
    if (key) remembered = key;
  }
  openNeedsYou();
}

/** Closes the deck; an answer held for Undo is sent now (the person passed on Undo). */
function closeNeedsYou() {
  flushHeld?.();
  shown.set(false);
}

const cardsNow = () =>
  deckCards(attentionNow(), askingStore.getState(), sessionsStore.getState().items, needsYouNow());

function subscribeOrder(listener: () => void) {
  const offs = [
    subscribeAttention(listener),
    subscribeNeedsYou(listener),
    askingStore.subscribe(listener),
    sessionsStore.subscribe(listener),
  ];
  return () => offs.forEach((off) => off());
}

/** The cards' keys as one string, so the deck re-renders only when they or their order change. */
const readOrder = () =>
  cardsNow()
    .map((c) => c.key)
    .join("\n");

/** A card from its key (queue.ts's `deckCards` makes the keys). */
function cardOf(key: string): Card {
  const at = key.indexOf("/");
  if (key.startsWith("@"))
    return { key, kind: "item", item: key.slice(1, at), id: key.slice(at + 1) };
  const sessionId = key.slice(0, at);
  const rest = key.slice(at + 1);
  return rest === "waiting" || rest === "review"
    ? { key, kind: rest, sessionId }
    : { key, kind: "request", sessionId, requestId: rest };
}

/** The request a card asks, while it waits. */
function requestOf(key: string): RequestItem | undefined {
  const card = cardOf(key);
  if (card.kind !== "request") return undefined;
  return askingStore
    .getState()
    .items.get(card.sessionId)
    ?.requests.find((r) => r.requestId === card.requestId);
}

/** A session that ended (an idle one only finished its turn): its requests were withdrawn. */
const ended = new Set<string | undefined>(["stopped", "error", undefined]);
/** How a card that left the order went: its session ended, it was looked at, or answered elsewhere. */
function goneWhy(key: string): GoneWhy {
  const card = cardOf(key);
  if (card.kind === "review") return "seen";
  if (card.kind === "item") {
    // A kind whose feature was switched off can't say: its item no longer waits here.
    const kind = needsYouKind(card.item);
    return kind ? (kind.gone?.(card.id) ?? "answered") : "withdrawn";
  }
  const status = sessionsStore.getState().items.get(card.sessionId)?.status;
  return ended.has(status) ? "withdrawn" : "answered";
}

const reducedQuery = "(prefers-reduced-motion: reduce)";
function subscribeReduced(listener: () => void) {
  if (typeof matchMedia !== "function") return () => {};
  const query = matchMedia(reducedQuery);
  query.addEventListener?.("change", listener);
  return () => query.removeEventListener?.("change", listener);
}
const readReduced = () => typeof matchMedia === "function" && matchMedia(reducedQuery).matches;
const useReducedMotion = () => useSyncExternalStore(subscribeReduced, readReduced, () => false);

const Face = memo(DeckCard);

/** The sidebar row's words for what waits: sessions, and the features' items. */
export function queueLabel(sessions: number, items: number): string {
  const count = sessions + items;
  if (items === 0) return count === 1 ? "1 session needs you" : `${count} sessions need you`;
  return count === 1 ? "1 thing needs you" : `${count} things need you`;
}

/**
 * The sidebar's count of what needs the user: the sessions the page title
 * counts plus the items other features add (a room proposal, a candidate),
 * opening the deck; nothing while none does. Its shortcut and the palette
 * still open the deck then, with its empty state.
 */
export function QueueCount() {
  const sessions = useAttentionCount();
  const items = useNeedsYouCount();
  const count = sessions + items;
  if (count === 0) return null;
  const label = queueLabel(sessions, items);
  return (
    <SidebarButton
      aria-label={`Needs you: ${label}`}
      aria-keyshortcuts={ariaShortcut(QUEUE_SHORTCUT, isMac)}
      title={`Needs you (${shortcutText(QUEUE_SHORTCUT)})`}
      onClick={openNeedsYou}
      icon={<HandIcon className="text-status-waiting" />}
      trailing={
        <Badge data-queue-count className="bg-status-waiting-soft text-status-waiting">
          {count}
        </Badge>
      }
    >
      Needs you
    </SidebarButton>
  );
}

/** What the deck's keys do; set by the deck while it is open. */
type DeckKeys = {
  act: (side: "left" | "right") => boolean;
  step: (by: 1 | -1) => boolean;
  undo: () => boolean;
};

/**
 * Whether the deck's arrow keys apply where focus is: the card itself, the
 * backdrop or a floating control. Inside the card's form (its fields, choices
 * and buttons) arrows keep their own meaning.
 */
function deckKeyTarget(target: EventTarget | null, content: Element): boolean {
  if (!(target instanceof Element) || isTypingTarget(target)) return false;
  return (
    target === content ||
    target.hasAttribute("data-deck-front") ||
    target.closest("[data-deck-controls]") !== null
  );
}

/** The deck's host, mounted once for the page's lifetime (a background component). */
export function NeedsYouDialog() {
  const open = useSyncExternalStore(shown.subscribe, shown.get, shown.get);
  // Switched off, the feature's UI goes: the deck doesn't come back when it is switched on.
  useEffect(() => () => shown.set(false), []);
  const keys = useRef<DeckKeys>(null);
  // Set when something opened from a card closed the deck: focus goes to its pane, not back.
  const toPane = useRef<PaneId | null>(null);
  // Whether the press of a click began on the backdrop: a text selection let go there doesn't close.
  const pressedBackdrop = useRef(false);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const deck = keys.current;
    if (!deck) return;
    const mod = isMac ? event.metaKey : event.ctrlKey;
    if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "z") {
      if (!isTypingTarget(event.target) && deck.undo()) event.preventDefault();
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!deckKeyTarget(event.target, event.currentTarget)) return;
    const run: Record<string, () => unknown> = {
      ArrowRight: () => deck.act("right"),
      ArrowLeft: () => deck.act("left"),
      ArrowUp: () => deck.step(1),
      ArrowDown: () => deck.step(-1),
    };
    const action = run[event.key];
    if (!action) return;
    event.preventDefault();
    // A held key answers once.
    if (!event.repeat) action();
  };
  const leave = useCallback((pane: PaneId) => {
    toPane.current = pane;
    closeNeedsYou();
  }, []);
  const openRight = useCallback(
    (view: ViewRef) => {
      leave("right");
      openView(view, "right");
    },
    [leave],
  );
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? openNeedsYou() : closeNeedsYou())}>
      {/* No frame: the content is the whole window, a dimmed backdrop with the stack on it. */}
      <DialogContent
        aria-describedby={undefined}
        showCloseButton={false}
        data-deck-backdrop
        className="inset-0 top-0 left-0 flex h-dvh max-h-none w-screen max-w-none translate-x-0 translate-y-0 flex-col items-center justify-center gap-5 overflow-hidden rounded-none bg-background/75 p-4 ring-0 backdrop-blur-sm sm:max-w-none"
        onKeyDown={onKeyDown}
        onPointerDown={(event) => {
          pressedBackdrop.current = (event.target as Element).hasAttribute("data-deck-backdrop");
        }}
        onClick={(event) => {
          const backdrop = (event.target as Element).hasAttribute("data-deck-backdrop");
          if (backdrop && pressedBackdrop.current) closeNeedsYou();
          pressedBackdrop.current = false;
        }}
        // Focus starts on the card in front, or on the deck itself while it is empty.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          const content = event.currentTarget as HTMLElement;
          (content.querySelector<HTMLElement>("[data-deck-front]") ?? content).focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const back = returnTo;
          returnTo = null;
          const gone =
            !(back instanceof HTMLElement) || back === document.body || !back.isConnected;
          if (toPane.current) {
            focusPane(toPane.current);
            toPane.current = null;
          } else if (gone) focusPane("center");
          else back.focus();
        }}
        // Escape in a filled field (an Other answer) leaves the field for the card rather than
        // closing the deck, so what was typed isn't lost; a second Escape closes it.
        onEscapeKeyDown={(event) => {
          const active = document.activeElement;
          if (!isTypingTarget(active) || !(active as HTMLInputElement).value) return;
          event.preventDefault();
          active?.closest<HTMLElement>("[data-deck-front]")?.focus();
        }}
      >
        <DialogTitle className="sr-only">Needs you</DialogTitle>
        <Deck keys={keys} onOpen={openRight} onLeave={leave} />
      </DialogContent>
    </Dialog>
  );
}

/** How a card leaves (tw-animate's exit, from wherever a drag let it go). */
const EXIT: Record<Motion, { className: string; style?: CSSProperties }> = {
  right: {
    className: "duration-250 ease-in",
    style: { "--tw-exit-translate-x": "110vw", "--tw-exit-rotate": "20deg" } as CSSProperties,
  },
  left: {
    className: "duration-250 ease-in",
    style: { "--tw-exit-translate-x": "-110vw", "--tw-exit-rotate": "-20deg" } as CSSProperties,
  },
  up: { className: "slide-out-to-top-10 zoom-out-90 duration-200 ease-out" },
  down: { className: "slide-out-to-bottom-10 duration-200 ease-out" },
};
/** How the next card comes in: from behind the stack (up and right), or back from below. */
const ENTER: Record<Motion, string> = {
  up: "zoom-in-95 slide-in-from-top-3 slide-in-from-right-3",
  right: "zoom-in-95 slide-in-from-top-3 slide-in-from-right-3",
  left: "zoom-in-95 slide-in-from-top-3 slide-in-from-right-3",
  down: "slide-in-from-bottom-10",
};
const LEAVE_MS = 260;

/** The words of a card's two sides (its cue and keys); null when a side drag does nothing. */
type Sides = { right: string; left: string } | null;
function sidesOf(state: DeckState, key: string): Sides {
  if (state.stale?.key === key) return { right: "Dismiss", left: "Dismiss" };
  const kind = requestOf(key)?.kind;
  if (kind === "permission") return { right: "Allow", left: "Deny" };
  if (kind === "question") return { right: "Submit", left: "Skip" };
  return null;
}

const GONE_NOTE: Record<GoneWhy, string> = {
  answered: "Answered elsewhere.",
  withdrawn: "Withdrawn.",
  seen: "Seen elsewhere.",
};

const CARD =
  "relative flex max-h-[70dvh] min-w-0 flex-col overflow-hidden rounded-3xl bg-card shadow-2xl ring-1 ring-foreground/10 [grid-area:1/1]";

function Deck({
  keys: deckKeys,
  onOpen,
  onLeave,
}: {
  keys: RefObject<DeckKeys | null>;
  onOpen: (view: ViewRef) => void;
  onLeave: (pane: PaneId) => void;
}) {
  const load = useSessionsList();
  const failed = useRequestsError();
  const reduced = useReducedMotion();
  const joined = useSyncExternalStore(subscribeOrder, readOrder, readOrder);
  const [state, dispatch] = useReducer(deckReduce, joined, (j) => initialDeck(j, remembered));
  // The order changed (a card joined or left): the reducer keeps the front card if it can.
  if (state.joined !== joined) dispatch({ type: "order", joined, why: goneWhy });
  // The latest state, for handlers that run between renders.
  const now = useRef(state);
  now.current = state;
  const frontRef = useRef<HTMLDivElement>(null);
  /** The card whose answer was just sent here, read right after a submit by drag or key. */
  const submitted = useRef<string | null>(null);
  /** A line under the stack: why a drag didn't count, or that there's nowhere to go. */
  const [hint, setHint] = useState(() => {
    const failed = failedAfterClose;
    failedAfterClose = null;
    return failed ? `Couldn't send the answer: ${failed}` : "";
  });
  useEffect(() => {
    deckShown = true;
    return () => {
      deckShown = false;
    };
  }, []);

  const { keys, front, parked, leaving } = state;
  const at = front === null ? -1 : keys.indexOf(front);

  const step = (by: 1 | -1): boolean => {
    const s = now.current;
    const i = s.front === null ? -1 : s.keys.indexOf(s.front);
    if (i < 0 || s.keys[i + by] === undefined) {
      setHint(by > 0 ? "This is the last card." : "This is the first card.");
      return false;
    }
    setHint("");
    dispatch({ type: "step", by });
    return true;
  };

  // --- Answers held for Undo -----------------------------------------------------
  const send = useCallback((held: NonNullable<DeckState["parked"]>) => {
    dispatch({ type: "sent", key: held.key });
    const request = requestOf(held.key);
    // Answered elsewhere or withdrawn meanwhile: nothing to send.
    if (!request || request.status !== "pending") return;
    const card = cardOf(held.key);
    if (card.kind === "item") return;
    answer(card.sessionId, {
      requestId: request.requestId,
      decision: held.decision,
    }).catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      if (deckShown) {
        dispatch({ type: "sendFailed", key: held.key, message });
        return;
      }
      // Sent as the deck closed: it opens again at that card, saying what went wrong.
      failedAfterClose = message;
      remembered = held.key;
      openNeedsYou();
    });
  }, []);
  useEffect(() => {
    if (!parked) return;
    const flush = () => {
      clearTimeout(timer);
      if (flushHeld === flush) flushHeld = null;
      send(parked);
    };
    const timer = setTimeout(flush, UNDO_MS);
    flushHeld = flush;
    return () => {
      clearTimeout(timer);
      if (flushHeld === flush) flushHeld = null;
    };
  }, [parked, send]);
  const undo = (): boolean => {
    if (!now.current.parked) return false;
    setHint("");
    dispatch({ type: "unpark" });
    return true;
  };

  /** A drag or key to one side: answer, submit, skip or dismiss the front card. */
  const act = (side: "left" | "right"): boolean => {
    const s = now.current;
    const key = s.front;
    if (key === null) return false;
    if (s.stale?.key === key) {
      setHint("");
      dispatch({ type: "dismiss", motion: side });
      return true;
    }
    const request = requestOf(key);
    if (request?.kind === "permission") {
      // Only the latest answer can be undone: one held before goes now.
      flushHeld?.();
      setHint("");
      dispatch({ type: "sentHere", key, motion: side, hold: side === "right" ? "allow" : "deny" });
      return true;
    }
    if (request?.kind === "question") {
      // Left skips: the card goes behind the stack and nothing is sent.
      if (side === "left") return step(1);
      // Right submits through the card's own form, so its validation runs; it sends only when valid.
      submitted.current = null;
      frontRef.current?.querySelector("form")?.requestSubmit();
      if (submitted.current !== key) {
        setHint("Choose an answer first.");
        return false;
      }
      setHint("");
      dispatch({ type: "sentHere", key, motion: side });
      return true;
    }
    return false;
  };

  const onRelease = (release: Release): boolean => {
    if (release.kind === "spring") {
      if (release.why === "hurried") setHint("Drag past the line and let go to answer.");
      return false;
    }
    if (release.kind === "up") return step(1);
    if (release.kind === "down") return step(-1);
    return act(release.kind);
  };
  const { drop: dropDrag, ...drag } = useDeckDrag(onRelease);

  useEffect(() => {
    deckKeys.current = { act, step, undo };
  });

  // --- Answers sent by the card's own buttons ---------------------------------------
  const onAnswering = useCallback((key: string, motion: Motion) => {
    submitted.current = key;
    dispatch({ type: "answering", key, motion });
  }, []);
  const onFailed = useCallback((key: string, message: string) => {
    if (now.current.answered.has(key)) dispatch({ type: "sendFailed", key, message });
    else dispatch({ type: "answerFailed", key });
  }, []);

  // --- Effects of the state ---------------------------------------------------------
  useEffect(() => {
    remembered = front;
  }, [front]);
  // Once the card has played its exit, it goes.
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => dispatch({ type: "left", key: leaving.key }), LEAVE_MS);
    return () => clearTimeout(timer);
  }, [leaving]);
  // Another card in front ends any drag (it never carries over), and a card back in front
  // (Undo, a failed send) rests in place, wherever a drag let it go.
  useLayoutEffect(() => {
    dropDrag();
    if (frontRef.current) rest(frontRef.current, true);
  }, [front, dropDrag]);
  // Focus follows the front card when it was on the card that left (or lost).
  useEffect(() => {
    const active = document.activeElement;
    const dialog = document.querySelector<HTMLElement>("[data-deck-backdrop]");
    if (active && active !== document.body && dialog?.contains(active)) {
      if (!active.closest("[data-deck-leaving]")) return;
    }
    (frontRef.current ?? dialog)?.focus();
  }, [front]);
  // The last card went: the deck closes.
  useEffect(() => {
    if (state.emptied) closeNeedsYou();
  }, [state.emptied]);

  const error = load.state === "error" ? load.message : failed;
  const behind = at < 0 ? 0 : Math.min(2, keys.length - at - 1);
  const frontCard = useMemo(() => (front === null ? null : cardOf(front)), [front]);
  const leavingCard = useMemo(() => (leaving ? cardOf(leaving.key) : null), [leaving]);
  const sides = front === null ? null : sidesOf(state, front);
  // A stopped session's request goes before its status arrives: the card turns Withdrawn then.
  const frontSession = frontCard && frontCard.kind !== "item" ? frontCard.sessionId : "";
  const frontStatus = useItem(sessionsStore, frontSession, (x) => x?.status);
  const stale = state.stale && state.stale.key === front ? state.stale.why : null;
  const gone = stale === "answered" && frontSession && ended.has(frontStatus) ? "withdrawn" : stale;
  const count = front === null ? "" : `${at + 1} of ${keys.length}`;
  // The card says it went elsewhere itself; other news (a failed send) shows under the stack.
  const note = gone ? GONE_NOTE[gone] : state.note;
  const line = hint || (gone ? "" : note);
  const said = [note, hint, count ? `Card ${count}.` : ""].filter(Boolean).join(" ");

  return (
    <>
      <span data-deck-announce role="status" className="sr-only">
        {said}
      </span>
      {error ? (
        <Alert variant="destructive" className="w-full max-w-2xl">
          <AlertTitle>Couldn't load what needs you</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2">
            <span>{error}</span>
            <Button variant="outline" size="sm" onClick={retryList}>
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {frontCard ? (
        // The stack: up to two cards behind, offset up and right, the front card on top.
        <div className="relative mt-8 grid min-h-0 w-full max-w-2xl min-w-0">
          {behind > 1 ? (
            <div
              aria-hidden
              className="absolute inset-0 origin-top-right translate-x-6 -translate-y-6 scale-92 rounded-3xl bg-card shadow-lg ring-1 ring-foreground/10 brightness-85"
            />
          ) : null}
          {behind > 0 ? (
            <div
              aria-hidden
              className="absolute inset-0 origin-top-right translate-x-3 -translate-y-3 scale-96 rounded-3xl bg-card shadow-xl ring-1 ring-foreground/10 brightness-95"
            />
          ) : null}
          {leaving && leavingCard ? (
            <div
              key={leaving.key}
              data-deck-leaving
              inert
              aria-hidden
              style={reduced ? undefined : EXIT[leaving.motion].style}
              className={`group/deck pointer-events-none z-10 animate-out fade-out-0 fill-mode-forwards ${CARD} ${reduced ? "duration-120" : EXIT[leaving.motion].className}`}
            >
              <Cue sides={sidesOf(state, leaving.key)} />
              <div className="min-h-0 overflow-y-auto p-5">
                <Face
                  card={leavingCard}
                  onAnswering={onAnswering}
                  onFailed={onFailed}
                  onOpen={onOpen}
                  onLeave={onLeave}
                />
              </div>
            </div>
          ) : null}
          <div
            key={frontCard.key}
            ref={frontRef}
            data-deck-front
            tabIndex={-1}
            role="group"
            aria-roledescription="card"
            aria-label={`Card ${count}`}
            aria-description={describe(sides)}
            {...drag}
            className={`group/deck cursor-grab touch-none outline-none focus-visible:ring-2 focus-visible:ring-ring/60 data-dragging:cursor-grabbing data-dragging:**:cursor-grabbing ${CARD} ${state.entered ? `animate-in fade-in-0 ${reduced ? "duration-120" : `${ENTER[state.entered]} duration-200 ease-out`}` : ""}`}
          >
            <Cue sides={sides} />
            <div className="min-h-0 overflow-y-auto p-5">
              <Face
                card={frontCard}
                gone={gone}
                onAnswering={onAnswering}
                onFailed={onFailed}
                onOpen={onOpen}
                onLeave={onLeave}
              />
            </div>
          </div>
        </div>
      ) : load.state === "loading" ? (
        <div
          className="flex w-full max-w-2xl flex-col gap-3 rounded-3xl bg-card p-5 shadow-2xl"
          aria-busy="true"
          aria-label="Loading what needs you"
        >
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : error ? null : (
        <Empty className="w-full max-w-2xl flex-none rounded-3xl bg-card shadow-2xl">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CircleCheckIcon />
            </EmptyMedia>
            <EmptyTitle>{parked ? "Nothing else waits" : "Nothing waits for you"}</EmptyTitle>
            <EmptyDescription>
              Permission requests and questions from your sessions, room proposals and agents to
              hire show here as they come, oldest first.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      <Controls
        at={at}
        total={keys.length}
        count={count}
        parked={parked}
        line={line}
        onStep={step}
        onUndo={undo}
      />
    </>
  );
}

/** The card's description for screen readers: its keys. */
function describe(sides: Sides): string {
  const steps = "Up and down arrows: next and previous card.";
  if (!sides) return steps;
  return `Right arrow: ${sides.right}. Left arrow: ${sides.left}. ${steps}`;
}

/**
 * The drag's cue in the card's top corners. The drag hook drives it through
 * CSS (`--deck-right`, `--deck-left`, `data-armed`), so the card never
 * re-renders mid-drag.
 */
function Cue({ sides }: { sides: Sides }) {
  if (!sides) return null;
  const base =
    "pointer-events-none absolute top-4 z-10 rounded-lg border-2 bg-card px-3 py-1 text-sm font-semibold tracking-wide uppercase";
  const left =
    sides.left === "Deny"
      ? "border-status-danger text-status-danger group-data-armed/deck:bg-status-danger-soft"
      : "border-status-neutral text-status-neutral group-data-armed/deck:bg-status-neutral-soft";
  return (
    <>
      <span
        aria-hidden
        data-deck-cue="right"
        style={{ opacity: "var(--deck-right, 0)" }}
        className={`${base} start-4 -rotate-6 border-status-success text-status-success group-data-armed/deck:bg-status-success-soft`}
      >
        {sides.right}
      </span>
      <span
        aria-hidden
        data-deck-cue="left"
        style={{ opacity: "var(--deck-left, 0)" }}
        className={`${base} end-4 rotate-6 ${left}`}
      >
        {sides.left}
      </span>
    </>
  );
}

/** A held answer's countdown, ticking on its own so nothing else re-renders. */
function Countdown() {
  const [left, setLeft] = useState(UNDO_MS / 1000);
  useEffect(() => {
    const timer = setInterval(() => setLeft((n) => Math.max(0, n - 1)), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className="text-muted-foreground tabular-nums">{left}s</span>;
}

function Held({
  parked,
  onUndo,
}: {
  parked: NonNullable<DeckState["parked"]>;
  onUndo: () => void;
}) {
  const request = requestOf(parked.key);
  const what = request?.kind === "permission" ? ask(request) : "the request";
  const verb = parked.decision === "allow" ? "Allowing" : "Denying";
  return (
    <div
      data-deck-held
      className="flex max-w-full min-w-0 items-center gap-3 rounded-full bg-card py-1 ps-4 pe-1 text-sm shadow-lg ring-1 ring-foreground/10"
    >
      <span className="min-w-0 truncate" title={`${verb}: ${what}`}>
        {verb}: {what}
      </span>
      <Countdown key={parked.key} />
      <Button
        size="sm"
        variant="secondary"
        className="rounded-full"
        aria-keyshortcuts={isMac ? "Meta+Z" : "Control+Z"}
        title={`Undo (${shortcutText("mod+z")})`}
        onClick={onUndo}
      >
        Undo
      </Button>
    </div>
  );
}

/** The controls floating under the stack: previous, the count, next, close; Undo and a line of news. */
function Controls({
  at,
  total,
  count,
  parked,
  line,
  onStep,
  onUndo,
}: {
  at: number;
  total: number;
  count: string;
  parked: DeckState["parked"];
  line: string;
  onStep: (by: 1 | -1) => void;
  onUndo: () => void;
}) {
  const round =
    "rounded-full bg-card shadow-md ring-1 ring-foreground/10 hover:bg-muted disabled:opacity-40";
  return (
    <div data-deck-controls className="flex w-full max-w-2xl flex-col items-center gap-3">
      <div className="flex items-center gap-2">
        {count ? (
          <>
            <Button
              variant="ghost"
              size="icon"
              className={round}
              aria-label="Previous card"
              aria-keyshortcuts="ArrowDown"
              title="Previous card (↓)"
              disabled={at <= 0}
              onClick={() => onStep(-1)}
            >
              <ChevronDownIcon />
            </Button>
            <span data-deck-count className="min-w-16 text-center text-sm font-medium tabular-nums">
              {count}
            </span>
            <Button
              variant="ghost"
              size="icon"
              className={round}
              aria-label="Next card"
              aria-keyshortcuts="ArrowUp"
              title="Next card (↑)"
              disabled={at < 0 || at >= total - 1}
              onClick={() => onStep(1)}
            >
              <ChevronUpIcon />
            </Button>
          </>
        ) : null}
        <Button
          variant="ghost"
          size="icon"
          className={`${round} ${count ? "ms-4" : ""}`}
          aria-label="Close"
          aria-keyshortcuts="Escape"
          title="Close (Esc)"
          onClick={closeNeedsYou}
        >
          <XIcon />
        </Button>
      </div>
      {parked ? <Held parked={parked} onUndo={onUndo} /> : null}
      {line ? (
        <p data-deck-hint className="text-center text-sm text-muted-foreground">
          {line}
        </p>
      ) : null}
    </div>
  );
}
