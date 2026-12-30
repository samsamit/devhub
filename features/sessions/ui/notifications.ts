// Notifications when a session needs you (D17). Live transitions only: a
// session turning `waiting` (any session, subsessions too), or a top-level
// session finishing its turn (running → idle) or failing. Loads and reconnects
// set the baseline and never notify.
//
// Two cues:
// - The page title counts the sessions needing you, "(2) dev-hub": waiting
//   sessions, finished or failed ones not looked at since, and unread ones
//   (unread.ts, kept by the server).
// The runtime also tells the server which sessions this window shows while
// it has focus (sessions.viewing), which is what reads them.
// - A browser notification while the page is hidden or not focused, if the
//   user turned them on (permission is asked only then, never on load).
// The session focused in a visible pane never notifies. A subagent's request
// also turns its root session `waiting`: it notifies and counts once, for the
// subsession, named with the root's title.
//
// The pure part (`noticeFor`, `transition`, `seen`, `attentionOnLoad`,
// `needText`) is the test seam; the runtime below it touches the DOM.

import { callVerb, layoutStore, openedByAgent, openView, type PaneId } from "@dev-hub/core/client";
import { useSyncExternalStore } from "react";
import type { ChatItem, SessionSummary } from "../chat.ts";
import { splitQuestion } from "../question.ts";
import { showsUnread } from "./unread.ts";

export type NoticeKind = "waiting" | "finished" | "error";

/** What the user chose: browser notifications on or off, and whether finished turns count. */
export type NotifySettings = { browser: boolean; finished: boolean };
export const defaultSettings: NotifySettings = { browser: false, finished: false };

/** Sessions needing the user, by id, and why. */
export type Attention = ReadonlyMap<string, NoticeKind>;

/** The notice a session's change from `prev` to `next` calls for, if any. */
export function noticeFor(
  prev: SessionSummary | undefined,
  next: SessionSummary,
): NoticeKind | null {
  if (!prev) return null;
  if (next.status === "waiting" && prev.status !== "waiting") return "waiting";
  if (next.parentId !== null) return null;
  // A room member's failure is its lead's news, not the person's (contact, room-one-chat.md 3.2).
  if (next.status === "error" && prev.status !== "error") {
    return next.contact === "permissions" ? null : "error";
  }
  // Finished news only for a session the person follows and hasn't seen: the server's
  // `unread` (T-68); a lead's helper, a schedule's or a trigger's run never pings.
  if (next.status === "idle" && prev.status === "running" && next.unread === true) {
    return "finished";
  }
  return null;
}

const none: ReadonlySet<string> = new Set();

/**
 * The sessions waiting only because a session under them waits (a subagent's
 * request). `asking`: the sessions known to hold a request of their own
 * (queue.ts), which therefore count themselves.
 */
export function waitingAbove(
  sessions: Iterable<SessionSummary>,
  asking: ReadonlySet<string> = none,
): Set<string> {
  const byId = new Map<string, SessionSummary>();
  for (const s of sessions) byId.set(s.id, s);
  const above = new Set<string>();
  const walked = new Set<string>();
  for (const s of byId.values()) {
    if (s.status !== "waiting") continue;
    let parent = s.parentId ? byId.get(s.parentId) : undefined;
    while (parent && !walked.has(parent.id)) {
      walked.add(parent.id);
      if (!asking.has(parent.id)) above.add(parent.id);
      parent = parent.parentId ? byId.get(parent.parentId) : undefined;
    }
  }
  return above;
}

/** Each request counts once: waiting sessions count, except those waiting only through one below. */
export function countWaitingOnce(
  attention: Attention,
  sessions: Iterable<SessionSummary>,
  asking?: ReadonlySet<string>,
): Attention {
  const list = [...sessions];
  const above = waitingAbove(list, asking);
  let map: Map<string, NoticeKind> | undefined;
  for (const s of list) {
    const want = s.status === "waiting" && !above.has(s.id);
    const has = attention.get(s.id) === "waiting";
    if (want && !has) (map ??= new Map(attention)).set(s.id, "waiting");
    else if (!want && has) (map ??= new Map(attention)).delete(s.id);
  }
  return map ?? attention;
}

/**
 * A live change of one session: the attention it leaves and the notice to
 * show (null for none). `focused`: the session is in a pane of the focused,
 * visible page, so the user sees it already. `sessions`: every known session,
 * `next` included, so a request counts once along a subagent's chain.
 */
