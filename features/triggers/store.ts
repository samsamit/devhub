// Triggers' own tables (spec 12). Times inside the engine's tables are epoch
// milliseconds; a run's and a notice's `at` are ISO 8601, as the verbs carry them.

import { randomUUID } from "node:crypto";
import type { Condition, DatabaseSync, Migration } from "@dev-hub/core";
import {
  RUNS_KEPT,
  SLOTS_NOTE,
  type Action,
  type ActionResult,
  type Kind,
  type Notice,
  type Pin,
  type Run,
  type RunOutcome,
  type State,
} from "./contract.ts";

export const migrations: Migration[] = [
  {
    id: "001-triggers",
    sql: `CREATE TABLE triggers_triggers (
        id TEXT PRIMARY KEY,
        project_id TEXT,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        conditions TEXT NOT NULL,
        held_for_min INTEGER NOT NULL,
        actions TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'off',
        paused_reason TEXT,
        approved_hash TEXT,
        approved_json TEXT,
        approved_at TEXT,
        max_per_hour INTEGER NOT NULL DEFAULT 20,
        allow_yours_all INTEGER NOT NULL DEFAULT 0,
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_by TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE triggers_meaning (
        trigger_id TEXT NOT NULL REFERENCES triggers_triggers (id) ON DELETE CASCADE,
        project_id TEXT NOT NULL,
        meaning_hash TEXT NOT NULL,
        PRIMARY KEY (trigger_id, project_id)
      );
      CREATE TABLE triggers_seen (
        kind TEXT NOT NULL,
        item_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        facts TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (kind, item_id)
      );
      CREATE INDEX triggers_seen_by_project ON triggers_seen (project_id);
      CREATE TABLE triggers_latches (
        trigger_id TEXT NOT NULL REFERENCES triggers_triggers (id) ON DELETE CASCADE,
        item_id TEXT NOT NULL,
        matched_since INTEGER NOT NULL,
        depth INTEGER NOT NULL DEFAULT 0,
        fired_at INTEGER,
        PRIMARY KEY (trigger_id, item_id)
      );
      CREATE INDEX triggers_latches_by_item ON triggers_latches (item_id);
      CREATE TABLE triggers_causes (
        item_kind TEXT NOT NULL,
        item_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        trigger_id TEXT NOT NULL,
        depth INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX triggers_causes_by_item ON triggers_causes (item_kind, item_id);
      CREATE TABLE triggers_runs (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        trigger_id TEXT NOT NULL REFERENCES triggers_triggers (id) ON DELETE CASCADE,
        project_id TEXT NOT NULL,
        at TEXT NOT NULL,
        item_kind TEXT NOT NULL,
        item_id TEXT NOT NULL,
        item_label TEXT NOT NULL,
        depth INTEGER NOT NULL DEFAULT 0,
        outcome TEXT NOT NULL,
        actions TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX triggers_runs_by_trigger ON triggers_runs (trigger_id, seq);
      CREATE INDEX triggers_runs_by_item ON triggers_runs (item_id, seq);
      CREATE TABLE triggers_pending (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL REFERENCES triggers_runs (id) ON DELETE CASCADE,
        action_index INTEGER NOT NULL,
        item_id TEXT NOT NULL,
        next_at INTEGER NOT NULL,
        tries INTEGER NOT NULL DEFAULT 0,
        reason TEXT NOT NULL
      );
      CREATE INDEX triggers_pending_by_run ON triggers_pending (run_id);
      CREATE TABLE triggers_notices (
        id TEXT PRIMARY KEY,
        trigger_id TEXT NOT NULL REFERENCES triggers_triggers (id) ON DELETE CASCADE,
        project_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        text TEXT NOT NULL,
        at TEXT NOT NULL,
        dismissed_at TEXT
      );
      CREATE TABLE triggers_usage (
        at INTEGER NOT NULL,
        trigger_id TEXT NOT NULL,
        runs INTEGER NOT NULL,
        actions INTEGER NOT NULL
      );`,
  },
  {
    id: "002-pending-definition",
    // The definition a waiting action's run began with: a retry goes on only with that one.
    sql: `ALTER TABLE triggers_pending ADD COLUMN def_hash TEXT;
      CREATE TABLE triggers_jobs (
        trigger_id TEXT NOT NULL REFERENCES triggers_triggers (id) ON DELETE CASCADE,
        item_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        started_at INTEGER NOT NULL
      );
      CREATE INDEX triggers_jobs_by_session ON triggers_jobs (session_id);`,
  },
  {
    id: "003-commands",
    // A script action's pinned command, by the action's stable id (spec 6).
    sql: `CREATE TABLE triggers_commands (
        trigger_id TEXT NOT NULL REFERENCES triggers_triggers (id) ON DELETE CASCADE,
        action_id TEXT NOT NULL,
        command TEXT NOT NULL,
        args TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        files TEXT NOT NULL,
        PRIMARY KEY (trigger_id, action_id)
      );`,
  },
];

