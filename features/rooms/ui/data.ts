// Rooms in the browser (D13): per-item stores loaded through verbs and kept
// live by hub events. Rooms (rooms.list), one log per open room view
// (rooms.messages), member sessions' status (sessions.list), the pauseAfter
// setting and the plan's usage limit (sessions.account). A shared loader
// starts on the first component that needs it and stops with the last.

import {
  callVerb,
  clearChatDraft,
  createItemStore,
  errorText,
  fromItems,
  listenToHub,
  observable,
  type HubEvent,
  type ItemStore,
} from "@dev-hub/core/client";
import type { NewFile, NewImage } from "@dev-hub/core/pure";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { Message, Role, Room, RosterCandidate } from "../contract.ts";
import { applyActivity, type Activity } from "./members.ts";
import {
  applyMessageEvent,
  applyParentEvent,
  applyRoomsEvent,
  applySessionEvent,
  type MemberSession,
  type SessionParent,
} from "./apply.ts";

export type Load = { state: "loading" } | { state: "ready" } | { state: "error"; message: string };

export const roomsStore = createItemStore<Room>({ apply: applyRoomsEvent });
export const memberSessions = createItemStore<MemberSession>({ apply: applySessionEvent });

/** Session ids of every room's members, for the activity store's filter. */
function isMemberSession(sessionId: string): boolean {
  const { items } = roomsStore.getState();
  for (const room of items.values()) {
    if (room.members.some((m) => m.sessionId === sessionId)) return true;
  }
  return false;
}
/** Subsessions' parents. */
export const sessionParents = createItemStore<SessionParent>({ apply: applyParentEvent });
/**
 * What each member's session did last (its latest tool call or Claude Code summary),
 * from the live chat items while a rooms view is on screen (room-view.md 4).
 */
export const memberActivity = createItemStore<Activity>({
  apply: applyActivity(isMemberSession),
});

export type Limit = { resetsAt: string } | null;
const limit = observable<Limit>(null);
const pauseAfter = observable<number | null>(null);
const roomsLoad = observable<Load>({ state: "loading" });
const projectNames = observable<ReadonlyMap<string, string>>(new Map());

type Window = { status: string; resetsAt: string | null } | null;
function limitFrom(limits: Record<string, Window>): Limit {
  const ahead = Object.values(limits)
    .filter((w) => w?.status === "rejected" && w.resetsAt && Date.parse(w.resetsAt) > Date.now())
    .map((w) => w!.resetsAt!)
    .toSorted();
  return ahead.length > 0 ? { resetsAt: ahead.at(-1)! } : null;
}

async function reload() {
  try {
    const [{ rooms }, { pauseAfter: n }] = await Promise.all([
      callVerb<{ rooms: Room[] }>("rooms.list"),
      callVerb<{ pauseAfter: number }>("rooms.settings"),
    ]);
    roomsStore.reset(fromItems(rooms, (r) => r.id));
    pauseAfter.set(n);
    roomsLoad.set({ state: "ready" });
  } catch (error) {
    roomsLoad.set({ state: "error", message: errorText(error) });
  }
  // Secondary: member chips, project names and the usage limit; a failure leaves them out.
  void callVerb<{
    sessions: (MemberSession & { parentId: string | null; estimatedCostUsd?: number | null })[];
  }>("sessions.list")
    .then(({ sessions }) => {
      sessionParents.reset(
        fromItems(
          sessions.flatMap(({ id, parentId }) => (parentId === null ? [] : [{ id, parentId }])),
          (s) => s.id,
        ),
      );
      memberSessions.reset(
        fromItems(
          sessions
            .filter((s) => s.parentId === null)
            .map(({ id, status, permissionMode, unread, estimatedCostUsd }) => ({
              id,
              status,
              permissionMode,
              ...(unread ? { unread } : {}),
              ...(typeof estimatedCostUsd === "number" ? { cost: estimatedCostUsd } : {}),
            })),
          (s) => s.id,
        ),
      );
    })
    .catch(() => undefined);
  void callVerb<{ projects: { id: string; name: string }[] }>("projects.list", {
    includeHidden: true,
  })
    .then(({ projects }) => projectNames.set(new Map(projects.map((p) => [p.id, p.name]))))
    .catch(() => undefined);
  // The default's, as the events below: auto-switch's pick is the waits' concern.
  void callVerb<{ limits: Record<string, Window> }>("sessions.account", { default: true })
    .then(({ limits }) => limit.set(limitFrom(limits)))
    .catch(() => undefined);
}

