// Schedules' own tables (spec 5): a schedule, and its runs (the latest
// RUNS_KEPT each). Times are ISO 8601 in UTC, so they sort as text.

import { randomUUID } from "node:crypto";
import type { DatabaseSync, Migration } from "@dev-hub/core";
import type { Outcome, PermissionMode, Run, Schedule } from "./contract.ts";
import type { Rule } from "./rule.ts";

export const migrations: Migration[] = [
  {
    id: "001-schedules",
    sql: `CREATE TABLE schedules_schedules (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        name TEXT NOT NULL,
        prompt TEXT NOT NULL,
        rule TEXT NOT NULL,
        permission_mode TEXT NOT NULL DEFAULT 'default',
        is_on INTEGER NOT NULL DEFAULT 1,
        next_at TEXT,
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE schedules_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        schedule_id TEXT NOT NULL REFERENCES schedules_schedules (id) ON DELETE CASCADE,
        at TEXT NOT NULL,
        outcome TEXT NOT NULL,
        session_id TEXT,
        note TEXT NOT NULL DEFAULT '',
        held_until TEXT
      );
      CREATE INDEX schedules_runs_by_schedule ON schedules_runs (schedule_id, id);`,
  },
];

/** How many runs a schedule keeps. */
export const RUNS_KEPT = 100;

type ScheduleRow = {
  id: string;
  project_id: string;
  name: string;
  prompt: string;
  rule: string;
  permission_mode: string;
  is_on: number;
  next_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};
type RunRow = {
  id: number;
  schedule_id: string;
  at: string;
  outcome: string;
  session_id: string | null;
  note: string;
  held_until: string | null;
};

/** A schedule as stored: what the verbs return, plus the session whose tools made it. */
export type Stored = Schedule & { createdBy: string | null };

export type NewSchedule = {
  projectId: string;
  name: string;
  prompt: string;
  rule: Rule;
  permissionMode: PermissionMode;
  on: boolean;
  nextAt: string | null;
  createdBy: string | null;
};

export type RunFacts = {
  outcome: Outcome;
  sessionId?: string | null;
  note?: string;
  /** For a waiting run: when Claude's usage limit resets (ISO 8601). */
  heldUntil?: string;
};

/** A run held for Claude's usage limit, with the reset it waits for. */
export type Held = Run & { heldUntil: string };

const runOf = (row: RunRow): Run => ({
  id: row.id,
  scheduleId: row.schedule_id,
  at: row.at,
  outcome: row.outcome as Outcome,
  sessionId: row.session_id,
  note: row.note,
});

