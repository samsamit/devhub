// The index (pr-state.md 6.1): per watched repo a light copy of every PR, and checks and
// review for the PRs something matches. dev-hub's own data, in its `pulls_` tables.

import type { DatabaseSync } from "@dev-hub/core";
import type { Detail, LightPr } from "./queries.ts";

export const migrations = [
  {
    id: "001-create-index",
    sql: `CREATE TABLE pulls_repos (
      repo TEXT PRIMARY KEY,
      cursor TEXT,
      fill_after TEXT,
      filled INTEGER NOT NULL DEFAULT 0,
      default_branch TEXT
    );
    CREATE TABLE pulls_prs (
      repo TEXT NOT NULL,
      number INTEGER NOT NULL,
      node_id TEXT NOT NULL,
      title TEXT NOT NULL,
      url TEXT NOT NULL,
      state TEXT NOT NULL,
      draft INTEGER NOT NULL,
      head TEXT NOT NULL,
      cross_repo INTEGER NOT NULL,
      updated_at TEXT NOT NULL,
      merged_at TEXT,
      closed_at TEXT,
      detail TEXT,
      PRIMARY KEY (repo, number)
    );
    CREATE INDEX pulls_prs_head ON pulls_prs (repo, head);`,
  },
  {
    // Who must act (pr-attention.md 1.1): the viewer's PR, a review asked of the viewer.
    id: "002-viewer-flags",
    sql: `ALTER TABLE pulls_prs ADD COLUMN mine INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE pulls_prs ADD COLUMN asked INTEGER NOT NULL DEFAULT 0;`,
  },
  {
    // A ticket made from a PR (pulls.makeTicket) shows it (pr-attention.md 4).
    id: "003-links",
    sql: `CREATE TABLE pulls_links (
      ticket_id TEXT NOT NULL,
      repo TEXT NOT NULL,
      number INTEGER NOT NULL,
      PRIMARY KEY (ticket_id, repo, number)
    );`,
  },
  {
    // Who opened a PR and its base, for the cards (T-48); filled as the poll reads each PR.
    id: "004-author-base",
    sql: `ALTER TABLE pulls_prs ADD COLUMN author TEXT;
    ALTER TABLE pulls_prs ADD COLUMN base TEXT;`,
  },
  {
    // The sessions pulls.startSession started, each on its PR (pr-session.md 5).
    id: "005-sessions",
    sql: `CREATE TABLE pulls_sessions (
      session_id TEXT PRIMARY KEY,
      repo TEXT NOT NULL,
      number INTEGER NOT NULL,
      commit_sha TEXT NOT NULL,
      started_at TEXT NOT NULL
    );`,
  },
];

/**
 * A stored PR: its light fields, once read its detail, and the viewer's flags (pr-attention.md
 * 1.1): `mine`, opened by gh's account; `asked`, a review asked of it or a team it's in.
 */
export type StoredPr = Omit<LightPr, "base"> & {
  repo: string;
  /** Null for a PR not read since the column came (T-48). */
  base: string | null;
  detail: Detail | null;
  mine: boolean;
  asked: boolean;
};

/** A session started on a PR: the head commit then, and when. */
export type StartedOn = { repo: string; number: number; commit: string; startedAt: string };

/** Where a repo's polling stands: the newest update seen, and the first fill's progress. */
export type RepoRow = {
  cursor: string | null;
  fillAfter: string | null;
  filled: boolean;
  defaultBranch: string | null;
};

type PrRow = {
  repo: string;
  number: number;
  node_id: string;
  title: string;
  url: string;
  state: LightPr["state"];
  draft: number;
  head: string;
  base: string | null;
  author: string | null;
  cross_repo: number;
  updated_at: string;
  merged_at: string | null;
  closed_at: string | null;
  detail: string | null;
  mine: number;
  asked: number;
};

const fromRow = (row: PrRow): StoredPr => ({
  repo: row.repo,
  nodeId: row.node_id,
  number: row.number,
  title: row.title,
  url: row.url,
  state: row.state,
  draft: row.draft === 1,
  head: row.head,
  base: row.base,
  author: row.author,
  cross: row.cross_repo === 1,
  updatedAt: row.updated_at,
  mergedAt: row.merged_at,
  closedAt: row.closed_at,
  detail: row.detail ? (JSON.parse(row.detail) as Detail) : null,
  mine: row.mine === 1,
  asked: row.asked === 1,
});

