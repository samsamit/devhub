// The lead's state in the browser: what lead.visible says plus the project
// list, loaded through verbs and loaded again when the hub says it changed
// (lead.visibleChanged, projects added, changed or removed) or the socket reconnects.

import { callVerb, errorText, listenToHub, openView } from "@dev-hub/core/client";
import { useEffect, useState } from "react";

/** The lead's page in Settings; its sections ("projects", "wakes", "notes") are its items. */
export const LEAD_SETTINGS = "lead";

export type Project = { id: string; name: string; path: string };
export type LeadState = {
  projectIds: string[];
  lead: {
    projectId: string;
    sessionId: string | null;
    status: string | null;
    unread?: boolean;
  } | null;
  /** The projects lists show (the lead's own folder is hidden): what it may be shown. */
  candidates: Project[];
};
export type Load =
  | { state: "loading" }
  | { state: "ready"; data: LeadState }
  | { state: "error"; message: string };

const RELOAD_ON = new Set([
  "lead.visibleChanged",
  "projects.added",
  "projects.updated",
  "projects.removed",
]);

async function fetchLead(): Promise<LeadState> {
  const [visible, { projects }] = await Promise.all([
    callVerb<Omit<LeadState, "candidates">>("lead.visible"),
    callVerb<{ projects: Project[] }>("projects.list"),
  ]);
  return { ...visible, candidates: projects };
}

export function useLead(): { load: Load; reload: () => void } {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    const reload = () =>
      fetchLead().then(
        (data) => live && setLoad({ state: "ready", data }),
        (error: unknown) => live && setLoad({ state: "error", message: errorText(error) }),
      );
    void reload();
    const stop = listenToHub({
      onEvent: (event) => RELOAD_ON.has(event.type) && void reload(),
      onReconnect: () => void reload(),
    });
    return () => {
      live = false;
      stop();
    };
  }, [tick]);
  return {
    load,
    reload: () => {
      setLoad({ state: "loading" });
      setTick((t) => t + 1);
    },
  };
}

/**
 * The lead's session, its status and whether it replied while the person
 * looked elsewhere (T-56), for the sidebar entry; null before lead.start first ran.
 */
export type LeadSession = {
  projectId: string;
  sessionId: string | null;
  status: string | null;
  unread?: boolean;
};

type SessionEvent = {
  type: string;
  id?: unknown;
  session?: {
    id: string;
    projectId: string;
    parentId: string | null;
    status: string;
    unread?: boolean;
  };
};

/**
 * How a hub event changes the lead's session: its status, or "reload" when
 * the lead may have a new session or lost its own (ask lead.visible again).
 */
export function applyLeadEvent(
  lead: LeadSession | null,
  event: { type: string },
): LeadSession | null | "reload" {
  const e = event as SessionEvent;
  if (e.type === "lead.visibleChanged") return lead;
  if (e.type === "sessions.upserted" && e.session) {
    const s = e.session;
    if (lead && s.id === lead.sessionId) {
      const unread = s.unread === true;
      return s.status === lead.status && unread === (lead.unread ?? false)
        ? lead
        : { ...lead, status: s.status, unread };
    }
    // A new session in the lead's folder is the lead's; before the lead first ran its folder
    // is unknown, so any new session may be it (the lead's starts idle, with no turn yet).
    const mayBeLead = lead
      ? s.projectId === lead.projectId
      : s.status === "starting" || s.status === "idle";
    if (s.parentId === null && mayBeLead) return "reload";
    return lead;
  }
  if (e.type === "sessions.removed" && lead && e.id === lead.sessionId) return "reload";
  return lead;
}

/**
 * Follows the lead's session and status: lead.visible, then hub events. Only
 * the latest load counts, and a status an event brought while it was in
 * flight wins over its (older) answer. Undefined while loading or after a
 * failed load; the next event that may concern the lead loads again.
 */
export function useLeadSession(): LeadSession | null | undefined {
  const [lead, setLead] = useState<LeadSession | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    let current: LeadSession | null | undefined;
    let loads = 0;
    let tick = 0;
    /** Statuses (and unread) events brought, by session id, with the tick they came at. */
    const heard = new Map<string, { status: string; unread: boolean; at: number }>();
    const set = (next: LeadSession | null | undefined) => {
      current = next;
      if (live) setLead(next);
    };
    const reload = () => {
      const load = ++loads;
      const since = tick;
      callVerb<Pick<LeadState, "lead">>("lead.visible").then(
        ({ lead: answer }) => {
          if (load !== loads) return;
          const newer = answer?.sessionId ? heard.get(answer.sessionId) : undefined;
          for (const [id, h] of heard) if (h.at <= since) heard.delete(id);
          set(
            newer && newer.at > since && answer
              ? { ...answer, status: newer.status, unread: newer.unread }
              : answer,
          );
        },
        () => load === loads && set(undefined),
      );
    };
    reload();
    const stop = listenToHub({
      onEvent: (event) => {
        const e = event as SessionEvent;
        if (e.type === "sessions.upserted" && e.session) {
          heard.set(e.session.id, {
            status: e.session.status,
            unread: e.session.unread === true,
            at: ++tick,
          });
        }
        if (current === undefined) {
          // Loading (the answer takes what was heard) or failed: load again on a hint of the lead.
          if (applyLeadEvent(null, event) === "reload") reload();
          return;
        }
        const next = applyLeadEvent(current, event);
        if (next === "reload") reload();
        else if (next !== current) set(next);
      },
      onReconnect: reload,
    });
    return () => {
      live = false;
      stop();
    };
  }, []);
  return lead;
}

