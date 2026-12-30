// What the dashboard needs of sessions over time (T-116): a span per status a session
// was in, and the estimated cost of root sessions per 15-minute bucket. Recorded
// beside the session tables, never in them, and kept when a session is deleted: past
// buckets never change. Only from when this shipped; sessions run outside dev-hub are not in it.

import { migratedAt, type DatabaseSync } from "@dev-hub/core";

const BUCKET_MS = 15 * 60_000;
const KEEP_MS = 60 * 24 * 3_600_000;

/** The migration that made the activity tables: recording began as it was applied. */
export const ACTIVITY_MIGRATION = "031-activity";

/** Since when the history is whole: when recording began, or 60 days ago once that is later. */
export function activitySince(db: DatabaseSync, nowMs = Date.now()): string {
  const kept = new Date(nowMs - KEEP_MS).toISOString();
  const began = migratedAt(db, "sessions", ACTIVITY_MIGRATION) ?? kept;
  return began > kept ? began : kept;
}

/** The ISO start of the 15-minute UTC bucket a time falls in. */
export const bucketOf = (ms: number) =>
  new Date(Math.floor(ms / BUCKET_MS) * BUCKET_MS).toISOString();

/**
 * Called by the store's save before it writes: a session's status changed (or it is new),
 * so its open span closes and one opens. A save that leaves the status as it was writes nothing.
 */
