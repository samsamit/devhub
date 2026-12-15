// The lead's helpers (T-65): the sessions a lead chat's own agent started in a
// project for it (a lookup, research, a draft), not on a ticket. They show
// nested under the lead's entry in the sidebar's top area, not in their
// project's list, until the lead archives them after reading their report.
//
// The tree does the placing: an `outside` node (drawn by LeadRow, not among
// the projects) claims each helper. Tickets and rooms claim before the lead
// (lower source order), so a helper linked to a ticket, or a room's member,
// goes there; one in the person's own group keeps its place. The user's own
// sessions, and those a schedule or trigger the lead made started on its
// behalf (startedDirectly false), are no helpers and stay in their project.

import {
  callVerb,
  createItemStore,
  fromItems,
  listenToHub,
  observable,
  remove,
  treeKey,
  upsert,
  type HubEvent,
  type ItemState,
  type TreeSnapshot,
  type TreeSource,
} from "@dev-hub/core/client";

/** The node the lead's helpers go under; LeadRow draws its children. */
export const HELPERS_REF = { kind: "lead.helpers", id: "lead" };
export const HELPERS = treeKey(HELPERS_REF);

/** What the lead's entry needs of a session (sessions.list, sessions.upserted). */
export type HelperSession = {
  id: string;
  projectId: string;
  parentId: string | null;
  status: string;
  createdAt: string;
  startedBy?: string | null;
  startedDirectly?: boolean;
  archivedAt?: string | null;
  unread?: boolean;
};

const pick = (s: HelperSession): HelperSession => ({
  id: s.id,
  projectId: s.projectId,
  parentId: s.parentId,
  status: s.status,
  createdAt: s.createdAt,
  ...(s.startedBy ? { startedBy: s.startedBy } : {}),
  ...(s.startedDirectly ? { startedDirectly: true } : {}),
  ...(s.archivedAt ? { archivedAt: s.archivedAt } : {}),
  ...(s.unread ? { unread: true } : {}),
});

const same = (a: HelperSession, b: HelperSession) =>
  (Object.keys({ ...a, ...b }) as (keyof HelperSession)[]).every((k) => a[k] === b[k]);

/** Top-level sessions as the helpers need them; a title or context change keeps the state (D13). */
export function applyHelperEvent(
  state: ItemState<HelperSession>,
  event: HubEvent,
): ItemState<HelperSession> {
  const e = event as { type: string; id?: string; session?: HelperSession };
  if (e.type === "sessions.removed" && typeof e.id === "string") return remove(state, e.id);
  if (e.type !== "sessions.upserted" || !e.session || e.session.parentId !== null) return state;
  const next = pick(e.session);
  const old = state.items.get(next.id);
  return old && same(old, next) ? state : upsert(state, next.id, next);
}

/**
 * The lead's helpers, newest first: top-level, not archived, outside the
 * lead's folder, and started by a lead chat's own agent (a lead chat is a
 * top-level session in the lead's folder; a room lead's isn't). None while
 * the lead's folder is unknown.
 */