export function transition(
  attention: Attention,
  prev: SessionSummary | undefined,
  next: SessionSummary,
  context: {
    finished: boolean;
    focused: boolean;
    sessions?: ReadonlyMap<string, SessionSummary>;
    asking?: ReadonlySet<string>;
  },
): { attention: Attention; notice: NoticeKind | null } {
  const { id, status } = next;
  const map = new Map(attention);
  const had = map.get(id);
  if (
    status === "running" ||
    status === "starting" ||
    (had === "waiting" && status !== "waiting")
  ) {
    map.delete(id);
  }
  const own = noticeFor(prev, next);
  // Waiting only because a subagent asks: that subsession notified already.
  const kind =
    own === "waiting" &&
    context.sessions &&
    waitingAbove(context.sessions.values(), context.asking).has(id)
      ? null
      : own;
  const wanted = kind !== null && (kind !== "finished" || context.finished);
  // A waiting session counts even in view (it still needs an answer); the rest count unseen.
  if (wanted && (kind === "waiting" || !context.focused)) map.set(id, kind);
  const changed = map.size !== attention.size || map.get(id) !== had;
  const settled = changed ? map : attention;
  return {
    attention: context.sessions
      ? countWaitingOnce(settled, context.sessions.values(), context.asking)
      : settled,
    notice: wanted && !context.focused ? kind : null,
  };
}

/** The user looked at `ids`: their finished and failed notices are done. */
export function seen(attention: Attention, ids: Iterable<string>): Attention {
  let map: Map<string, NoticeKind> | undefined;
  for (const id of ids) {
    const kind = attention.get(id);
    if (kind && kind !== "waiting") (map ??= new Map(attention)).delete(id);
  }
  return map ?? attention;
}

/**
 * The attention after loading the session list: every waiting session, and
 * the earlier notices still true (a finished session still idle, a failed one
 * still failed). Nothing notifies.
 */
export function attentionOnLoad(
  attention: Attention,
  sessions: readonly SessionSummary[],
  asking?: ReadonlySet<string>,
): Attention {
  const map = new Map<string, NoticeKind>();
  const above = waitingAbove(sessions, asking);
  for (const s of sessions) {
    const had = attention.get(s.id);
    if (s.status === "waiting") {
      if (!above.has(s.id)) map.set(s.id, "waiting");
    } else if (had === "finished" && s.status === "idle") map.set(s.id, had);
    else if (had === "error" && s.status === "error") map.set(s.id, had);
  }
  return map;
}

/** A notice's title: a subsession's names its root session, which the user knows. */
export function noticeTitle(session: SessionSummary, root: SessionSummary | undefined): string {
  const title = session.title || "Session";
  return root && root.id !== session.id ? `${title} (in ${root.title || "Session"})` : title;
}

/** What a notice says the session needs, from its transcript when known. */
export function needText(kind: NoticeKind, items: readonly ChatItem[] = []): string {
  if (kind === "finished") return "Finished its turn.";
  if (kind === "error") return "Stopped with an error.";
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item?.kind === "permission" && item.status === "pending") {
      return `Asks to use ${item.toolName}.`;
    }
    if (item?.kind === "question" && item.status === "pending") {
      const first = item.questions[0];
      return `Asks: ${first ? splitQuestion(first.question).heading : "a question"}`;
    }
  }
  return "Needs you: a permission or a question.";
}

/**
 * The page title's count: each session needing the person once, and each
 * unread one (unread.ts) once, so "(3) dev-hub" says how many to look at.
 */
export function titleCount(
  attention: Attention,
  sessions: Iterable<Pick<SessionSummary, "id" | "parentId" | "status" | "unread">>,
): number {
  const ids = new Set(attention.keys());
  for (const s of sessions) if (showsUnread(s)) ids.add(s.id);
  return ids.size;
}

export const titleWithCount = (base: string, count: number) =>
  count > 0 ? `(${count}) ${base}` : base;

/** The page title without a count added by `titleWithCount`. */
export const baseTitle = (title: string) => title.replace(/^\(\d+\) /, "");

export function parseSettings(text: string | null): NotifySettings {
  try {
    const value = JSON.parse(text ?? "null") as Partial<NotifySettings> | null;
    return {
      browser: value?.browser === true,
      finished: value?.finished === true,
    };
  } catch {
    return defaultSettings;
  }
}

