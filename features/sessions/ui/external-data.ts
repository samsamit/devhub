// Sessions started outside dev-hub, in the browser (D4). They live in Claude
// Code's own files, so no hub event announces them: a project's list loads
// when its "Elsewhere" node opens and again each time it opens; a transcript
// loads when its view opens. Actions go through verbs only (P4).
//
// "Continue here" titles the copy "<title> (continued)" and drops the original
// from the lists for this page. The hub doesn't yet say which outside session
// a copy came from, so after a reload the original is listed again.

import { callVerb, createItemStore, observable, upsert } from "@dev-hub/core/client";
import { useCallback, useSyncExternalStore } from "react";
import type { ChatItem, ExternalSession, SessionSummary } from "../chat.ts";
import { errorText, renameSession, sessionsStore, type Load } from "./data.ts";

/** Outside sessions continued here from this page (their copies are dev-hub sessions now). */
const adopted = new Set<string>();

const CONTINUED = " (continued)";

/** The copy's title: the original's, marked so the two tell apart. */
export const continuedTitle = (title: string) =>
  title.endsWith(CONTINUED) ? title : `${title}${CONTINUED}`;

type ListedEvent = { type: "sessions.externalListed"; sessions: ExternalSession[] };

/** Every outside session seen so far, by Claude Code's session id (titles for views). */
export const externalStore = createItemStore<ExternalSession, ListedEvent>({
  apply: (state, event) =>
    event.sessions.reduce((s, session) => upsert(s, session.claudeSessionId, session), state),
  schedule: (flush) => flush(),
});

export type ExternalList = Load & { ids: readonly string[] | null };

const lists = new Map<string, ReturnType<typeof observable<ExternalList>>>();

function listOf(projectId: string) {
  let list = lists.get(projectId);
  if (!list) {
    list = observable<ExternalList>({ state: "loading", ids: null });
    lists.set(projectId, list);
  }
  return list;
}

/** Reads a project's outside sessions again; the ids loaded before stay shown meanwhile. */
export function refreshExternal(projectId: string) {
  const list = listOf(projectId);
  list.set({ state: "loading", ids: list.get().ids });
  callVerb<{ sessions: ExternalSession[] }>("sessions.external", { projectId, refresh: true })
    .then(({ sessions }) => {
      externalStore.dispatch({ type: "sessions.externalListed", sessions });
      const ids = sessions.map((s) => s.claudeSessionId).filter((id) => !adopted.has(id));
      list.set({ state: "ready", ids });
    })
    .catch((error: unknown) =>
      list.set({ state: "error", message: errorText(error), ids: list.get().ids }),
    );
}

/** A project's outside sessions: loading until refreshExternal first answers. */
export function useExternalList(projectId: string): ExternalList {
  const list = listOf(projectId);
  const subscribe = useCallback((l: () => void) => list.subscribe(l), [list]);
  return useSyncExternalStore(subscribe, list.get, list.get);
}

export type ExternalTranscript = {
  session: ExternalSession;
  items: ChatItem[];
  truncated: boolean;
};

export async function loadExternalTranscript(
  projectId: string,
  claudeSessionId: string,
): Promise<ExternalTranscript> {
  const result = await callVerb<ExternalTranscript>("sessions.externalTranscript", {
    projectId,
    claudeSessionId,
  });
  externalStore.dispatch({ type: "sessions.externalListed", sessions: [result.session] });
  return result;
}

/**
 * What a failed transcript read says is gone for good, from the verb's
 * message: Claude Code's transcript file, or the project itself. Undefined for
 * a failure worth retrying.
 */
export function goneFrom(message: string): "transcript" | "project" | undefined {
  if (/no Claude Code session/.test(message)) return "transcript";
  if (/no project with id/.test(message)) return "project";
  return undefined;
}

/** Continues an outside session in dev-hub as a copy (a fork); returns the new session. */
export async function adoptExternal(
  projectId: string,
  claudeSessionId: string,
): Promise<SessionSummary> {
  const { session } = await callVerb<{ session: SessionSummary }>("sessions.adopt", {
    projectId,
    claudeSessionId,
  });
  sessionsStore.dispatch({ type: "sessions.upserted", session });
  sessionsStore.flush();
  adopted.add(claudeSessionId);
  const list = listOf(projectId);
  const { ids } = list.get();
  if (ids?.includes(claudeSessionId)) {
    list.set({ ...list.get(), ids: ids.filter((id) => id !== claudeSessionId) });
  }
  const title = continuedTitle(session.title);
  if (title === session.title) return session;
  // The copy exists either way; an untitled copy is no reason to fail.
  return renameSession(session.id, title).catch(() => session);
}

const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "auto", style: "narrow" });
const steps: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["week", 7 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
];

/** "5 min. ago", "yesterday": a short time to scan by. */
export function relativeTime(iso: string, now = Date.now()): string {
  const seconds = (Date.parse(iso) - now) / 1000;
  for (const [unit, size] of steps) {
    if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit);
  }
  return "just now";
}

export const fullTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