/**
 * Starts or resumes the lead (lead.start, which also refreshes its brief) and
 * shows its chat (the sessions view) in `pane`. Only on the user's click.
 */
export async function openLead(pane: "center" | "right" = "center"): Promise<void> {
  const { sessionId } = await callVerb<{ sessionId: string }>("lead.start");
  openView({ kind: "session", params: { id: sessionId } }, pane);
}

/** Who last changed a notes text: the user, or one of the lead's chats. */
export type NotesAuthor = "user" | "lead";

/** A notes text as lead.notes and lead.projectNotes give it and their events carry it. */
export type Notes = { text: string; at: string | null; by: NotesAuthor | null };

/** Mirrors the server's cap (lead.setNotes and lead.setProjectNotes refuse more). */
export const NOTES_MAX_LINES = 200;
export const NOTES_MAX_BYTES = 25 * 1024;

/** How full a draft is, against the cap. */
export function notesSize(text: string) {
  const lines = text === "" ? 0 : text.split("\n").length;
  const bytes = new TextEncoder().encode(text).length;
  return { lines, bytes, over: lines > NOTES_MAX_LINES || bytes > NOTES_MAX_BYTES };
}

const author = (by: unknown): NotesAuthor | null => (by === "user" || by === "lead" ? by : null);

/**
 * A hub event's effect on a notes text: lead.notesChanged replaces the general
 * notes, lead.projectNotesChanged one project's (`projectId`); anything else keeps them.
 */
export function applyNotesEvent(notes: Notes, event: { type: string }, projectId?: string): Notes {
  const e = event as {
    type: string;
    text?: unknown;
    at?: unknown;
    by?: unknown;
    projectId?: unknown;
  };
  const ours =
    projectId === undefined
      ? e.type === "lead.notesChanged"
      : e.type === "lead.projectNotesChanged" && e.projectId === projectId;
  if (!ours || typeof e.text !== "string") return notes;
  const at = typeof e.at === "string" ? e.at : null;
  const by = author(e.by);
  return e.text === notes.text && at === notes.at && by === notes.by
    ? notes
    : { text: e.text, at, by };
}

export type NotesLoad =
  | { state: "loading" }
  | { state: "ready"; notes: Notes }
  | { state: "error"; message: string };

/**
 * A notes text: the general notes (lead.notes), or with `projectId` that
 * project's (lead.projectNotes); then their events; loaded again on reconnect.
 */
export function useLeadNotes(projectId?: string): { load: NotesLoad; reload: () => void } {
  const [load, setLoad] = useState<NotesLoad>({ state: "loading" });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setLoad({ state: "loading" });
    const reload = () =>
      (projectId === undefined
        ? callVerb<Notes>("lead.notes")
        : callVerb<Notes>("lead.projectNotes", { projectId })
      ).then(
        ({ text, at, by }) =>
          live && setLoad({ state: "ready", notes: { text, at, by: author(by) } }),
        (error: unknown) => live && setLoad({ state: "error", message: errorText(error) }),
      );
    void reload();
    const stop = listenToHub({
      onEvent: (event) =>
        setLoad((current) => {
          if (current.state !== "ready") return current;
          const notes = applyNotesEvent(current.notes, event, projectId);
          return notes === current.notes ? current : { state: "ready", notes };
        }),
      onReconnect: () => void reload(),
    });
    return () => {
      live = false;
      stop();
    };
  }, [tick, projectId]);
  return {
    load,
    reload: () => {
      setLoad({ state: "loading" });
      setTick((t) => t + 1);
    },
  };
}

/** Saves a notes text: the general notes, or with `projectId` that project's. */
export async function saveLeadNotes(text: string, projectId?: string): Promise<Notes> {
  const { at, by } = await (projectId === undefined
    ? callVerb<Notes>("lead.setNotes", { text })
    : callVerb<Notes>("lead.setProjectNotes", { projectId, text }));
  return { text, at, by: author(by) };
}