export function createStore(db: DatabaseSync) {
  const lastRun = (scheduleId: string): Run | null => {
    const row = db
      .prepare("SELECT * FROM schedules_runs WHERE schedule_id = ? ORDER BY id DESC LIMIT 1")
      .get(scheduleId) as RunRow | undefined;
    return row ? runOf(row) : null;
  };
  const scheduleOf = (row: ScheduleRow): Stored => ({
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    prompt: row.prompt,
    rule: JSON.parse(row.rule) as Rule,
    permissionMode: row.permission_mode as PermissionMode,
    on: row.is_on === 1,
    nextAt: row.next_at,
    lastRun: lastRun(row.id),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    createdBy: row.created_by,
  });
  const get = (id: string): Stored | undefined => {
    const row = db.prepare("SELECT * FROM schedules_schedules WHERE id = ?").get(id) as
      | ScheduleRow
      | undefined;
    return row ? scheduleOf(row) : undefined;
  };

  return {
    get,
    /** One project's schedules, or all: by project, then oldest first. */
    list(projectId?: string): Stored[] {
      const rows = (
        projectId === undefined
          ? db
              .prepare("SELECT * FROM schedules_schedules ORDER BY project_id, created_at, rowid")
              .all()
          : db
              .prepare(
                "SELECT * FROM schedules_schedules WHERE project_id = ? ORDER BY created_at, rowid",
              )
              .all(projectId)
      ) as ScheduleRow[];
      return rows.map(scheduleOf);
    },
    insert(s: NewSchedule, now: string): Stored {
      const id = randomUUID();
      db.prepare(
        `INSERT INTO schedules_schedules
           (id, project_id, name, prompt, rule, permission_mode, is_on, next_at, created_by,
            created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        s.projectId,
        s.name,
        s.prompt,
        JSON.stringify(s.rule),
        s.permissionMode,
        s.on ? 1 : 0,
        s.nextAt,
        s.createdBy,
        now,
        now,
      );
      return get(id)!;
    },
    /** Changes what the person set; `nextAt` rides along when the change moves it. */
    update(
      id: string,
      patch: Partial<Pick<NewSchedule, "name" | "prompt" | "rule" | "permissionMode" | "on">> & {
        nextAt?: string | null;
      },
      now: string,
    ): Stored | undefined {
      const old = get(id);
      if (!old) return undefined;
      const next = { ...old, ...patch };
      db.prepare(
        `UPDATE schedules_schedules SET name = ?, prompt = ?, rule = ?, permission_mode = ?,
           is_on = ?, next_at = ?, updated_at = ? WHERE id = ?`,
      ).run(
        next.name,
        next.prompt,
        JSON.stringify(next.rule),
        next.permissionMode,
        next.on ? 1 : 0,
        next.nextAt,
        now,
        id,
      );
      return get(id);
    },
    /** The timer's own write: the due time moved on; not a change by the person. */
    setNext(id: string, nextAt: string): void {
      db.prepare("UPDATE schedules_schedules SET next_at = ? WHERE id = ?").run(nextAt, id);
    },
    /** Deletes a schedule with its runs; false when it was gone already. */
    remove(id: string): boolean {
      return db.prepare("DELETE FROM schedules_schedules WHERE id = ?").run(id).changes > 0;
    },
    /** The schedules that are on and due at `now`: the longest due first, then the oldest. */
    due(now: string): Stored[] {
      const rows = db
        .prepare(
          "SELECT * FROM schedules_schedules WHERE is_on = 1 AND next_at IS NOT NULL AND next_at <= ? ORDER BY next_at, rowid",
        )
        .all(now) as ScheduleRow[];
      return rows.map(scheduleOf);
    },
    /** The earliest due time among the schedules that are on. */
    earliest(): string | undefined {
      const row = db
        .prepare("SELECT MIN(next_at) AS at FROM schedules_schedules WHERE is_on = 1")
        .get() as { at: string | null };
      return row.at ?? undefined;
    },

    /**
     * Records a run and drops the schedule's runs beyond the last RUNS_KEPT. A
     * held run and the latest started one stay whatever their age: the timer
     * reads them to tell whether the schedule is still at work.
     */
    addRun(scheduleId: string, at: string, facts: RunFacts): Run {
      const { lastInsertRowid } = db
        .prepare(
          "INSERT INTO schedules_runs (schedule_id, at, outcome, session_id, note, held_until) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(
          scheduleId,
          at,
          facts.outcome,
          facts.sessionId ?? null,
          facts.note ?? "",
          facts.heldUntil ?? null,
        );
      db.prepare(
        `DELETE FROM schedules_runs WHERE schedule_id = ?1 AND outcome != 'waiting'
           AND id NOT IN
             (SELECT id FROM schedules_runs WHERE schedule_id = ?1 ORDER BY id DESC LIMIT ?2)
           AND id IS NOT
             (SELECT MAX(id) FROM schedules_runs WHERE schedule_id = ?1 AND outcome = 'started')`,
      ).run(scheduleId, RUNS_KEPT);
      return runOf(
        db.prepare("SELECT * FROM schedules_runs WHERE id = ?").get(lastInsertRowid) as RunRow,
      );
    },
    /** The same run with a new time and facts: due times skipped in a row share one. */
    changeRun(id: number, at: string, facts: RunFacts): Run {
      db.prepare(
        "UPDATE schedules_runs SET at = ?, outcome = ?, session_id = ?, note = ?, held_until = ? WHERE id = ?",
      ).run(
        at,
        facts.outcome,
        facts.sessionId ?? null,
        facts.note ?? "",
        facts.heldUntil ?? null,
        id,
      );
      return runOf(db.prepare("SELECT * FROM schedules_runs WHERE id = ?").get(id) as RunRow);
    },
    removeRun(id: number): void {
      db.prepare("DELETE FROM schedules_runs WHERE id = ?").run(id);
    },
    /** The usage limit holds on: the held run waits for a later reset. */
    holdUntil(id: number, heldUntil: string): void {
      db.prepare("UPDATE schedules_runs SET held_until = ? WHERE id = ?").run(heldUntil, id);
    },
    /** A schedule's runs, newest first. */
    runs(scheduleId: string, limit: number): Run[] {
      const rows = db
        .prepare("SELECT * FROM schedules_runs WHERE schedule_id = ? ORDER BY id DESC LIMIT ?")
        .all(scheduleId, limit) as RunRow[];
      return rows.map(runOf);
    },
    /** The runs held for Claude's usage limit (one schedule's, or all), oldest first. */
    waiting(scheduleId?: string): Held[] {
      const rows = (
        scheduleId === undefined
          ? db.prepare("SELECT * FROM schedules_runs WHERE outcome = 'waiting' ORDER BY id").all()
          : db
              .prepare(
                "SELECT * FROM schedules_runs WHERE outcome = 'waiting' AND schedule_id = ? ORDER BY id",
              )
              .all(scheduleId)
      ) as RunRow[];
      return rows.map((row) => ({ ...runOf(row), heldUntil: row.held_until ?? row.at }));
    },
    /** The session of the schedule's latest started run. */
    lastSession(scheduleId: string): string | undefined {
      const row = db
        .prepare(
          "SELECT session_id FROM schedules_runs WHERE schedule_id = ? AND outcome = 'started' ORDER BY id DESC LIMIT 1",
        )
        .get(scheduleId) as { session_id: string | null } | undefined;
      return row?.session_id ?? undefined;
    },
  };
}

export type Store = ReturnType<typeof createStore>;