export function createStore(db: DatabaseSync) {
  return {
    repo(repo: string): RepoRow {
      const row = db.prepare("SELECT * FROM pulls_repos WHERE repo = ?").get(repo) as
        | {
            cursor: string | null;
            fill_after: string | null;
            filled: number;
            default_branch: string | null;
          }
        | undefined;
      return {
        cursor: row?.cursor ?? null,
        fillAfter: row?.fill_after ?? null,
        filled: row?.filled === 1,
        defaultBranch: row?.default_branch ?? null,
      };
    },

    saveRepo(repo: string, row: RepoRow): void {
      db.prepare(
        `INSERT INTO pulls_repos (repo, cursor, fill_after, filled, default_branch) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (repo) DO UPDATE SET cursor = excluded.cursor, fill_after = excluded.fill_after,
           filled = excluded.filled, default_branch = excluded.default_branch`,
      ).run(repo, row.cursor, row.fillAfter, row.filled ? 1 : 0, row.defaultBranch);
    },

    /** Every PR of a repo. */
    prs(repo: string): StoredPr[] {
      return (db.prepare("SELECT * FROM pulls_prs WHERE repo = ?").all(repo) as PrRow[]).map(
        fromRow,
      );
    },

    /** Stores the light fields, keeping the detail; gives the stored PR. */
    saveLight(repo: string, pr: LightPr): void {
      db.prepare(
        `INSERT INTO pulls_prs (repo, number, node_id, title, url, state, draft, head, cross_repo,
           updated_at, merged_at, closed_at, base, author)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (repo, number) DO UPDATE SET node_id = excluded.node_id, title = excluded.title,
           url = excluded.url, state = excluded.state, draft = excluded.draft, head = excluded.head,
           cross_repo = excluded.cross_repo, updated_at = excluded.updated_at,
           merged_at = excluded.merged_at, closed_at = excluded.closed_at,
           base = excluded.base, author = excluded.author`,
      ).run(
        repo,
        pr.number,
        pr.nodeId,
        pr.title,
        pr.url,
        pr.state,
        pr.draft ? 1 : 0,
        pr.head,
        pr.cross ? 1 : 0,
        pr.updatedAt,
        pr.mergedAt,
        pr.closedAt,
        pr.base,
        pr.author,
      );
    },

    /** Forgets a PR GitHub no longer has. */
    remove(repo: string, number: number): void {
      db.prepare("DELETE FROM pulls_prs WHERE repo = ? AND number = ?").run(repo, number);
    },

    /** Every link of a ticket to a PR (pulls.makeTicket). */
    links(): { ticketId: string; repo: string; number: number }[] {
      return (
        db.prepare("SELECT ticket_id, repo, number FROM pulls_links").all() as {
          ticket_id: string;
          repo: string;
          number: number;
        }[]
      ).map((r) => ({ ticketId: r.ticket_id, repo: r.repo, number: r.number }));
    },

    link(ticketId: string, repo: string, number: number): void {
      db.prepare(
        "INSERT OR IGNORE INTO pulls_links (ticket_id, repo, number) VALUES (?, ?, ?)",
      ).run(ticketId, repo, number);
    },

    /** A removed ticket's links go with it. */
    unlink(ticketId: string): void {
      db.prepare("DELETE FROM pulls_links WHERE ticket_id = ?").run(ticketId);
    },

    /** Every session started on a PR, by its id. */
    sessions(): Map<string, StartedOn> {
      const rows = db.prepare("SELECT * FROM pulls_sessions").all() as {
        session_id: string;
        repo: string;
        number: number;
        commit_sha: string;
        started_at: string;
      }[];
      return new Map(
        rows.map((r) => [
          r.session_id,
          { repo: r.repo, number: r.number, commit: r.commit_sha, startedAt: r.started_at },
        ]),
      );
    },

    addSession(sessionId: string, on: StartedOn): void {
      db.prepare(
        `INSERT INTO pulls_sessions (session_id, repo, number, commit_sha, started_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(sessionId, on.repo, on.number, on.commit, on.startedAt);
    },

    removeSession(sessionId: string): void {
      db.prepare("DELETE FROM pulls_sessions WHERE session_id = ?").run(sessionId);
    },

    /** The viewer's searches answered: these PRs are flagged, every other PR of the repo not. */
    saveViewer(repo: string, mine: readonly number[], asked: readonly number[]): void {
      db.prepare(
        `UPDATE pulls_prs SET mine = number IN (SELECT value FROM json_each(?)),
           asked = number IN (SELECT value FROM json_each(?)) WHERE repo = ?`,
      ).run(JSON.stringify(mine), JSON.stringify(asked), repo);
    },

    saveDetail(repo: string, number: number, detail: Detail): void {
      db.prepare("UPDATE pulls_prs SET detail = ? WHERE repo = ? AND number = ?").run(
        JSON.stringify(detail),
        repo,
        number,
      );
    },
  };
}

export type Store = ReturnType<typeof createStore>;