// --- The runtime -------------------------------------------------------------

const STORAGE_KEY = "dev-hub.sessions.notifications";

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function readSettings(): NotifySettings {
  try {
    return parseSettings(storage()?.getItem(STORAGE_KEY) ?? null);
  } catch {
    return defaultSettings;
  }
}

let settings: NotifySettings | undefined;
const settingsListeners = new Set<() => void>();
const getSettings = () => (settings ??= readSettings());

/** The browser's permission for notifications, or "unsupported". */
export type Permission = NotificationPermission | "unsupported";
const permission = (): Permission =>
  typeof Notification === "undefined" ? "unsupported" : Notification.permission;
let permissionNow: Permission | undefined;
const getPermission = () => (permissionNow ??= permission());

function changed() {
  permissionNow = permission();
  for (const l of settingsListeners) l();
}

/**
 * Saves the user's choice. Turning browser notifications on asks the
 * browser's permission when it hasn't been given or refused yet; call it from
 * the user's click.
 */
export function setNotifySettings(next: NotifySettings) {
  settings = next;
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Not saved; the choice holds for this page.
  }
  changed();
  if (next.browser && getPermission() === "default") {
    void Notification.requestPermission().then(changed, changed);
  }
}

const subscribeSettings = (listener: () => void) => {
  settingsListeners.add(listener);
  return () => void settingsListeners.delete(listener);
};

export function useNotifySettings(): { settings: NotifySettings; permission: Permission } {
  const s = useSyncExternalStore(subscribeSettings, getSettings, getSettings);
  const p = useSyncExternalStore(subscribeSettings, getPermission, getPermission);
  return { settings: s, permission: p };
}

/** The latest copy of each session the hub reported. */
const known = new Map<string, SessionSummary>();
let attention: Attention = new Map();
/** The sessions holding a request of their own, as far as the page knows (data.ts). */
let asking: ReadonlySet<string> = none;
let loaded = false;
const attentionListeners = new Set<() => void>();

/**
 * The sessions needing the user, and why: the one source of the page title's
 * count, the sidebar's and the Needs you deck's.
 */
export const attentionNow = () => attention;
export const subscribeAttention = (listener: () => void) => {
  attentionListeners.add(listener);
  return () => void attentionListeners.delete(listener);
};
const attentionCount = () => attention.size;

/** How many sessions need the user: the number the page title shows. */
export const useAttentionCount = () =>
  useSyncExternalStore(subscribeAttention, attentionCount, attentionCount);

const pageActive = () =>
  typeof document !== "undefined" && document.visibilityState === "visible" && document.hasFocus();

function shownIds(where: (pane: PaneId) => boolean = () => true): Set<string> {
  const { views } = layoutStore.getState();
  const ids = new Set<string>();
  for (const pane of ["center", "right"] as const) {
    const view = views[pane];
    if (view?.kind === "session" && view.params.id && where(pane)) ids.add(view.params.id);
  }
  return ids;
}

function renderTitle() {
  if (typeof document === "undefined") return;
  const next = titleWithCount(baseTitle(document.title), titleCount(attention, known.values()));
  if (document.title !== next) document.title = next;
}

function setAttention(next: Attention) {
  if (next === attention) return;
  attention = next;
  renderTitle();
  for (const l of attentionListeners) l();
}

/** The sessions holding requests changed (loaded, asked or answered): each counts itself. */
export function requestsChanged(ids: ReadonlySet<string>) {
  asking = ids;
  if (loaded) setAttention(countWaitingOnce(attention, known.values(), asking));
}

/** The session list was (re)loaded: a new baseline, no notices. */
export function sessionsLoaded(sessions: readonly SessionSummary[]) {
  const latest = sessions.map((s) => {
    const mine = known.get(s.id);
    // A copy from a live event newer than the load stays.
    return mine && mine.updatedAt > s.updatedAt ? mine : s;
  });
  known.clear();
  for (const s of latest) known.set(s.id, s);
  loaded = true;
  setAttention(attentionOnLoad(attention, latest, asking));
  renderTitle();
}

