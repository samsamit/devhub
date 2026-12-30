// What the dashboard needs of tickets over time (T-116): each change of a ticket's state,
// written by the store as it makes or moves a ticket (store.ts noteState). Kept when a
// ticket is deleted; only from when this shipped; history older than 60 days goes at start
// and, while dev-hub runs, at most once a day as changes are written.

import { migratedAt, type DatabaseSync } from "@dev-hub/core";

const KEEP_MS = 60 * 24 * 3_600_000;

/** The migration that made the history table: recording began as it was applied. */
export const HISTORY_MIGRATION = "009-history";

/** Since when the history is whole: when recording began, or 60 days ago once that is later. */
export function historySince(db: DatabaseSync, nowMs = Date.now()): string {
  const kept = new Date(nowMs - KEEP_MS).toISOString();
  const began = migratedAt(db, "tickets", HISTORY_MIGRATION) ?? kept;
  return began > kept ? began : kept;
}

const pruned = new WeakMap<DatabaseSync, number>();

/** Drops history older than 60 days now (at start). */
export function pruneHistory(db: DatabaseSync, nowMs = Date.now()): void {
  pruned.set(db, nowMs);
  db.prepare("DELETE FROM tickets_history WHERE at < ?").run(
    new Date(nowMs - KEEP_MS).toISOString(),
  );
}

/** As a change is written: prunes when the last prune was a day or more ago. */
export function pruneHistoryDaily(db: DatabaseSync, nowMs = Date.now()): void {
  if (nowMs - (pruned.get(db) ?? -Infinity) >= 24 * 3_600_000) pruneHistory(db, nowMs);
}

export type StateChange = {
  ticketId: string;
  key: string | null;
  title: string | null;
  at: string;
  state: string;
  category: string;
  prevState: string | null;
  prevCategory: string | null;
};

/** The changes in [from, to) per project that has any, oldest first. */
export function readHistory(
  db: DatabaseSync,
  from: string,
  to: string,
  projectIds?: readonly string[],
): { id: string; changes: StateChange[] }[] {
  const rows = db
    .prepare(
      `SELECT h.ticket_id, h.project_id, h.at, h.state, h.category, h.prev_state, h.prev_category,
              t.title,
              CASE WHEN t.id IS NULL THEN NULL
                   WHEN t.source_feature IS NOT NULL AND t.source_key IS NOT NULL AND t.source IS NOT NULL
                     THEN t.source_key
                   ELSE 'T-' || t.number END AS key
       FROM tickets_history h LEFT JOIN tickets_tickets t ON t.id = h.ticket_id
       WHERE h.at >= ? AND h.at < ? ORDER BY h.at, h.id`,
    )
    .all(from, to) as {
    ticket_id: string;
    project_id: string;
    at: string;
    state: string;
    category: string;
    prev_state: string | null;
    prev_category: string | null;
    title: string | null;
    key: string | null;
  }[];
  const projects = new Map<string, StateChange[]>();
  for (const r of rows) {
    if (projectIds && !projectIds.includes(r.project_id)) continue;
    const list = projects.get(r.project_id) ?? [];
    projects.set(r.project_id, list);
    list.push({
      ticketId: r.ticket_id,
      key: r.key,
      title: r.title,
      at: r.at,
      state: r.state,
      category: r.category,
      prevState: r.prev_state,
      prevCategory: r.prev_category,
    });
  }
  return [...projects].map(([id, changes]) => ({ id, changes }));
}
