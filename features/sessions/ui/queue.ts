// The Needs you deck's data (D13): per session, the permission requests and
// questions still waiting for the user. Loaded with sessions.pending and kept
// live by sessions.item events, so no transcript is read for it. Which
// sessions the deck holds, and so the count, is notifications.ts's
// `attention`, the page title's own source; this only adds what each asks.
//
// All pure: `applyRequestEvent` is the store's test seam.

import {
  remove,
  upsert,
  type HubEvent,
  type ItemState,
  type NeedsYouItem,
} from "@dev-hub/core/client";
import type { ChatItem, SessionSummary } from "../chat.ts";
import type { Attention } from "./notifications.ts";

export type RequestItem = Extract<ChatItem, { kind: "permission" | "question" }>;

/** A session's unanswered requests, oldest first; `id` is the session's. */
export type Asking = { id: string; requests: readonly RequestItem[] };

const isRequest = (item: ChatItem | undefined): item is RequestItem =>
  item?.kind === "permission" || item?.kind === "question";

/** A status no request outlives: the turn is over or the session ended. */
const ended = (status: SessionSummary["status"]) =>
  status === "idle" || status === "stopped" || status === "error";

type Wire = {
  type: string;
  id?: unknown;
  sessionId?: unknown;
  item?: ChatItem;
  session?: SessionSummary;
};

/** Whether an event can change the requests; the rest (deltas, messages) never reach the store. */
export function touchesRequests(event: HubEvent): boolean {
  const e = event as Wire;
  if (e.type === "sessions.item") return isRequest(e.item);
  if (e.type === "sessions.upserted") return e.session !== undefined && ended(e.session.status);
  return e.type === "sessions.removed";
}

function withRequests(
  state: ItemState<Asking>,
  id: string,
  requests: readonly RequestItem[],
): ItemState<Asking> {
  return requests.length === 0 ? remove(state, id) : upsert(state, id, { id, requests });
}

export function applyRequestEvent(state: ItemState<Asking>, event: HubEvent): ItemState<Asking> {
  const e = event as Wire;
  if (e.type === "sessions.removed") return typeof e.id === "string" ? remove(state, e.id) : state;
  if (e.type === "sessions.upserted") {
    return e.session && ended(e.session.status) ? remove(state, e.session.id) : state;
  }
  if (e.type !== "sessions.item" || typeof e.sessionId !== "string" || !isRequest(e.item)) {
    return state;
  }
  const { item, sessionId } = e;
  const had = state.items.get(sessionId)?.requests ?? [];
  const others = had.filter((r) => r.id !== item.id);
  if (item.status !== "pending") {
    return others.length === had.length ? state : withRequests(state, sessionId, others);
  }
  const requests = [...others, item].sort((a, b) => a.at.localeCompare(b.at));
  return withRequests(state, sessionId, requests);
}

/** The state from what sessions.pending returned. */
export function fromRequests(
  requests: readonly { sessionId: string; item: ChatItem }[],
): ItemState<Asking> {
  return requests.reduce<ItemState<Asking>>(
    (state, { sessionId, item }) =>
      applyRequestEvent(state, { type: "sessions.item", sessionId, item } as HubEvent),
    { items: new Map(), ids: [] },
  );
}

/**
 * One card of the Needs you deck: a request to answer, a session that waits
 * on a request not known here yet (open it to answer), a finished or failed
 * session to review, or an item another feature adds (`item` is its kind,
 * e.g. a room proposal; core's needs-you.ts). `key` is stable while the card
 * stays in the deck; an item's starts with "@", which no session id does.
 */
export type DeckCard =
  | { key: string; kind: "request"; sessionId: string; requestId: string }
  | { key: string; kind: "waiting" | "review"; sessionId: string }
  | { key: string; kind: "item"; item: string; id: string };

/** The deck key of a feature's item. */
export const itemKey = (kind: string, id: string) => `@${kind}/${id}`;

/**
 * The deck, from the sessions the title counts: a card per request, across
 * sessions by when each was asked, oldest first (a waiting session whose
 * request isn't known goes by its last change) and with the features' items
 * by when each began waiting, then the finished and failed sessions to
 * review, oldest first.
 */
export function deckCards(
  attention: Attention,
  asking: ItemState<Asking>,
  sessions: ReadonlyMap<string, SessionSummary>,
  items: readonly NeedsYouItem[] = [],
): DeckCard[] {
  const changed = (id: string) => sessions.get(id)?.updatedAt ?? "";
  const asks: { card: DeckCard; since: string }[] = [];
  const review: { card: DeckCard; since: string }[] = [];
  for (const [sessionId, kind] of attention) {
    if (kind !== "waiting") {
      review.push({
        card: { key: `${sessionId}/review`, kind: "review", sessionId },
        since: changed(sessionId),
      });
      continue;
    }
    const requests = asking.items.get(sessionId)?.requests ?? [];
    if (requests.length === 0) {
      asks.push({
        card: { key: `${sessionId}/waiting`, kind: "waiting", sessionId },
        since: changed(sessionId),
      });
    }
    for (const r of requests) {
      asks.push({
        card: {
          key: `${sessionId}/${r.requestId}`,
          kind: "request",
          sessionId,
          requestId: r.requestId,
        },
        since: r.at,
      });
    }
  }
  for (const { kind, id, since } of items) {
    asks.push({ card: { key: itemKey(kind, id), kind: "item", item: kind, id }, since });
  }
  const byAge = (a: { card: DeckCard; since: string }, b: { card: DeckCard; since: string }) =>
    a.since.localeCompare(b.since) || a.card.key.localeCompare(b.card.key);
  return [...asks.sort(byAge), ...review.sort(byAge)].map((x) => x.card);
}

/**
 * The deck's front card once it changed from `before` to `after`: the same
 * card while it stays, else the first card after it that stayed, else the
 * nearest before it, else the first card; null once the deck is empty.
 */
export function frontAfter(
  before: readonly string[],
  after: readonly string[],
  front: string | null,
): string | null {
  if (front !== null && after.includes(front)) return front;
  const at = front === null ? -1 : before.indexOf(front);
  if (at >= 0) {
    const stays = new Set(after);
    const next = before.slice(at + 1).find((k) => stays.has(k));
    if (next !== undefined) return next;
    const previous = before
      .slice(0, at)
      .reverse()
      .find((k) => stays.has(k));
    if (previous !== undefined) return previous;
  }
  return after[0] ?? null;
}

const sessionOf = (key: string) => key.slice(0, key.indexOf("/"));

/**
 * The sessions whose "waiting" card the deck holds back. An answer reaches the
 * browser in two events: the answered request, then the session's status. In
 * between, a session whose request card just left would show a "waiting"
 * card for a moment. So such a session's waiting card stays hidden until the
 * session leaves the deck or asks again.
 */
export function heldBack(
  before: readonly string[],
  after: readonly string[],
  held: ReadonlySet<string>,
): Set<string> {
  const now = new Set(after);
  const next = new Set<string>();
  for (const id of held) if (now.has(`${id}/waiting`)) next.add(id);
  for (const key of before) {
    if (key.endsWith("/waiting") || key.endsWith("/review")) continue;
    const id = sessionOf(key);
    if (now.has(`${id}/waiting`)) next.add(id);
  }
  return next.size === held.size && [...next].every((id) => held.has(id))
    ? (held as Set<string>)
    : next;
}

/** The deck's keys without the waiting cards held back. */
export const shownKeys = (keys: readonly string[], held: ReadonlySet<string>) =>
  held.size === 0
    ? [...keys]
    : keys.filter((k) => !(k.endsWith("/waiting") && held.has(sessionOf(k))));
