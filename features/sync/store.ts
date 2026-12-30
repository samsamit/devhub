// Each project's sync setting, its pin and its last result, in sync's own table.

import type { DatabaseSync } from "@dev-hub/core";
import { DEFAULT_SETTING, NEVER, type Problem, type Setting, type Status } from "./contract.ts";

export const migrations = [
  {
    id: "001-create",
    sql: `CREATE TABLE sync_projects (
      project_id TEXT PRIMARY KEY,
      setting TEXT NOT NULL,
      pin TEXT,
      remote_tip TEXT,
      status TEXT NOT NULL
    );`,
  },
  {
    // The open problem of each project (spec 6), and when sessions were started for one.
    id: "002-problems",
    sql: `CREATE TABLE sync_problems (
      project_id TEXT PRIMARY KEY,
      problem TEXT NOT NULL
    );
    ALTER TABLE sync_projects ADD COLUMN started TEXT NOT NULL DEFAULT '[]';`,
  },
];

export type Row = {
  projectId: string;
  setting: Setting;
  /** The connection's hash when the person saved the setting. */
  pin: string | null;
  /** The remote branch's tip as the last sync saw it. */
  remoteTip: string | null;
  status: Status;
  /** When dev-hub started a session for a problem here by itself, the last day's. */
  started: string[];
};

type Raw = {
  project_id: string;
  setting: string;
  pin: string | null;
  remote_tip: string | null;
  status: string;
  started: string;
};

const toRow = (r: Raw): Row => ({
  projectId: r.project_id,
  setting: { ...DEFAULT_SETTING, ...(JSON.parse(r.setting) as Partial<Setting>) },
  pin: r.pin,
  remoteTip: r.remote_tip,
  status: { ...NEVER, ...(JSON.parse(r.status) as Partial<Status>) },
  started: JSON.parse(r.started) as string[],
});

export function createStore(db: DatabaseSync) {
  return {
    all: (): Row[] =>
      (db.prepare("SELECT * FROM sync_projects ORDER BY project_id").all() as Raw[]).map(toRow),

    /** The project's row; the defaults when it was never set. */
    get(projectId: string): Row {
      const row = db.prepare("SELECT * FROM sync_projects WHERE project_id = ?").get(projectId) as
        | Raw
        | undefined;
      return row
        ? toRow(row)
        : {
            projectId,
            setting: DEFAULT_SETTING,
            pin: null,
            remoteTip: null,
            status: NEVER,
            started: [],
          };
    },

    has: (projectId: string): boolean =>
      db.prepare("SELECT 1 FROM sync_projects WHERE project_id = ?").get(projectId) !== undefined,

    put(row: Row): void {
      db.prepare(
        `INSERT OR REPLACE INTO sync_projects (project_id, setting, pin, remote_tip, status, started)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        row.projectId,
        JSON.stringify(row.setting),
        row.pin,
        row.remoteTip,
        JSON.stringify(row.status),
        JSON.stringify(row.started),
      );
    },

    remove(projectId: string): void {
      db.prepare("DELETE FROM sync_projects WHERE project_id = ?").run(projectId);
      this.removeProblem(projectId);
    },

    setStarted(projectId: string, started: readonly string[]): void {
      db.prepare("UPDATE sync_projects SET started = ? WHERE project_id = ?").run(
        JSON.stringify(started),
        projectId,
      );
    },

    problem(projectId: string): Problem | null {
      const row = db
        .prepare("SELECT problem FROM sync_problems WHERE project_id = ?")
        .get(projectId) as { problem: string } | undefined;
      return row ? (JSON.parse(row.problem) as Problem) : null;
    },

    putProblem(problem: Problem): void {
      db.prepare("INSERT OR REPLACE INTO sync_problems (project_id, problem) VALUES (?, ?)").run(
        problem.projectId,
        JSON.stringify(problem),
      );
    },

    removeProblem(projectId: string): void {
      db.prepare("DELETE FROM sync_problems WHERE project_id = ?").run(projectId);
    },
  };
}

export type Store = ReturnType<typeof createStore>;
