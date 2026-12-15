// What triggers did, as marks on other features' items (spec 14): "Stopped by trigger: X"
// on a session's header and its row in the Archived view, a note on the ticket page. Each
// mark reads its own item's latest runs, lazily.

import { callVerb } from "@dev-hub/core/client";
import { useEffect, useState } from "react";
import type { Run } from "../contract.ts";
import { loadState, startLoading, triggersStore } from "./data.ts";

/** A trigger's mark on a session or ticket stays this long. */
export const MARK_DAYS = 7;
const DAY = 86_400_000;

export type Mark = {
  runId: string;
  triggerId: string;
  verb: "Stopped" | "Archived" | "Started";
  at: string;
};

/** The latest run of the list (newest first) whose stop or archive named the session. */
export function sessionMark(
  runs: readonly Run[],
  sessionId: string,
  now: number,
): Mark | undefined {
  for (const run of runs) {
    if (now - Date.parse(run.at) > MARK_DAYS * DAY) return undefined;
    const acted = run.actions.filter((a) => a.sessionIds?.includes(sessionId));
    if (acted.length === 0) continue;
    const archived = acted.some((a) => a.type === "archiveSessions");
    return {
      runId: run.id,
      triggerId: run.triggerId,
      verb: archived
        ? "Archived"
        : acted.some((a) => a.type === "startSession")
          ? "Started"
          : "Stopped",
      at: run.at,
    };
  }
  return undefined;
}

/** The latest run in the last week that did something to the ticket itself or to its sessions. */
export function ticketMark(runs: readonly Run[], ticketId: string, now: number): Run | undefined {
  return runs.find(
    (r) =>
      r.itemKind === "ticket" &&
      r.itemId === ticketId &&
      now - Date.parse(r.at) <= MARK_DAYS * DAY &&
      r.actions.some((a) => a.outcome === "done" || a.outcome === "pending"),
  );
}

/** How many of an item's latest runs a mark looks through. */
const LOOKED_AT = 5;

/**
 * The latest runs that touched one item (triggers.runs, any project), read when the badge
 * shows and again when a trigger's last run changes; an answer that a newer ask overtook is dropped.
 */
export function useRunsOf(itemId: string): readonly Run[] {
  const [runs, setRuns] = useState<readonly Run[]>([]);
  useEffect(() => {
    const release = startLoading();
    let live = true;
    let asked = 0;
    let seen: string | undefined;
    const check = () => {
      if (!itemId || loadState.get().state !== "ready") return;
      const now = [...triggersStore.getState().items.values()]
        .map((t) => `${t.id}:${t.lastRun?.id}:${t.lastRun?.outcome}`)
        .join();
      if (now === seen) return;
      seen = now;
      const mine = ++asked;
      callVerb<{ runs: Run[] }>("triggers.runs", {
        projectId: null,
        itemId,
        limit: LOOKED_AT,
      }).then(
        (out) => live && mine === asked && setRuns(out.runs),
        () => {},
      );
    };
    const off = [triggersStore.subscribe(check), loadState.subscribe(check)];
    check();
    return () => {
      live = false;
      for (const f of off) f();
      release();
    };
  }, [itemId]);
  return runs;
}