export function helperIds(
  sessions: ItemState<HelperSession>,
  leadProjectId: string | null,
): string[] {
  if (!leadProjectId) return [];
  const isChat = (id: string) => {
    const s = sessions.items.get(id);
    return s !== undefined && s.parentId === null && s.projectId === leadProjectId;
  };
  return [...sessions.items.values()]
    .filter(
      (s) =>
        s.parentId === null &&
        !s.archivedAt &&
        s.projectId !== leadProjectId &&
        s.startedDirectly === true &&
        !!s.startedBy &&
        isChat(s.startedBy),
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((s) => s.id);
}

/** The outside node and its claims on the helpers. */
export function helperNodes(ids: readonly string[]): TreeSnapshot {
  return {
    nodes: [{ ...HELPERS_REF, parent: null, outside: true }],
    claims: ids.map((id) => ({ child: { kind: "session", id }, parent: HELPERS_REF })),
  };
}

/**
 * The lead entry's most urgent state, as a room's row says its members'
 * (T-57): needs you (the chat or a helper), then an error, then the chat at
 * work, then unread (the chat or a helper finished unseen), then a helper at
 * work. `own`: the chat itself is in that state; `helpers`: how many helpers
 * are; `sessionId`: the first of them, null for none.
 */
export type LeadSignal =
  | { kind: "waiting" | "error"; own: boolean; sessionId: string | null; helpers: number }
  | { kind: "running" | "unread"; own: boolean; helpers: number };

const working = (status: string | null | undefined) =>
  status === "running" || status === "starting";

export function leadSignal(
  chat: { status: string | null; unread?: boolean } | null | undefined,
  helpers: readonly HelperSession[],
): LeadSignal | null {
  for (const kind of ["waiting", "error"] as const) {
    const hit = helpers.filter((s) => s.status === kind);
    const own = chat?.status === kind;
    if (own || hit.length > 0) {
      return { kind, own, sessionId: hit[0]?.id ?? null, helpers: hit.length };
    }
  }
  if (working(chat?.status)) return { kind: "running", own: true, helpers: 0 };
  const unread = helpers.filter((s) => s.unread).length;
  if (chat?.unread || unread > 0)
    return { kind: "unread", own: chat?.unread === true, helpers: unread };
  const busy = helpers.filter((s) => working(s.status)).length;
  return busy > 0 ? { kind: "running", own: false, helpers: busy } : null;
}

// ---- The browser's copy, loaded while the sidebar's tree is shown ------------

export const helperSessions = createItemStore<HelperSession>({ apply: applyHelperEvent });
const leadProject = observable<string | null>(null);

let loads = 0;
/** Events heard while a load is in flight: applied again over its answer, which is older. */
let heard: HubEvent[] | null = null;

/**
 * Loads the lead's folder and every top-level session, archived ones too (a
 * helper's lead chat may be archived). Only the latest load counts.
 */
async function reload() {
  const load = ++loads;
  heard = [];
  try {
    const [{ lead }, { sessions }] = await Promise.all([
      callVerb<{ lead: { projectId: string } | null }>("lead.visible"),
      callVerb<{ sessions: HelperSession[] }>("sessions.list", {}),
    ]);
    if (load !== loads) return;
    leadProject.set(lead?.projectId ?? null);
    helperSessions.reset(
      fromItems(sessions.filter((s) => s.parentId === null).map(pick), (s) => s.id),
    );
    for (const event of heard) helperSessions.dispatch(event);
  } catch {
    // The helpers stay where they were shown; the next reconnect or lead change loads again.
  } finally {
    if (load === loads) heard = null;
  }
}

function onEvent(event: HubEvent) {
  const s = (event as { session?: HelperSession }).session;
  // Before the lead's folder is known, a new session some session's agent started may be
  // its helper (the lead's first chat started it); status changes of known ones aren't news.
  const isNew =
    event.type === "sessions.upserted" &&
    s?.startedDirectly === true &&
    !helperSessions.getState().items.has(s.id);
  helperSessions.dispatch(event);
  if (event.type.startsWith("sessions.")) heard?.push(event);
  if (event.type === "lead.visibleChanged" || (!leadProject.get() && isNew && heard === null)) {
    void reload();
  }
}

let users = 0;
let stopListening: (() => void) | undefined;

/** One more user of the loader (the tree while shown): the first loads and listens. */
function startLoading(): () => void {
  if (users++ === 0) {
    void reload();
    stopListening = listenToHub({ onEvent, onReconnect: () => void reload() });
  }
  return () => {
    if (--users === 0) stopListening?.();
  };
}

let last: { key: string; snapshot: TreeSnapshot } | undefined;

export const helpersSource: TreeSource = {
  id: "lead.helpers",
  // After tickets' (10) and rooms' (20): their claims win, so a linked helper goes there.
  order: 50,
  subscribe: (listener) => {
    const offs = [helperSessions.subscribe(listener), leadProject.subscribe(listener)];
    return () => offs.forEach((off) => off());
  },
  getSnapshot: () => {
    const ids = helperIds(helperSessions.getState(), leadProject.get());
    // Rebuilt only when the helpers change, not on a status change (D13).
    const key = ids.join("|");
    if (last?.key !== key) last = { key, snapshot: helperNodes(ids) };
    return last.snapshot;
  },
  start: startLoading,
};