/** Whether the lead sees a project (lead.visible), following lead.visibleChanged; null while unknown. */
export function useLeadSees(projectId: string): boolean | null {
  const [sees, setSees] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    setSees(null);
    const reload = () =>
      callVerb<{ projectIds: string[] }>("lead.visible").then(
        ({ projectIds }) => live && setSees(projectIds.includes(projectId)),
        () => live && setSees(null),
      );
    void reload();
    const stop = listenToHub({
      onEvent: (event) => {
        if (event.type === "lead.visibleChanged") void reload();
      },
      onReconnect: () => void reload(),
    });
    return () => {
      live = false;
      stop();
    };
  }, [projectId]);
  return sees;
}

/**
 * Starts a new lead chat (lead.newChat; `forget`: the new one isn't told about
 * this one) and shows it where the lead's chat is shown, else in the center.
 */
export async function newLeadChat(forget: boolean, pane: "center" | "right" = "center") {
  const { sessionId } = await callVerb<{ sessionId: string }>("lead.newChat", { forget });
  openView({ kind: "session", params: { id: sessionId } }, pane);
}

/** The lead's wake as lead.wakeGuard gives it and lead.wakeChanged carries it. */
export type WakeState = {
  on: boolean;
  count: number;
  pauseAfter: number;
  paused: boolean;
  held: number;
};

/** The line under the lead's Chat row about its wakes, and its button (lead.resumeWakes). */
export type WakeNotice = { text: string; hint: string; action: "Resume" | "Send now" };

/**
 * What the sidebar says about the wake, once: that wakes are paused (with what
 * waits), or that reports are held because the lead's chat failed. `status` is
 * the lead chat's status; null when there is nothing to say.
 */
export function wakeNotice(
  status: string | null | undefined,
  wake: WakeState | undefined,
): WakeNotice | null {
  if (!wake?.on) return null;
  if (wake.paused) {
    return {
      text: `Wakes paused after ${wake.pauseAfter} without you${wake.held > 0 ? ` · ${wake.held} waiting` : ""}`,
      hint: "Reports collect until you write in the chat or resume.",
      action: "Resume",
    };
  }
  if (status === "error" && wake.held > 0) {
    return {
      text: `Chat failed · ${wake.held} report${wake.held === 1 ? "" : "s"} held`,
      hint: "The next report sends them and resumes the chat; Send now or writing in it does too.",
      action: "Send now",
    };
  }
  return null;
}

/**
 * A hub event's effect on the wake: lead.wakeChanged (which carries the whole
 * state) replaces it; anything else, or no change, keeps the same object.
 */
export function applyWakeEvent<W extends WakeState | undefined>(
  wake: W,
  event: { type: string },
): WakeState | W {
  if (event.type !== "lead.wakeChanged") return wake;
  const e = event as Partial<WakeState>;
  if (typeof e.on !== "boolean" || typeof e.count !== "number") return wake;
  const next: WakeState = {
    on: e.on,
    count: e.count,
    pauseAfter: e.pauseAfter ?? 0,
    paused: e.paused === true,
    held: e.held ?? 0,
  };
  const same =
    wake !== undefined &&
    (Object.keys(next) as (keyof WakeState)[]).every((k) => next[k] === wake[k]);
  return same ? wake : next;
}

/**
 * The wake: lead.wakeGuard, then lead.wakeChanged events; `wake` is undefined
 * until either came. An event heard while a load is in flight wins over its
 * answer. `error` says why the load failed while there is nothing to show;
 * `retry` loads again.
 */
export function useLeadWakeLoad(): {
  wake: WakeState | undefined;
  error: string | undefined;
  retry: () => void;
} {
  const [wake, setWake] = useState<WakeState>();
  const [error, setError] = useState<string>();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    let heard = 0;
    const reload = () => {
      const since = heard;
      callVerb<WakeState>("lead.wakeGuard").then(
        (state) => {
          if (!live || heard !== since) return;
          setError(undefined);
          setWake(state);
        },
        // What is shown stays; the next event or reconnect tries again.
        (e: unknown) => live && setError(errorText(e)),
      );
    };
    reload();
    const stop = listenToHub({
      onEvent: (event) => {
        if (event.type !== "lead.wakeChanged") return;
        heard++;
        setError(undefined);
        setWake((current) => applyWakeEvent(current, event));
      },
      onReconnect: reload,
    });
    return () => {
      live = false;
      stop();
    };
  }, [tick]);
  return {
    wake,
    error,
    retry: () => {
      setError(undefined);
      setTick((t) => t + 1);
    },
  };
}

/** The wake alone, for the sidebar: undefined until it is known. */
export const useLeadWake = (): WakeState | undefined => useLeadWakeLoad().wake;

/** The pause counts Settings offers; 0 is "never". */
export const PAUSE_CHOICES = [5, 10, 20, 50, 0] as const;