const JOBS_KEPT_MS = 7 * 24 * 60 * 60_000;

/** A trigger as stored. */
export type Stored = {
  id: string;
  projectId: string | null;
  name: string;
  kind: Kind;
  conditions: Condition[];
  heldForMin: number;
  actions: Action[];
  /** The pinned command of each script action, by the action's id. */
  commands: Record<string, Pin>;
  state: State;
  pausedReason: string | null;
  approvedHash: string | null;
  approvedJson: string | null;
  approvedAt: string | null;
  maxPerHour: number;
  allowYoursAll: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedBy: "person" | "agent";
  updatedAt: string;
};

export type NewTrigger = Pick<
  Stored,
  | "projectId"
  | "name"
  | "kind"
  | "conditions"
  | "heldForMin"
  | "actions"
  | "maxPerHour"
  | "allowYoursAll"
  | "createdBy"
  | "updatedBy"
>;
/** What `update` may change: a camelCase key is its snake_case column. */
export type Patch = Partial<
  Pick<
    Stored,
    | "name"
    | "conditions"
    | "heldForMin"
    | "actions"
    | "state"
    | "pausedReason"
    | "approvedHash"
    | "approvedJson"
    | "approvedAt"
    | "maxPerHour"
    | "allowYoursAll"
    | "updatedBy"
  >
>;

/** A fact: its value, when it took it and the value before (absent: none yet). */
export type StoredFact = {
  value: string | number | null;
  since: number;
  previous?: string | number | null;
};
export type Seen = {
  projectId: string;
  facts: Record<string, StoredFact>;
  /** When the row was last written: a change, or a refresh while the item is still seen. */
  at?: number;
};
export type Latch = {
  triggerId: string;
  itemId: string;
  matchedSince: number;
  depth: number;
  firedAt: number | null;
};
export type Cause = { runId: string; triggerId: string; depth: number };
export type Pending = {
  id: number;
  runId: string;
  actionIndex: number;
  itemId: string;
  nextAt: number;
  tries: number;
  reason: string;
  /** The definition hash its run began with; null for a row made before it was kept. */
  defHash: string | null;
};

const TRIGGERS = `SELECT id, project_id AS projectId, name, kind, conditions, held_for_min AS heldForMin,
  actions, state, paused_reason AS pausedReason, approved_hash AS approvedHash,
  approved_json AS approvedJson, approved_at AS approvedAt, max_per_hour AS maxPerHour,
  allow_yours_all AS allowYoursAll, created_by AS createdBy, created_at AS createdAt,
  updated_by AS updatedBy, updated_at AS updatedAt FROM triggers_triggers`;
const RUNS = `SELECT id, trigger_id AS triggerId, project_id AS projectId, at, item_kind AS itemKind,
  item_id AS itemId, item_label AS itemLabel, depth, outcome, actions, note FROM triggers_runs`;
const NOTICES = `SELECT n.id, n.trigger_id AS triggerId, t.name AS triggerName, n.project_id AS projectId,
  n.run_id AS runId, n.text, n.at, n.dismissed_at IS NOT NULL AS dismissed
  FROM triggers_notices n JOIN triggers_triggers t ON t.id = n.trigger_id`;
const PENDING = `SELECT id, run_id AS runId, action_index AS actionIndex, item_id AS itemId,
  next_at AS nextAt, tries, reason, def_hash AS defHash FROM triggers_pending`;
const LATCHES = `SELECT trigger_id AS triggerId, item_id AS itemId, matched_since AS matchedSince,
  depth, fired_at AS firedAt FROM triggers_latches`;