export function recordStatus(
  db: DatabaseSync,
  session: { id: string; projectId: string; parentId: string | null; status: string },
  at = new Date().toISOString(),
): void {
  const before = db.prepare("SELECT status FROM sessions_sessions WHERE id = ?").get(session.id) as
    | { status: string }
    | undefined;
  if (before?.status === session.status) return;
  db.prepare(
    "UPDATE sessions_activity SET ended_at = ? WHERE session_id = ? AND ended_at IS NULL",
  ).run(at, session.id);
  db.prepare(
    `INSERT INTO sessions_activity (session_id, project_id, parent_id, status, started_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(session.id, session.projectId, session.parentId, session.status, at);
}

/**
 * When the host starts nothing runs yet: spans of work a crash left open (starting,
 * running, waiting) end when their session was last updated, as do spans of a session
 * that is gone; a session's idle, stopped or error span stays open, as it still is.
 * History older than 60 days goes.
 */
export function tidyActivity(db: DatabaseSync, nowMs = Date.now()): void {
  db.prepare(
    `UPDATE sessions_activity SET ended_at = MAX(started_at,
       COALESCE((SELECT updated_at FROM sessions_sessions s WHERE s.id = session_id), started_at))
     WHERE ended_at IS NULL AND (status IN ('starting', 'running', 'waiting')
       OR NOT EXISTS (SELECT 1 FROM sessions_sessions s WHERE s.id = session_id))`,
  ).run();
  pruneActivity(db, nowMs, true);
}

const pruned = new WeakMap<DatabaseSync, number>();

/** History older than 60 days goes; at most once a day, so a long-running instance keeps to it too. */
export function pruneActivity(db: DatabaseSync, nowMs = Date.now(), now = false): void {
  if (!now && nowMs - (pruned.get(db) ?? -Infinity) < 24 * 3_600_000) return;
  pruned.set(db, nowMs);
  const cutoff = new Date(nowMs - KEEP_MS).toISOString();
  db.prepare("DELETE FROM sessions_activity WHERE ended_at < ?").run(cutoff);
  db.prepare("DELETE FROM sessions_cost WHERE bucket < ?").run(cutoff);
}

/**
 * Sessions being deleted: their open spans end now, so a deleted running session stops
 * counting as at work and keeps the time it worked. Their cost baseline goes; their buckets stay.
 */
export function endActivity(
  db: DatabaseSync,
  ids: readonly string[],
  at = new Date().toISOString(),
): void {
  for (const id of ids) {
    db.prepare(
      "UPDATE sessions_activity SET ended_at = ? WHERE session_id = ? AND ended_at IS NULL",
    ).run(at, id);
    db.prepare("DELETE FROM sessions_cost_base WHERE session_id = ?").run(id);
  }
}

/**
 * At a turn's result: the rise of the root session's estimated cost since the last one is
 * added to the bucket of `nowMs`, under the provider it runs on. `before` is the cost the
 * session had before this result (a session from before recording starts its baseline
 * there). A fall (a fork, a rewind) records nothing and rebases. Subsessions have none.
 */
export function recordCost(
  db: DatabaseSync,
  sessionId: string,
  before: number | null,
  nowMs = Date.now(),
): void {
  pruneActivity(db, nowMs);
  const row = db
    .prepare(
      "SELECT project_id, parent_id, account_id, token_cost FROM sessions_sessions WHERE id = ?",
    )
    .get(sessionId) as
    | {
        project_id: string;
        parent_id: string | null;
        account_id: string | null;
        token_cost: number | null;
      }
    | undefined;
  if (!row || row.parent_id !== null || row.token_cost === null) return;
  const base = db
    .prepare("SELECT usd FROM sessions_cost_base WHERE session_id = ?")
    .get(sessionId) as { usd: number } | undefined;
  const from = base?.usd ?? before ?? 0;
  db.prepare(
    `INSERT INTO sessions_cost_base (session_id, usd) VALUES (?, ?)
     ON CONFLICT (session_id) DO UPDATE SET usd = excluded.usd`,
  ).run(sessionId, row.token_cost);
  const rise = row.token_cost - from;
  if (!(rise > 0)) return;
  db.prepare(
    `INSERT INTO sessions_cost (session_id, project_id, bucket, provider, usd) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (session_id, bucket, provider) DO UPDATE SET usd = usd + excluded.usd`,
  ).run(sessionId, row.project_id, bucketOf(nowMs), row.account_id ?? "", rise);
}

export type ActivityProject = {
  id: string;
  spans: {
    sessionId: string;
    parentId: string | null;
    title: string | null;
    status: string;
    from: string;
    to: string | null;
  }[];
  cost: { bucket: string; provider: string | null; usd: number }[];
};

/**
 * Spans overlapping [from, to) (whole, not clipped) and the cost rows with a bucket in it,
 * per project that has either; `projectIds` narrows it.
 */
export function readActivity(
  db: DatabaseSync,
  from: string,
  to: string,
  projectIds?: readonly string[],
): ActivityProject[] {
  const keep = (id: string) => !projectIds || projectIds.includes(id);
  const projects = new Map<string, ActivityProject>();
  const of = (id: string) => {
    let p = projects.get(id);
    if (!p) projects.set(id, (p = { id, spans: [], cost: [] }));
    return p;
  };
  const spans = db
    .prepare(
      `SELECT a.session_id, a.project_id, a.parent_id, a.status, a.started_at, a.ended_at,
              COALESCE(s.custom_title, s.title) AS title
       FROM sessions_activity a LEFT JOIN sessions_sessions s ON s.id = a.session_id
       WHERE a.started_at < ? AND (a.ended_at IS NULL OR a.ended_at > ?)
       ORDER BY a.started_at, a.id`,
    )
    .all(to, from) as {
    session_id: string;
    project_id: string;
    parent_id: string | null;
    status: string;
    started_at: string;
    ended_at: string | null;
    title: string | null;
  }[];
  for (const r of spans) {
    if (!keep(r.project_id)) continue;
    of(r.project_id).spans.push({
      sessionId: r.session_id,
      parentId: r.parent_id,
      title: r.title,
      status: r.status,
      from: r.started_at,
      to: r.ended_at,
    });
  }
  const cost = db
    .prepare(
      `SELECT project_id, bucket, provider, SUM(usd) AS usd FROM sessions_cost
       WHERE bucket >= ? AND bucket < ? GROUP BY project_id, bucket, provider ORDER BY bucket`,
    )
    .all(from, to) as { project_id: string; bucket: string; provider: string; usd: number }[];
  for (const r of cost) {
    if (!keep(r.project_id)) continue;
    of(r.project_id).cost.push({ bucket: r.bucket, provider: r.provider || null, usd: r.usd });
  }
  return [...projects.values()];
}