function onEvent(event: HubEvent) {
  const gone = event as { type: string; roomId?: unknown };
  if (gone.type === "rooms.removed" && typeof gone.roomId === "string") {
    clearChatDraft({ kind: "room", id: gone.roomId });
  }
  roomsStore.dispatch(event);
  memberSessions.dispatch(event);
  sessionParents.dispatch(event);
  memberActivity.dispatch(event);
  for (const log of logs.values()) log.store.dispatch(event);
  const e = event as { type: string; settings?: { pauseAfter: number }; state?: unknown };
  if (e.type === "rooms.settings" && e.settings) pauseAfter.set(e.settings.pauseAfter);
  // The default provider's: a room's new members start on it (others' don't move this line).
  if (
    e.type === "sessions.account" &&
    e.state &&
    (e.state as { default?: boolean }).default !== false
  ) {
    limit.set(limitFrom((e.state as { limits: Record<string, Window> }).limits));
  }
  if (e.type.startsWith("projects.")) {
    const p = (e as { project?: { id: string; name: string } }).project;
    if (p && projectNames.get().get(p.id) !== p.name) {
      projectNames.set(new Map(projectNames.get()).set(p.id, p.name));
    }
  }
}

let users = 0;
let stopListening: (() => void) | undefined;

/** One more user of the shared loader: the first loads and listens. Returns its release. */
export function startLoading(): () => void {
  if (users++ === 0) {
    void reload();
    stopListening = listenToHub({
      onEvent,
      onReconnect: () => {
        void reload();
        for (const [roomId, log] of logs) void loadLog(roomId, log);
      },
    });
  }
  return () => {
    if (--users === 0) stopListening?.();
  };
}

/** Starts the shared loader while any rooms component is on screen. */
export function useLoader() {
  useEffect(startLoading, []);
}

/** The rooms' load state, without loading by itself (the sidebar's tree starts the loader). */
export const roomsLoadState = { get: roomsLoad.get, subscribe: roomsLoad.subscribe };

export function useRoomsLoad(): Load {
  useLoader();
  return useSyncExternalStore(roomsLoad.subscribe, roomsLoad.get);
}

export function retryRooms() {
  roomsLoad.set({ state: "loading" });
  void reload();
}

export function usePauseAfter(): number | null {
  useLoader();
  return useSyncExternalStore(pauseAfter.subscribe, pauseAfter.get);
}

export function useLimit(): Limit {
  useLoader();
  return useSyncExternalStore(limit.subscribe, limit.get);
}

export function useProjectName(projectId: string): string {
  useLoader();
  return (
    useSyncExternalStore(projectNames.subscribe, () => projectNames.get().get(projectId)) ?? ""
  );
}

// ---- One log per room on screen ---------------------------------------------

type Log = {
  store: ItemStore<Message>;
  load: ReturnType<typeof observable<Load>>;
  users: number;
  projectId?: string;
};
const logs = new Map<string, Log>();

async function loadLog(roomId: string, log: Log) {
  const { projectId } = log;
  if (!projectId) return;
  try {
    const all: Message[] = [];
    // The whole log, a page at a time.
    while (true) {
      const { messages } = await callVerb<{ messages: Message[] }>("rooms.messages", {
        projectId,
        roomId,
        after: all.at(-1)?.seq ?? 0,
        limit: 500,
        full: true,
      });
      all.push(...messages);
      if (messages.length < 500) break;
    }
    log.store.reset(fromItems(all, (m) => m.id));
    log.load.set({ state: "ready" });
  } catch (error) {
    log.load.set({ state: "error", message: errorText(error) });
  }
}

