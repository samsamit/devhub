// The proposals table (settings_proposals) behind one small API. A proposal is
// a row and nothing else: no setting changes until the person approves it.

import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "@dev-hub/core";
import type { Call, Proposal, Result, Shown, Status } from "./contract.ts";

export const migrations = [
  {
    id: "001-create-proposals",
    sql: `CREATE TABLE settings_proposals (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      calls TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL,
      revision INTEGER NOT NULL,
      hash TEXT NOT NULL,
      shown TEXT NOT NULL,
      settings TEXT NOT NULL,
      proposed_by TEXT NOT NULL,
      proposer_session TEXT,
      proposer_title TEXT,
      decline_reason TEXT,
      superseded_by TEXT,
      results TEXT,
      stale TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      decided_at TEXT
    );
    CREATE INDEX settings_proposals_project ON settings_proposals (project_id, created_at);
    CREATE INDEX settings_proposals_status ON settings_proposals (status, expires_at);`,
  },
];

type Row = {
  id: string;
  project_id: string;
  calls: string;
  reason: string;
  status: string;
  revision: number;
  hash: string;
  shown: string;
  settings: string;
  proposed_by: string;
  proposer_session: string | null;
  proposer_title: string | null;
  decline_reason: string | null;
  superseded_by: string | null;
  results: string | null;
  stale: string | null;
  created_at: string;
  updated_at: string;
  expires_at: string;
  decided_at: string | null;
};

const proposalOf = (r: Row): Proposal => ({
  id: r.id,
  projectId: r.project_id,
  calls: JSON.parse(r.calls) as Call[],
  reason: r.reason,
  status: r.status as Status,
  revision: r.revision,
  hash: r.hash,
  shown: JSON.parse(r.shown) as Shown[],
  proposedBy: r.proposed_by as Proposal["proposedBy"],
  proposerSession: r.proposer_session,
  proposerTitle: r.proposer_title,
  stale: r.stale,
  declineReason: r.decline_reason,
  supersededBy: r.superseded_by,
  results: r.results === null ? null : (JSON.parse(r.results) as Result[]),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  expiresAt: r.expires_at,
  decidedAt: r.decided_at,
});

export type NewProposal = {
  projectId: string;
  calls: Call[];
  reason: string;
  shown: Shown[];
  settings: string[];
  proposedBy: Proposal["proposedBy"];
  proposerSession: string | null;
  proposerTitle: string | null;
  at: string;
  expiresAt: string;
};

export type SettingsStore = ReturnType<typeof createSettingsStore>;