/** The hub reported a session (sessions.upserted). */
export function sessionChanged(session: SessionSummary) {
  const prev = known.get(session.id);
  if (prev && prev.updatedAt > session.updatedAt) return;
  known.set(session.id, session);
  if (!loaded) return;
  const active = pageActive();
  // Read elsewhere (another window, a menu): its finished notice is done too.
  if (prev?.unread && !session.unread) setAttention(seen(attention, [session.id]));
  // Unread while this window shows it: say again that it is in view, which reads it.
  if (session.unread && active && shownRoots().has(session.id)) reportViewing(true);
  renderTitle();
  const result = transition(attention, prev, session, {
    finished: getSettings().finished,
    focused: active && shownIds().has(session.id),
    sessions: known,
    asking,
  });
  setAttention(result.attention);
  if (result.notice && getSettings().browser && !active) notify(session, result.notice);
}

export function sessionForgotten(id: string) {
  known.delete(id);
  if (!attention.has(id)) return;
  const next = new Map(attention);
  next.delete(id);
  setAttention(next);
}

/** The top-level sessions of those in view. */
function shownRoots(): Set<string> {
  const roots = new Set<string>();
  for (const id of shownIds()) {
    const s = known.get(id);
    roots.add(s ? rootOf(s).id : id);
  }
  return roots;
}

/** This window's own id for sessions.viewing: each window reports for itself. */
const WINDOW =
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `w-${Math.random().toString(36).slice(2)}`;
/** Renewed well within the server's lease (unread.ts VIEW_LEASE_MS, 90s). */
const VIEW_RENEW_MS = 30_000;
let reported = "";

/**
 * Tells dev-hub which sessions this window shows while it has focus (none
 * otherwise): those are read, and turns ending in view stay read. An
 * unpaired page is refused (it isn't the person's); nothing else changes.
 */
function reportViewing(force = false) {
  const ids = pageActive() ? [...shownIds()].toSorted() : [];
  // Those only a view an agent opened shows: looked at, not opened by the person (T-68).
  const mine = pageActive() ? shownIds((pane) => !openedByAgent(pane)) : new Set<string>();
  const byAgent = ids.filter((id) => !mine.has(id));
  // Empty when it shows none: the renewal timer looks for that.
  const key = ids.length === 0 ? "" : `${ids.join(",")}|${byAgent.join(",")}`;
  if (!force && key === reported) return;
  reported = key;
  void callVerb("sessions.viewing", {
    window: WINDOW,
    ids,
    ...(byAgent.length > 0 ? { byAgent } : {}),
  }).catch(() => undefined);
}

function rootOf(session: SessionSummary): SessionSummary {
  let root = session;
  const visited = new Set([root.id]);
  for (let up = known.get(root.parentId ?? ""); up && !visited.has(up.id);) {
    root = up;
    visited.add(up.id);
    up = known.get(up.parentId ?? "");
  }
  return root;
}

function notify(session: SessionSummary, kind: NoticeKind) {
  if (getPermission() !== "granted") return;
  const items =
    kind === "waiting"
      ? callVerb<{ items: ChatItem[] }>("sessions.transcript", { id: session.id }).then(
          (r) => r.items,
          () => [],
        )
      : Promise.resolve([]);
  void items.then((list) => {
    try {
      const n = new Notification(noticeTitle(session, rootOf(session)), {
        body: needText(kind, list),
        tag: `dev-hub-session-${session.id}`,
      });
      n.onclick = () => {
        window.focus();
        openView({ kind: "session", params: { id: session.id } });
        n.close();
      };
    } catch {
      // Some browsers allow notifications only from a service worker; the title still counts.
    }
  });
}

let started = false;

/** Keeps the title count current as the user looks at sessions. Once per page. */
export function startNotifications() {
  if (started || typeof window === "undefined") return;
  started = true;
  const look = () => {
    if (pageActive()) setAttention(seen(attention, shownIds()));
    reportViewing();
  };
  layoutStore.subscribe(look);
  window.addEventListener("focus", look);
  window.addEventListener("blur", look);
  document.addEventListener("visibilitychange", look);
  window.addEventListener("pagehide", () => {
    reported = "";
    void callVerb("sessions.viewing", { window: WINDOW, ids: [] }).catch(() => undefined);
  });
  setInterval(() => {
    if (reported !== "") reportViewing(true);
  }, VIEW_RENEW_MS);
  look();
  // A permission changed in the browser's own settings shows when the page comes back.
  window.addEventListener("focus", changed);
}