/** The log store of a room, loaded while a view shows it. */
export function useLog(
  roomId: string,
  projectId: string | undefined,
): { store: ItemStore<Message>; load: Load } {
  useLoader();
  // Made once per view (keyed by room); it joins `logs`, and gets events, only once mounted.
  const [current] = useState<Log>(
    () =>
      logs.get(roomId) ?? {
        store: createItemStore<Message>({ apply: applyMessageEvent(roomId) }),
        load: observable<Load>({ state: "loading" }),
        users: 0,
      },
  );
  useEffect(() => {
    logs.set(roomId, current);
    current.users++;
    current.projectId = projectId;
    if (projectId) void loadLog(roomId, current);
    return () => {
      if (--current.users === 0) logs.delete(roomId);
    };
  }, [roomId, projectId, current]);
  const load = useSyncExternalStore(current.load.subscribe, current.load.get);
  return { store: current.store, load };
}

export function retryLog(roomId: string) {
  const log = logs.get(roomId);
  if (!log) return;
  log.load.set({ state: "loading" });
  void loadLog(roomId, log);
}

// ---- Roles --------------------------------------------------------------------

/** The library's roles for a project (rooms.roster); undefined while loading. */
export function useRoster(projectId: string | undefined): {
  roles: Role[] | undefined;
  candidates: RosterCandidate[];
  error: string | undefined;
  retry: () => void;
} {
  const state = useSyncExternalStore(rosterState.subscribe, rosterState.get);
  const [tick, setTick] = useState(0);
  // A candidate hired, declined or revised changes what a proposal's members show (hiring).
  useEffect(
    () =>
      listenToHub({
        onEvent: (event) => {
          if (event.type === "hiring.upserted") setTick((t) => t + 1);
        },
      }),
    [],
  );
  useEffect(() => {
    if (!projectId) return;
    let live = true;
    callVerb<{ roles: Role[]; candidates: RosterCandidate[] }>("rooms.roster", { projectId }).then(
      ({ roles, candidates }) =>
        live && rosterState.set({ projectId, roles, candidates, error: undefined }),
      (error: unknown) =>
        live &&
        rosterState.set({ projectId, roles: undefined, candidates: [], error: errorText(error) }),
    );
    return () => {
      live = false;
    };
  }, [projectId, tick]);
  const retry = () => {
    rosterState.set({ projectId, roles: undefined, candidates: [], error: undefined });
    setTick((t) => t + 1);
  };
  return state.projectId === projectId
    ? { roles: state.roles, candidates: state.candidates, error: state.error, retry }
    : { roles: undefined, candidates: [], error: undefined, retry };
}

const rosterState = observable<{
  projectId: string | undefined;
  roles: Role[] | undefined;
  candidates: RosterCandidate[];
  error: string | undefined;
}>({ projectId: undefined, roles: undefined, candidates: [], error: undefined });

// ---- Actions --------------------------------------------------------------------

const ids = (room: Room) => ({ projectId: room.projectId, roomId: room.id });

export const approveRoom = (room: Room) => callVerb("rooms.approve", ids(room));
export const declineRoom = (room: Room) => callVerb("rooms.decline", ids(room));
export const resumeRoom = (room: Room) => callVerb("rooms.resume", ids(room));
export const stopRoom = (room: Room) => callVerb("rooms.stop", ids(room));
export const closeRoom = (room: Room) => callVerb("rooms.close", ids(room));
export const addMember = (room: Room, member: { name: string; role: string; part?: string }) =>
  callVerb("rooms.addMember", { ...ids(room), ...member });
export const removeMember = (room: Room, name: string, reason?: string) =>
  callVerb("rooms.removeMember", { ...ids(room), name, ...(reason ? { reason } : {}) });
/** The person's post; images and files go only when there are some. */
export const postToRoom = (
  room: Room,
  to: string,
  text: string,
  carried: { images: NewImage[]; files: NewFile[] } = { images: [], files: [] },
) =>
  callVerb("rooms.post", {
    ...ids(room),
    to,
    text,
    ...(carried.images.length > 0 ? { attachments: carried.images } : {}),
    ...(carried.files.length > 0 ? { files: carried.files } : {}),
  });
export const setPauseAfter = (n: number) => callVerb("rooms.setPauseAfter", { pauseAfter: n });