export function createSettingsStore(db: DatabaseSync) {
  const get = (id: string): Proposal | null => {
    const row = db.prepare("SELECT * FROM settings_proposals WHERE id = ?").get(id) as
      | Row
      | undefined;
    return row ? proposalOf(row) : null;
  };
  /**
   * Sets fields of a waiting proposal, only while it is still at `at` (its
   * revision and hash) when given; null when it no longer waits there.
   */
  const setWaiting = (
    id: string,
    sets: Record<string, unknown>,
    at?: { revision: number; hash?: string },
  ): Proposal | null => {
    const keys = Object.keys(sets);
    const where = [
      "id = ?",
      "status = 'waiting'",
      ...(at ? ["revision = ?"] : []),
      ...(at?.hash !== undefined ? ["hash = ?"] : []),
    ];
    const args = [id, ...(at ? [at.revision] : []), ...(at?.hash !== undefined ? [at.hash] : [])];
    const changed = db
      .prepare(
        `UPDATE settings_proposals SET ${keys.map((k) => `${k} = ?`).join(", ")}
         WHERE ${where.join(" AND ")}`,
      )
      .run(...(Object.values(sets) as (string | number | null)[]), ...args);
    return changed.changes > 0 ? get(id) : null;
  };
  return {
    get,
    tx<T>(run: () => T): T {
      db.exec("BEGIN");
      try {
        const out = run();
        db.exec("COMMIT");
        return out;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    /** Stores a proposal, waiting at revision 1; `hash` is computed from it by `hashOf`. */
    add(p: NewProposal, hashOf: (id: string, revision: number) => string): Proposal {
      const id = randomUUID();
      db.prepare(
        `INSERT INTO settings_proposals (id, project_id, calls, reason, status, revision, hash,
           shown, settings, proposed_by, proposer_session, proposer_title, created_at,
           updated_at, expires_at)
         VALUES (?, ?, ?, ?, 'waiting', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        p.projectId,
        JSON.stringify(p.calls),
        p.reason,
        hashOf(id, 1),
        JSON.stringify(p.shown),
        JSON.stringify(p.settings),
        p.proposedBy,
        p.proposerSession,
        p.proposerTitle,
        p.at,
        p.at,
        p.expiresAt,
      );
      return get(id)!;
    },
    list(filter: { projectId?: string; status?: Status }): Proposal[] {
      const where: string[] = [];
      const args: string[] = [];
      if (filter.projectId !== undefined) {
        where.push("project_id = ?");
        args.push(filter.projectId);
      }
      if (filter.status !== undefined) {
        where.push("status = ?");
        args.push(filter.status);
      }
      const rows = db
        .prepare(
          `SELECT * FROM settings_proposals ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
           ORDER BY created_at DESC, id`,
        )
        .all(...args) as Row[];
      return rows.map(proposalOf);
    },
    /** The settings each waiting proposal touches, by id. */
    waitingSettings(): { id: string; settings: string[] }[] {
      const rows = db
        .prepare("SELECT id, settings FROM settings_proposals WHERE status = 'waiting'")
        .all() as { id: string; settings: string }[];
      return rows.map((r) => ({ id: r.id, settings: JSON.parse(r.settings) as string[] }));
    },
    /** Waiting proposals of one proposer: a session, or (null) agents outside sessions, or the person. */
    waitingBy(proposedBy: Proposal["proposedBy"], session: string | null): number {
      const row = db
        .prepare(
          `SELECT COUNT(*) AS n FROM settings_proposals
           WHERE status = 'waiting' AND proposed_by = ? AND proposer_session IS ?`,
        )
        .get(proposedBy, session) as { n: number };
      return row.n;
    },
    /** Waiting proposals whose time is up at `at`. */
    due(at: string): string[] {
      const rows = db
        .prepare("SELECT id FROM settings_proposals WHERE status = 'waiting' AND expires_at <= ?")
        .all(at) as { id: string }[];
      return rows.map((r) => r.id);
    },
    /** The next revision, only while it still waits at the one before. */
    revise(
      id: string,
      next: { calls: Call[]; reason: string; shown: Shown[]; settings: string[]; revision: number },
      hash: string,
      at: string,
    ): Proposal | null {
      return setWaiting(
        id,
        {
          calls: JSON.stringify(next.calls),
          reason: next.reason,
          shown: JSON.stringify(next.shown),
          settings: JSON.stringify(next.settings),
          revision: next.revision,
          hash,
          stale: null,
          updated_at: at,
        },
        { revision: next.revision - 1 },
      );
    },
    /** Marks it unapprovable until its agent revises it (same revision and hash only). */
    markStale(id: string, at: { revision: number; hash: string }, why: string, when: string) {
      return setWaiting(id, { stale: why, updated_at: when }, at);
    },
    /** What the person is shown now, when only current values moved (same revision). */
    reshow(
      id: string,
      at: { revision: number; hash: string },
      shown: Shown[],
      hash: string,
      when: string,
    ) {
      return setWaiting(id, { shown: JSON.stringify(shown), hash, updated_at: when }, at);
    },
    /** Moves a waiting proposal to a final state; with `expect`, only at that revision and hash. */
    decide(
      id: string,
      status: Exclude<Status, "waiting">,
      at: string,
      extra: {
        declineReason?: string | null;
        supersededBy?: string;
        results?: Result[];
        expect?: { revision: number; hash: string };
      } = {},
    ): Proposal | null {
      return setWaiting(
        id,
        {
          status,
          updated_at: at,
          decided_at: at,
          ...(extra.declineReason !== undefined ? { decline_reason: extra.declineReason } : {}),
          ...(extra.supersededBy !== undefined ? { superseded_by: extra.supersededBy } : {}),
          ...(extra.results !== undefined ? { results: JSON.stringify(extra.results) } : {}),
        },
        extra.expect,
      );
    },
  };
}
