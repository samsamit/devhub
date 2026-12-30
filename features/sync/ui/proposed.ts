// A setting proposal's Edit: the project's Branch sync form with the proposed values in it, taken
// once by the form that opens or by the one already open.

import { useEffect, useRef, useSyncExternalStore } from "react";
import type { Setting } from "../contract.ts";

const FIELDS = ["on", "remote", "branch", "everyMinutes", "rebase", "onProblem"] as const;
export type Draft = Pick<Setting, (typeof FIELDS)[number]>;

/** The fields of `to` that differ from `from`. */
export const changes = (from: Draft, to: Draft): Partial<Draft> =>
  Object.fromEntries(FIELDS.filter((f) => from[f] !== to[f]).map((f) => [f, to[f]]));

/** Not taken within this long, it is dropped: the form never opened. */
const FRESH_MS = 5_000;
let proposed: { project: string; patch: Partial<Draft>; at: number } | null = null;
let version = 0;
const listeners = new Set<() => void>();

export function proposeEdit(project: string, input: Record<string, unknown>): void {
  const patch = Object.fromEntries(
    // null: the one dev-hub picks, which the form has already.
    FIELDS.filter((f) => input[f] !== undefined && input[f] !== null).map((f) => [f, input[f]]),
  ) as Partial<Draft>;
  proposed = { project, patch, at: Date.now() };
  version++;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Runs `apply` with the proposal's values, once, when Edit asked for them. */
export function useProposedEdit(project: string, apply: (patch: Partial<Draft>) => void): void {
  const now = useSyncExternalStore(subscribe, () => version);
  const latest = useRef(apply);
  latest.current = apply;
  useEffect(() => {
    if (proposed?.project !== project) return;
    const { patch, at } = proposed;
    proposed = null;
    if (Date.now() - at <= FRESH_MS) latest.current(patch);
  }, [now, project]);
}
