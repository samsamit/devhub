// Pull requests in the browser (pr-state.md 6.4, D13): one store entry per PR, per ticket's or
// session's matches and per project's status, loaded with pulls.forProject once per project
// and kept live by `pulls.pr`, `pulls.matches` and `pulls.repo`. One shared loader starts
// with the first component that needs it and stops with the last; a reconnect loads again.

import {
  callVerb,
  createItemStore,
  errorText,
  fromItems,
  listenToHub,
  observable,
  remove,
  upsert,
  useItem,
  type HubEvent,
  type ItemState,
} from "@dev-hub/core/client";
import { useEffect, useSyncExternalStore } from "react";
import type { PrView, Review } from "../match.ts";
import type { PullsEvent, RepoStatus } from "../poller.ts";

export type Load = { state: "loading" } | { state: "ready" } | { state: "error"; message: string };
/** `review`: on a session started to review its PR (pr-session.md 5). */
export type Match = {
  projectId?: string | null;
  repo: string;
  prs: number[];
  review?: Review | null;
};

export const prKey = (repo: string, number: number) => `${repo}#${number}`;
export const matchKey = (on: "ticket" | "session", id: string) => `${on}:${id}`;

export function applyPr(state: ItemState<PrView>, event: HubEvent): ItemState<PrView> {
  const e = event as unknown as PullsEvent;
  return e.type === "pulls.pr" ? upsert(state, prKey(e.pr.repo, e.pr.number), e.pr) : state;
}

export function applyMatch(state: ItemState<Match>, event: HubEvent): ItemState<Match> {
  const e = event as unknown as PullsEvent;
  if (e.type !== "pulls.matches") return state;
  const key = matchKey(e.on, e.id);
  return e.repo && e.prs.length > 0
    ? upsert(state, key, {
        projectId: e.projectId,
        repo: e.repo,
        prs: e.prs,
        review: e.review,
      })
    : remove(state, key);
}

export function applyStatus(state: ItemState<RepoStatus>, event: HubEvent): ItemState<RepoStatus> {
  const e = event as unknown as PullsEvent | { type: "projects.removed"; id: string };
  if (e.type === "pulls.repo") return upsert(state, e.status.projectId, e.status);
  if (e.type === "projects.removed") return remove(state, e.id);
  return state;
}

export const prStore = createItemStore<PrView>({ apply: applyPr });
export const matchStore = createItemStore<Match>({ apply: applyMatch });
export const statusStore = createItemStore<RepoStatus>({ apply: applyStatus });
export const loadState = observable<Load>({ state: "loading" });

type ForProject = {
  status: RepoStatus;
  prs: PrView[];
  matches: { on: "ticket" | "session"; id: string; prs: number[]; review?: Review | null }[];
  matched: PrView[];
};

async function reload() {
  try {
    const { projects } = await callVerb<{ projects: { id: string }[] }>("projects.list", {
      includeHidden: true,
    });
    // A project pulls doesn't know yet (just added) is left out; its events bring it.
    const all = (
      await Promise.all(
        projects.map(({ id }) =>
          callVerb<ForProject>("pulls.forProject", { projectId: id }).catch(() => null),
        ),
      )
    ).filter((p): p is ForProject => p !== null);
    const prs = all.flatMap((p) => [...p.prs, ...p.matched]);
    prStore.reset(fromItems(prs, (pr) => prKey(pr.repo, pr.number)));
    const matches = all.flatMap((p) =>
      p.status.repo
        ? p.matches.map((m) => ({
            key: matchKey(m.on, m.id),
            match: {
              projectId: p.status.projectId,
              repo: p.status.repo!,
              prs: m.prs,
              review: m.review,
            },
          }))
        : [],
    );
    matchStore.reset({
      items: new Map(matches.map((m) => [m.key, m.match])),
      ids: matches.map((m) => m.key),
    });
    statusStore.reset(
      fromItems(
        all.map((p) => p.status),
        (s) => s.projectId,
      ),
    );
    loadState.set({ state: "ready" });
  } catch (error) {
    loadState.set({ state: "error", message: errorText(error) });
  }
}

function onEvent(event: HubEvent) {
  if (event.type === "pulls.pr") prStore.dispatch(event);
  else if (event.type === "pulls.matches") matchStore.dispatch(event);
  else if (event.type === "pulls.repo" || event.type === "projects.removed") {
    statusStore.dispatch(event);
  }
}

let users = 0;
let stopListening: (() => void) | undefined;

function startLoading(): () => void {
  if (users++ === 0) {
    void reload();
    stopListening = listenToHub({ onEvent, onReconnect: () => void reload() });
  }
  return () => {
    if (--users === 0) {
      stopListening?.();
      loadState.set({ state: "loading" });
    }
  };
}

/** Keeps the shared loader running while a pulls component is on screen; gives its state. */
export function usePullsLoad(): Load {
  useEffect(startLoading, []);
  return useSyncExternalStore(loadState.subscribe, loadState.get);
}

export function retryPulls() {
  loadState.set({ state: "loading" });
  void reload();
}

export const useMatch = (on: "ticket" | "session", id: string) =>
  useItem(matchStore, matchKey(on, id));
export const usePr = (repo: string | undefined, number: number | undefined) =>
  useItem(prStore, repo && number !== undefined ? prKey(repo, number) : "");
export const useStatus = (projectId: string) => useItem(statusStore, projectId);

/** Check now (pulls.refresh); gives the status, or throws the verb's refusal. */
export async function checkNow(projectId: string): Promise<RepoStatus> {
  const { status } = await callVerb<{ status: RepoStatus }>("pulls.refresh", { projectId });
  statusStore.reset(upsert(statusStore.getState(), projectId, status));
  return status;
}
