// The Pull request tab's data (docs/specs/ticket-page.md 6.1, 7): one PR's detail
// (pulls.pullRequest) and its files (pulls.pullRequestFiles), each read when the part that
// shows it opens, and again when pulls' copy of that PR changes (a `pulls.pr` event: a
// push, a review, checks finishing) or on Refresh. The last few reads are kept, so
// switching PRs or sub-tabs and back shows them at once while they are read again.

import { callVerb, errorText, useItem } from "@dev-hub/core/client";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { PrDetail, PrFiles } from "../detail-types.ts";
import { loadState, prKey, prStore, statusStore } from "./data.ts";

export type ReadState<T> =
  | { state: "loading" }
  | { state: "ready"; value: T; reading: boolean; error: string | null }
  | { state: "error"; message: string };

/** The reads kept, newest last; the oldest go past this many. */
const KEPT = 20;
const kept = new Map<string, unknown>();
function keep(key: string, value: unknown) {
  kept.delete(key);
  kept.set(key, value);
  while (kept.size > KEPT) kept.delete(kept.keys().next().value!);
}

/** A project on this repo, to name in the call (any of them reads the same repo). */
export function projectOn(repo: string): string | null {
  const { ids, items } = statusStore.getState();
  return ids.find((id) => items.get(id)?.repo === repo) ?? null;
}

/** What makes a PR worth reading again: what pulls' poll saw change. */
const versionOf = (pr: { updatedAt: string; state: string; checks: unknown; review: unknown }) =>
  JSON.stringify([pr.updatedAt, pr.state, pr.checks, pr.review]);

type Verb = "pulls.pullRequest" | "pulls.pullRequestFiles";

/** What shows before a read answers: the kept value, being read again, or loading. */
const knownRead = <T>(key: string): ReadState<T> =>
  kept.has(key)
    ? { state: "ready", value: kept.get(key) as T, reading: true, error: null }
    : { state: "loading" };

/** One read of a PR through `verb`, live while the component shows it. */
function usePrRead<T>(
  verb: Verb,
  repo: string,
  number: number,
  /** Whether it is needed now; loading, and nothing read, while not. */
  wanted = true,
): ReadState<T> & { refresh: () => void } {
  const key = `${verb} ${prKey(repo, number)}`;
  const project = useSyncExternalStore(statusStore.subscribe, () => projectOn(repo));
  // Which projects there are isn't known until pulls' list is in.
  const listed = useSyncExternalStore(loadState.subscribe, loadState.get);
  const unlisted = listed.state === "error" ? listed.message : null;
  const listing = listed.state === "loading";
  const version = useItem(prStore, prKey(repo, number), (pr) => (pr ? versionOf(pr) : ""));
  const [state, setState] = useState<ReadState<T>>(() => knownRead<T>(key));
  const seq = useRef(0);
  const read = useCallback(() => {
    if (!wanted || (!project && listing)) return;
    if (!project) {
      // No project of the person's is on this repo now (removed meanwhile): nothing to read.
      setState({
        state: "error",
        message: unlisted ?? `No project here pushes to ${repo} any more.`,
      });
      return;
    }
    const mine = ++seq.current;
    setState((s) => (s.state === "ready" ? { ...s, reading: true, error: null } : s));
    callVerb<T>(verb, { projectId: project, number }).then(
      (value) => {
        if (mine !== seq.current) return;
        keep(key, value);
        setState({ state: "ready", value, reading: false, error: null });
      },
      (error: unknown) => {
        if (mine !== seq.current) return;
        const message = errorText(error);
        // What is already shown stays, with the error beside it.
        setState((s) =>
          s.state === "ready"
            ? { ...s, reading: false, error: message }
            : { state: "error", message },
        );
      },
    );
  }, [project, number, key, repo, verb, wanted, listing, unlisted]);
  // On opening, on another PR, and whenever pulls' copy of it changes.
  useEffect(() => {
    setState(knownRead<T>(key));
    read();
  }, [key, version, read]);
  return { ...state, refresh: read };
}

/** One PR's detail, live while the component shows it. */
export const usePrDetail = (repo: string, number: number, wanted?: boolean) =>
  usePrRead<PrDetail>("pulls.pullRequest", repo, number, wanted);

/** One PR's changed files, live while the component shows them. */
export const usePrFiles = (repo: string, number: number, wanted?: boolean) =>
  usePrRead<PrFiles>("pulls.pullRequestFiles", repo, number, wanted);

/** For tests: forgets the reads kept. */
export const forgetDetails = () => kept.clear();