type Row = Record<string, any>;
const trigger = (r: Row): Stored => ({
  ...(r as Stored),
  conditions: JSON.parse(r.conditions),
  actions: JSON.parse(r.actions),
  allowYoursAll: r.allowYoursAll === 1,
});
const runOf = (r: Row): Run => ({ ...(r as Run), actions: JSON.parse(r.actions) });
const noticeOf = (r: Row): Notice => ({ ...(r as Notice), dismissed: r.dismissed === 1 });
const snake = (key: string) => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

type Arg = string | number | null;
/** Undismissed notices a trigger keeps (the latest). */
const NOTICES_KEPT = 50;

export function createStore(db: DatabaseSync) {
  const one = (sql: string, ...a: Arg[]) => db.prepare(sql).get(...a) as Row | undefined;
  const all = (sql: string, ...a: Arg[]) => db.prepare(sql).all(...a) as Row[];
  const run = (sql: string, ...a: Arg[]) => db.prepare(sql).run(...a);

  /** A trigger with the pins of its script actions. */
  const load = (r: Row): Stored => {
    const commands: Record<string, Pin> = {};
    for (const c of all(
      "SELECT action_id AS id, command, args, fingerprint, files FROM triggers_commands WHERE trigger_id = ?",
      r.id,
    )) {
      commands[c.id] = {
        command: c.command,
        args: JSON.parse(c.args),
        fingerprint: c.fingerprint,
        files: JSON.parse(c.files),
      };
    }
    return { ...trigger(r), commands };
  };

  const store = {
    /** One transaction around synchronous work: all of it, or none. */
    tx<T>(work: () => T): T {
      db.exec("BEGIN");
      try {
        const result = work();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },

    // Triggers
    insert(t: NewTrigger, at: string): Stored {
      const id = randomUUID();
      run(
        `INSERT INTO triggers_triggers (id, project_id, name, kind, conditions, held_for_min, actions,
           max_per_hour, allow_yours_all, created_by, created_at, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        t.projectId,
        t.name,
        t.kind,
        JSON.stringify(t.conditions),
        t.heldForMin,
        JSON.stringify(t.actions),
        t.maxPerHour,
        t.allowYoursAll ? 1 : 0,
        t.createdBy,
        at,
        t.updatedBy,
        at,
      );
      return store.get(id)!;
    },
    get(id: string): Stored | undefined {
      const r = one(`${TRIGGERS} WHERE id = ?`, id);
      return r && load(r);
    },
    /** Every trigger, oldest first. */
    list: () => all(`${TRIGGERS} ORDER BY created_at, id`).map(load),
    onOfKind: (kind: Kind) => all(`${TRIGGERS} WHERE kind = ? AND state = 'on'`, kind).map(load),
    update(id: string, patch: Patch, at: string): Stored | undefined {
      const keys = Object.keys(patch) as (keyof Patch)[];
      const values = keys.map((k) => {
        const v = patch[k];
        if (k === "conditions" || k === "actions") return JSON.stringify(v);
        if (k === "allowYoursAll") return v ? 1 : 0;
        return (v ?? null) as Arg;
      });
      const sets = [...keys.map((k) => `${snake(k)} = ?`), "updated_at = ?"].join(", ");
      run(`UPDATE triggers_triggers SET ${sets} WHERE id = ?`, ...values, at, id);
      return store.get(id);
    },
    /** Pins (or re-pins) a script action's command. */
    setCommand(triggerId: string, actionId: string, pin: Pin) {
      run(
        `INSERT INTO triggers_commands (trigger_id, action_id, command, args, fingerprint, files)
         VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (trigger_id, action_id) DO UPDATE SET
           command = excluded.command, args = excluded.args, fingerprint = excluded.fingerprint,
           files = excluded.files`,
        triggerId,
        actionId,
        pin.command,
        JSON.stringify(pin.args),
        pin.fingerprint,
        JSON.stringify(pin.files),
      );
    },
    /** Keeps the pins of the script actions the trigger still has, and drops the rest. */
    keepCommands(triggerId: string, actionIds: readonly string[]) {
      for (const id of Object.keys(store.get(triggerId)?.commands ?? {})) {
        if (!actionIds.includes(id)) {
          run(
            "DELETE FROM triggers_commands WHERE trigger_id = ? AND action_id = ?",
            triggerId,
            id,
          );
        }
      }
    },
    /** Deletes a trigger with everything that hangs on it. */
    remove(id: string): boolean {
      run("DELETE FROM triggers_causes WHERE trigger_id = ?", id);
      run("DELETE FROM triggers_usage WHERE trigger_id = ?", id);
      return run("DELETE FROM triggers_triggers WHERE id = ?", id).changes > 0;
    },

    // What was approved, per project
    meaning: (triggerId: string, projectId: string) =>
      one(
        "SELECT meaning_hash AS hash FROM triggers_meaning WHERE trigger_id = ? AND project_id = ?",
        triggerId,
        projectId,
      )?.hash as string | undefined,
    meanings: (triggerId: string) =>
      Object.fromEntries(
        all(
          "SELECT project_id AS project, meaning_hash AS hash FROM triggers_meaning WHERE trigger_id = ?",
          triggerId,
        ).map((r) => [r.project as string, r.hash as string]),
      ),
    /** The approval's baseline: only switching on sets it afresh. */
    setMeanings(triggerId: string, hashes: Record<string, string>) {
      run("DELETE FROM triggers_meaning WHERE trigger_id = ?", triggerId);
      for (const [project, hash] of Object.entries(hashes)) {
        run(
          "INSERT INTO triggers_meaning (trigger_id, project_id, meaning_hash) VALUES (?, ?, ?)",
          triggerId,
          project,
          hash,
        );
      }
    },
    addMeaning(triggerId: string, projectId: string, hash: string) {
      run(
        `INSERT INTO triggers_meaning (trigger_id, project_id, meaning_hash) VALUES (?, ?, ?)
         ON CONFLICT (trigger_id, project_id) DO UPDATE SET meaning_hash = excluded.meaning_hash`,
        triggerId,
        projectId,
        hash,
      );
    },

    // Snapshots
    seen(kind: string, itemId: string): Seen | undefined {
      const r = one(
        "SELECT project_id AS projectId, facts, updated_at AS at FROM triggers_seen WHERE kind = ? AND item_id = ?",
        kind,
        itemId,
      );
      return r && { projectId: r.projectId, facts: JSON.parse(r.facts), at: r.at };
    },
    setSeen(kind: string, itemId: string, seen: Seen, now: number) {
      run(
        `INSERT INTO triggers_seen (kind, item_id, project_id, facts, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (kind, item_id) DO UPDATE SET project_id = excluded.project_id,
           facts = excluded.facts, updated_at = excluded.updated_at`,
        kind,
        itemId,
        seen.projectId,
        JSON.stringify(seen.facts),
        now,
      );
    },
    seenIn: (kind: string, projectId: string) =>
      all(
        "SELECT item_id AS id, updated_at AS at FROM triggers_seen WHERE kind = ? AND project_id = ?",
        kind,
        projectId,
      ).map((r) => ({ id: r.id as string, at: r.at as number })),
    /** Every snapshot of a kind (none is covered any more), with the latches that follow them. */
    forgetKind(kind: string) {
      run(
        "DELETE FROM triggers_latches WHERE item_id IN (SELECT item_id FROM triggers_seen WHERE kind = ?)",
        kind,
      );
      run("DELETE FROM triggers_seen WHERE kind = ?", kind);
    },
    forget(kind: string, itemId: string) {
      run("DELETE FROM triggers_seen WHERE kind = ? AND item_id = ?", kind, itemId);
      run("DELETE FROM triggers_latches WHERE item_id = ?", itemId);
    },
    /**
     * A removed project (spec 5): its own triggers go with their rows, and what
     * the others kept of it: latches (before the snapshots they follow), meanings,
     * waiting work and its causes. Returns the removed triggers' ids.
     */
    removeProject(projectId: string): string[] {
      return store.tx(() => {
        const gone = all("SELECT id FROM triggers_triggers WHERE project_id = ?", projectId).map(
          (r) => r.id as string,
        );
        for (const id of gone) store.remove(id);
        const items = "SELECT item_id FROM triggers_seen WHERE project_id = ?";
        run(`DELETE FROM triggers_latches WHERE item_id IN (${items})`, projectId);
        run(`DELETE FROM triggers_causes WHERE item_id IN (${items})`, projectId);
        run("DELETE FROM triggers_meaning WHERE project_id = ?", projectId);
        run(
          "DELETE FROM triggers_pending WHERE run_id IN (SELECT id FROM triggers_runs WHERE project_id = ?)",
          projectId,
        );
        run(
          `UPDATE triggers_runs SET outcome = 'skipped', note = 'the project was removed'
            WHERE project_id = ? AND outcome IN ('pending', 'limited')`,
          projectId,
        );
        run("DELETE FROM triggers_seen WHERE project_id = ?", projectId);
        return gone;
      });
    },

    // Latches
    latch(triggerId: string, itemId: string): Latch | undefined {
      return one(`${LATCHES} WHERE trigger_id = ? AND item_id = ?`, triggerId, itemId) as
        | Latch
        | undefined;
    },
    setLatch(l: Latch) {
      run(
        `INSERT INTO triggers_latches (trigger_id, item_id, matched_since, depth, fired_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (trigger_id, item_id) DO UPDATE SET matched_since = excluded.matched_since,
           depth = excluded.depth, fired_at = excluded.fired_at`,
        l.triggerId,
        l.itemId,
        l.matchedSince,
        l.depth,
        l.firedAt,
      );
    },
    clearLatch(triggerId: string, itemId: string) {
      run("DELETE FROM triggers_latches WHERE trigger_id = ? AND item_id = ?", triggerId, itemId);
    },
    latchesOf: (triggerId: string) =>
      (
        one("SELECT COUNT(*) AS n FROM triggers_latches WHERE trigger_id = ?", triggerId) as {
          n: number;
        }
      ).n,
    /** Unfired latches of triggers that are on, with the due time each waits for. */
    unfired: () =>
      all(
        `SELECT l.trigger_id AS triggerId, l.item_id AS itemId,
                l.matched_since + t.held_for_min * 60000 AS dueAt
           FROM triggers_latches l JOIN triggers_triggers t ON t.id = l.trigger_id
          WHERE l.fired_at IS NULL AND t.state = 'on'`,
      ) as { triggerId: string; itemId: string; dueAt: number }[],

    // Causes (spec 8)
    addCause(kind: string, itemId: string, cause: Cause, expiresAt: number) {
      run(
        `INSERT INTO triggers_causes (item_kind, item_id, run_id, trigger_id, depth, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        kind,
        itemId,
        cause.runId,
        cause.triggerId,
        cause.depth,
        expiresAt,
      );
    },
    /** The rows still alive for an item, which an evaluation takes out (the expired ones too). */
    consumeCauses(kind: string, itemId: string, now: number): Cause[] {
      const rows = all(
        `SELECT run_id AS runId, trigger_id AS triggerId, depth, expires_at AS expiresAt
           FROM triggers_causes WHERE item_kind = ? AND item_id = ?`,
        kind,
        itemId,
      );
      if (rows.length > 0) {
        run("DELETE FROM triggers_causes WHERE item_kind = ? AND item_id = ?", kind, itemId);
      }
      return rows.filter((r) => r.expiresAt > now) as Cause[];
    },
    sweepCauses: (now: number) => run("DELETE FROM triggers_causes WHERE expires_at <= ?", now),

    // Runs
    addRun(
      r: Omit<Run, "id" | "outcome" | "actions" | "note"> &
        Partial<Pick<Run, "outcome" | "actions" | "note">>,
    ): Run {
      const id = randomUUID();
      run(
        `INSERT INTO triggers_runs (id, trigger_id, project_id, at, item_kind, item_id, item_label,
           depth, outcome, actions, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        r.triggerId,
        r.projectId,
        r.at,
        r.itemKind,
        r.itemId,
        r.itemLabel,
        r.depth,
        r.outcome ?? "pending",
        JSON.stringify(r.actions ?? []),
        r.note ?? "",
      );
      // A trigger keeps its latest runs, but never one with work still waiting.
      run(
        `DELETE FROM triggers_runs WHERE trigger_id = ?
           AND seq <= (SELECT seq FROM triggers_runs WHERE trigger_id = ? ORDER BY seq DESC LIMIT 1 OFFSET ?)
           AND id NOT IN (SELECT run_id FROM triggers_pending)`,
        r.triggerId,
        r.triggerId,
        RUNS_KEPT,
      );
      return store.run(id)!;
    },
    run(id: string): Run | undefined {
      const r = one(`${RUNS} WHERE id = ?`, id);
      return r && runOf(r);
    },
    setRun(id: string, patch: { outcome?: RunOutcome; actions?: ActionResult[]; note?: string }) {
      const old = store.run(id);
      if (!old) return undefined;
      run(
        "UPDATE triggers_runs SET outcome = ?, actions = ?, note = ? WHERE id = ?",
        patch.outcome ?? old.outcome,
        JSON.stringify(patch.actions ?? old.actions),
        patch.note ?? old.note,
        id,
      );
      return store.run(id);
    },
    lastRun(triggerId: string): Run | undefined {
      const r = one(`${RUNS} WHERE trigger_id = ? ORDER BY seq DESC LIMIT 1`, triggerId);
      return r && runOf(r);
    },
    runs: (triggerId: string, limit: number) =>
      all(`${RUNS} WHERE trigger_id = ? ORDER BY seq DESC LIMIT ?`, triggerId, limit).map(runOf),
    /** The runs that touched one item (a session also when a ticket's run stopped it), in a project or any, latest first. */
    runsOfItem: (projectId: string | null, itemId: string, limit: number) =>
      all(
        `${RUNS} WHERE (? IS NULL OR project_id = ?)
           AND (item_id = ? OR EXISTS (
                 SELECT 1 FROM json_each(actions) a, json_each(a.value, '$.sessionIds') s
                  WHERE s.value = ?))
          ORDER BY seq DESC LIMIT ?`,
        projectId,
        projectId,
        itemId,
        itemId,
        limit,
      ).map(runOf),
    /** The sessions a trigger started with startSession, with the item each was for (kept 7 days). */
    jobsOf: (triggerId: string) =>
      all(
        "SELECT item_id AS itemId, session_id AS sessionId FROM triggers_jobs WHERE trigger_id = ?",
        triggerId,
      ) as {
        itemId: string;
        sessionId: string;
      }[],
    /** Whether any trigger started this session: never an item of a session trigger. */
    isJob: (sessionId: string) =>
      one("SELECT 1 AS yes FROM triggers_jobs WHERE session_id = ?", sessionId) !== undefined,
    addJob(triggerId: string, itemId: string, sessionId: string, now: number) {
      run("DELETE FROM triggers_jobs WHERE started_at < ?", now - JOBS_KEPT_MS);
      run(
        "INSERT INTO triggers_jobs (trigger_id, item_id, session_id, started_at) VALUES (?, ?, ?, ?)",
        triggerId,
        itemId,
        sessionId,
        now,
      );
    },
    /** A project's latest runs across its triggers, latest first. */
    runsOfProject: (projectId: string, limit: number) =>
      all(`${RUNS} WHERE project_id = ? ORDER BY seq DESC LIMIT ?`, projectId, limit).map(runOf),
    /** Runs left "pending" with nothing waiting for them: cut off when dev-hub stopped. */
    skipOrphans(): void {
      run(
        `UPDATE triggers_runs SET outcome = 'skipped', note = 'dev-hub stopped'
          WHERE outcome IN ('pending', 'waiting') AND id NOT IN (SELECT run_id FROM triggers_pending)`,
      );
    },
    /** The outcomes of a trigger's latest finished runs, latest first. */
    recentOutcomes: (triggerId: string, n: number) =>
      all(
        "SELECT outcome FROM triggers_runs WHERE trigger_id = ? AND outcome NOT IN ('pending', 'limited') ORDER BY seq DESC LIMIT ?",
        triggerId,
        n,
      ).map((r) => r.outcome as RunOutcome),

    // Waiting work: an action waiting for a retry, or a whole run `limited`
    addPending(p: Omit<Pending, "id">) {
      run(
        "INSERT INTO triggers_pending (run_id, action_index, item_id, next_at, tries, reason, def_hash) VALUES (?, ?, ?, ?, ?, ?, ?)",
        p.runId,
        p.actionIndex,
        p.itemId,
        p.nextAt,
        p.tries,
        p.reason,
        p.defHash,
      );
    },
    pendingDue: (now: number) => all(`${PENDING} WHERE next_at <= ? ORDER BY id`, now) as Pending[],
    pendingById: (id: number) => one(`${PENDING} WHERE id = ?`, id) as Pending | undefined,
    pendingOf: (triggerId: string) =>
      all(
        `${PENDING} WHERE run_id IN (SELECT id FROM triggers_runs WHERE trigger_id = ?)`,
        triggerId,
      ) as Pending[],
    nextPending: () =>
      one(
        `SELECT MIN(next_at) AS at FROM triggers_pending p WHERE NOT (p.reason LIKE 'limited%'
           AND EXISTS (SELECT 1 FROM triggers_pending q WHERE q.reason = 'limited-total' AND q.id < p.id))`,
      )?.at as number | null | undefined,
    /** Whether a run of this trigger, or any held by the total limit, waits ahead (first in, first out). */
    limitedAhead: (triggerId: string) =>
      one(
        `SELECT 1 AS yes FROM triggers_pending p WHERE p.reason = 'limited-total'
            OR (p.reason = 'limited' AND p.run_id IN (SELECT id FROM triggers_runs WHERE trigger_id = ?))
          LIMIT 1`,
        triggerId,
      ) !== undefined,
    /** Whether a run held by the total limit stands ahead of this row (first in, first out). */
    totalBefore: (id: number) =>
      one("SELECT 1 AS yes FROM triggers_pending WHERE reason = 'limited-total' AND id < ?", id) !==
      undefined,
    setPending(id: number, patch: { nextAt?: number; tries?: number; reason?: string }) {
      const p = store.pendingById(id);
      if (!p) return;
      run(
        "UPDATE triggers_pending SET next_at = ?, tries = ?, reason = ? WHERE id = ?",
        patch.nextAt ?? p.nextAt,
        patch.tries ?? p.tries,
        patch.reason ?? p.reason,
        id,
      );
    },
    /** A job slot freed: the actions waiting for one are due now. Returns how many. */
    wakeSlots: (now: number) =>
      Number(
        run(
          "UPDATE triggers_pending SET next_at = ? WHERE reason LIKE ? AND next_at > ?",
          now,
          `%${SLOTS_NOTE}`,
          now,
        ).changes,
      ),
    removePending: (id: number) => run("DELETE FROM triggers_pending WHERE id = ?", id),

    // Pacing's rolling hour
    addUsage(at: number, triggerId: string, runs: number, actions: number) {
      run(
        "INSERT INTO triggers_usage (at, trigger_id, runs, actions) VALUES (?, ?, ?, ?)",
        at,
        triggerId,
        runs,
        actions,
      );
    },
    usage(since: number) {
      run("DELETE FROM triggers_usage WHERE at <= ?", since);
      return all(
        "SELECT at, trigger_id AS triggerId, runs, actions FROM triggers_usage ORDER BY at",
      ) as { at: number; triggerId: string; runs: number; actions: number }[];
    },

    // Notices
    addNotice(
      n: { triggerId: string; projectId: string; runId: string; text: string },
      at: string,
    ): Notice {
      const id = randomUUID();
      run(
        "INSERT INTO triggers_notices (id, trigger_id, project_id, run_id, text, at) VALUES (?, ?, ?, ?, ?, ?)",
        id,
        n.triggerId,
        n.projectId,
        n.runId,
        n.text,
        at,
      );
      // A trigger keeps its latest undismissed notices; dismissed ones older than a month go.
      run(
        `DELETE FROM triggers_notices WHERE trigger_id = ? AND dismissed_at IS NULL AND rowid NOT IN (
           SELECT rowid FROM triggers_notices WHERE trigger_id = ? AND dismissed_at IS NULL
            ORDER BY rowid DESC LIMIT ?)`,
        n.triggerId,
        n.triggerId,
        NOTICES_KEPT,
      );
      run(
        "DELETE FROM triggers_notices WHERE dismissed_at IS NOT NULL AND dismissed_at < ?",
        new Date(Date.parse(at) - 30 * 86_400_000).toISOString(),
      );
      return store.notice(id)!;
    },
    notice(id: string): Notice | undefined {
      const r = one(`${NOTICES} WHERE n.id = ?`, id);
      return r && noticeOf(r);
    },
    /** Notices not yet dismissed, oldest first. */
    notices: () => all(`${NOTICES} WHERE n.dismissed_at IS NULL ORDER BY n.rowid`).map(noticeOf),
    dismiss: (id: string, at: string) =>
      run(
        "UPDATE triggers_notices SET dismissed_at = ? WHERE id = ? AND dismissed_at IS NULL",
        at,
        id,
      ).changes > 0,
    dismissAllOf: (triggerId: string, at: string) =>
      Number(
        run(
          "UPDATE triggers_notices SET dismissed_at = ? WHERE trigger_id = ? AND dismissed_at IS NULL",
          at,
          triggerId,
        ).changes,
      ),
  };
  return store;
}

export type Store = ReturnType<typeof createStore>;
