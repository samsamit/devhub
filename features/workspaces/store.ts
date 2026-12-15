// The setting and the workspaces, in workspaces' own `workspaces_` tables.

import type { DatabaseSync } from "@dev-hub/core";
import {
  DEFAULT_WORKTREE,
  type Ask,
  type Checkout,
  type Command,
  type Kind,
  type Workspace,
  type Worktree,
} from "./contract.ts";

export const migrations = [
  {
    id: "001-create",
    sql: `CREATE TABLE workspaces_settings (
      project_id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      worktree TEXT NOT NULL,
      custom TEXT,
      pins TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    );
    CREATE TABLE workspaces_workspaces (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      ticket_id TEXT NOT NULL,
      ticket_key TEXT NOT NULL,
      kind TEXT NOT NULL,
      path TEXT NOT NULL,
      branch TEXT,
      base TEXT,
      start_commit TEXT,
      setup_done INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      UNIQUE (project_id, ticket_id)
    );`,
  },
  {
    // Commits checked out for reading, and the sessions that read each (pr-session.md 2).
    id: "002-checkouts",
    sql: `CREATE TABLE workspaces_checkouts (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      label TEXT NOT NULL,
      path TEXT NOT NULL UNIQUE,
      commit_sha TEXT NOT NULL,
      created_at TEXT NOT NULL,
      ready INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE workspaces_checkout_sessions (
      checkout_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      PRIMARY KEY (checkout_id, session_id)
    );`,
  },
  {
    // A removal waiting for the person because uncommitted changes block it (workspace-cleanup-ask.md 2.1).
    id: "003-asks",
    sql: `CREATE TABLE workspaces_asks (
      workspace_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      ticket_id TEXT NOT NULL,
      ticket_key TEXT NOT NULL,
      path TEXT NOT NULL,
      branch TEXT,
      kind TEXT NOT NULL,
      files TEXT NOT NULL,
      count INTEGER NOT NULL,
      fingerprint TEXT NOT NULL,
      asked_by TEXT NOT NULL,
      require_merged INTEGER NOT NULL,
      force_supported INTEGER NOT NULL,
      asked_at TEXT NOT NULL,
      kept TEXT
    );`,
  },
];

/** The SHA-256 each command had when the person set it (workspaces.md 3.3). */
export type Pins = { setup?: string; custom?: string };

export type StoredSetting = {
  kind: Kind;
  worktree: Worktree;
  custom: Command | null;
  pins: Pins;
};

type SettingRow = { kind: string; worktree: string; custom: string | null; pins: string };
type WorkspaceRow = {
  id: string;
  project_id: string;
  ticket_id: string;
  ticket_key: string;
  kind: "worktree" | "custom";
  path: string;
  branch: string | null;
  base: string | null;
  start_commit: string | null;
  setup_done: number;
  created_at: string;
};

/** A stored workspace: what the verbs show, plus what only workspaces reads. */
export type StoredWorkspace = Workspace & { setupDone: boolean; startCommit: string | null };

type CheckoutRow = {
  id: string;
  project_id: string;
  label: string;
  path: string;
  commit_sha: string;
  created_at: string;
};

type AskRow = {
  workspace_id: string;
  project_id: string;
  ticket_id: string;
  ticket_key: string;
  path: string;
  branch: string | null;
  kind: "worktree" | "custom";
  files: string;
  count: number;
  fingerprint: string;
  asked_by: string;
  require_merged: number;
  force_supported: number;
  asked_at: string;
  kept: string | null;
};

const toAsk = (r: AskRow): Ask & { kept: string | null } => ({
  workspaceId: r.workspace_id,
  projectId: r.project_id,
  ticketId: r.ticket_id,
  ticketKey: r.ticket_key,
  path: r.path,
  branch: r.branch,
  kind: r.kind,
  files: JSON.parse(r.files) as Ask["files"],
  count: r.count,
  fingerprint: r.fingerprint,
  askedBy: r.asked_by,
  requireMerged: r.require_merged === 1,
  forceSupported: r.force_supported === 1,
  askedAt: r.asked_at,
  kept: r.kept,
});

const toCheckout = (r: CheckoutRow): Checkout => ({
  id: r.id,
  projectId: r.project_id,
  label: r.label,
  path: r.path,
  commit: r.commit_sha,
  createdAt: r.created_at,
});

const fromRow = (r: WorkspaceRow): StoredWorkspace => ({
  id: r.id,
  projectId: r.project_id,
  ticketId: r.ticket_id,
  ticketKey: r.ticket_key,
  kind: r.kind,
  path: r.path,
  branch: r.branch,
  base: r.base,
  createdAt: r.created_at,
  setupDone: r.setup_done === 1,
  startCommit: r.start_commit,
});

export function createWorkspacesStore(db: DatabaseSync) {
  return {
    /** The project's setting; `none` with the defaults when it has none. */
    setting(projectId: string): StoredSetting {
      const row = db
        .prepare(
          "SELECT kind, worktree, custom, pins FROM workspaces_settings WHERE project_id = ?",
        )
        .get(projectId) as SettingRow | undefined;
      if (!row) return { kind: "none", worktree: DEFAULT_WORKTREE, custom: null, pins: {} };
      return {
        kind: row.kind as Kind,
        worktree: { ...DEFAULT_WORKTREE, ...(JSON.parse(row.worktree) as Partial<Worktree>) },
        custom: row.custom ? (JSON.parse(row.custom) as Command) : null,
        pins: JSON.parse(row.pins) as Pins,
      };
    },

    setSetting(projectId: string, s: StoredSetting, at: string): void {
      db.prepare(
        `INSERT INTO workspaces_settings (project_id, kind, worktree, custom, pins, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (project_id) DO UPDATE SET kind = excluded.kind,
           worktree = excluded.worktree, custom = excluded.custom, pins = excluded.pins,
           updated_at = excluded.updated_at`,
      ).run(
        projectId,
        s.kind,
        JSON.stringify(s.worktree),
        s.custom ? JSON.stringify(s.custom) : null,
        JSON.stringify(s.pins),
        at,
      );
    },

    list(projectId?: string): StoredWorkspace[] {
      const rows = (
        projectId
          ? db
              .prepare(
                "SELECT * FROM workspaces_workspaces WHERE project_id = ? ORDER BY created_at",
              )
              .all(projectId)
          : db.prepare("SELECT * FROM workspaces_workspaces ORDER BY created_at").all()
      ) as WorkspaceRow[];
      return rows.map(fromRow);
    },

    get(id: string) {
      const row = db.prepare("SELECT * FROM workspaces_workspaces WHERE id = ?").get(id) as
        | WorkspaceRow
        | undefined;
      return row && fromRow(row);
    },

    forTicket(projectId: string, ticketId: string) {
      const row = db
        .prepare("SELECT * FROM workspaces_workspaces WHERE project_id = ? AND ticket_id = ?")
        .get(projectId, ticketId) as WorkspaceRow | undefined;
      return row && fromRow(row);
    },

    /** Stores a ticket's workspace, replacing the one it had (one made again). */
    put(w: Workspace, setupDone: boolean, startCommit: string | null = null): string | null {
      // The ask of the one replaced goes with it; the id of an open one is given back.
      const old = this.forTicket(w.projectId, w.ticketId);
      const open = old && this.ask(old.id)?.kept === null ? old.id : null;
      if (old) db.prepare("DELETE FROM workspaces_asks WHERE workspace_id = ?").run(old.id);
      db.prepare("DELETE FROM workspaces_workspaces WHERE project_id = ? AND ticket_id = ?").run(
        w.projectId,
        w.ticketId,
      );
      db.prepare(
        `INSERT INTO workspaces_workspaces
           (id, project_id, ticket_id, ticket_key, kind, path, branch, base, start_commit, setup_done, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        w.id,
        w.projectId,
        w.ticketId,
        w.ticketKey,
        w.kind,
        w.path,
        w.branch,
        w.base,
        startCommit,
        setupDone ? 1 : 0,
        w.createdAt,
      );
      return open;
    },

    setupDone(id: string): void {
      db.prepare("UPDATE workspaces_workspaces SET setup_done = 1 WHERE id = ?").run(id);
    },

    /** Forgets a workspace and its ask; whether an ask was open (kept ones aren't). */
    remove(id: string): boolean {
      const open = this.ask(id)?.kept === null;
      db.prepare("DELETE FROM workspaces_asks WHERE workspace_id = ?").run(id);
      db.prepare("DELETE FROM workspaces_workspaces WHERE id = ?").run(id);
      return open;
    },

    /** The workspace's ask, open (kept null) or kept. */
    ask(workspaceId: string) {
      const row = db
        .prepare("SELECT * FROM workspaces_asks WHERE workspace_id = ?")
        .get(workspaceId) as AskRow | undefined;
      return row ? toAsk(row) : undefined;
    },

    /** The open asks, oldest first; kept ones aren't. */
    openAsks(projectId?: string) {
      const rows = (
        projectId
          ? db
              .prepare(
                "SELECT * FROM workspaces_asks WHERE kept IS NULL AND project_id = ? ORDER BY asked_at",
              )
              .all(projectId)
          : db.prepare("SELECT * FROM workspaces_asks WHERE kept IS NULL ORDER BY asked_at").all()
      ) as AskRow[];
      return rows.map(toAsk);
    },

    /** Stores or refreshes an ask, open again (a refreshed one forgets what was kept). */
    putAsk(a: Ask): void {
      db.prepare(
        `INSERT OR REPLACE INTO workspaces_asks
           (workspace_id, project_id, ticket_id, ticket_key, path, branch, kind, files, count,
            fingerprint, asked_by, require_merged, force_supported, asked_at, kept)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      ).run(
        a.workspaceId,
        a.projectId,
        a.ticketId,
        a.ticketKey,
        a.path,
        a.branch,
        a.kind,
        JSON.stringify(a.files),
        a.count,
        a.fingerprint,
        a.askedBy,
        a.requireMerged ? 1 : 0,
        a.forceSupported ? 1 : 0,
        a.askedAt,
      );
    },

    /** A removed project's asks go; the workspaces whose ask was open. */
    dropProjectAsks(projectId: string): string[] {
      const open = this.openAsks(projectId).map((a) => a.workspaceId);
      db.prepare("DELETE FROM workspaces_asks WHERE project_id = ?").run(projectId);
      return open;
    },

    keepAsk(workspaceId: string, fingerprint: string): void {
      db.prepare("UPDATE workspaces_asks SET kept = ? WHERE workspace_id = ?").run(
        fingerprint,
        workspaceId,
      );
    },

    /** The project's checkouts that are made. */
    checkouts(projectId: string): Checkout[] {
      return (
        db
          .prepare(
            "SELECT * FROM workspaces_checkouts WHERE project_id = ? AND ready = 1 ORDER BY created_at",
          )
          .all(projectId) as CheckoutRow[]
      ).map(toCheckout);
    },

    /**
     * The checkout dev-hub makes or made at a folder. It becomes this project's: a project
     * removed and added again has a new id, and the folder is inside it all the same.
     */
    checkoutAt(projectId: string, path: string): { checkout: Checkout; ready: boolean } | null {
      db.prepare("UPDATE workspaces_checkouts SET project_id = ? WHERE path = ?").run(
        projectId,
        path,
      );
      const row = db.prepare("SELECT * FROM workspaces_checkouts WHERE path = ?").get(path) as
        | (CheckoutRow & { ready: number })
        | undefined;
      return row ? { checkout: toCheckout(row), ready: row.ready === 1 } : null;
    },

    /** Whether its files are all there: not while it is being made. */
    setCheckoutReady(id: string, ready: boolean): void {
      db.prepare("UPDATE workspaces_checkouts SET ready = ? WHERE id = ?").run(ready ? 1 : 0, id);
    },

    /** Stored before its folder is made, so a folder left half made is known as dev-hub's. */
    addCheckout(c: Checkout): void {
      db.prepare(
        `INSERT INTO workspaces_checkouts (id, project_id, label, path, commit_sha, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(c.id, c.projectId, c.label, c.path, c.commit, c.createdAt);
    },

    removeCheckout(id: string): void {
      db.prepare("DELETE FROM workspaces_checkout_sessions WHERE checkout_id = ?").run(id);
      db.prepare("DELETE FROM workspaces_checkouts WHERE id = ?").run(id);
    },

    hold(checkoutId: string, sessionId: string): void {
      db.prepare(
        "INSERT OR IGNORE INTO workspaces_checkout_sessions (checkout_id, session_id) VALUES (?, ?)",
      ).run(checkoutId, sessionId);
    },

    /** The sessions that read a checkout. */
    holders(checkoutId: string): string[] {
      return (
        db
          .prepare("SELECT session_id FROM workspaces_checkout_sessions WHERE checkout_id = ?")
          .all(checkoutId) as { session_id: string }[]
      ).map((r) => r.session_id);
    },

    /** A removed session holds nothing. */
    dropHolder(sessionId: string): void {
      db.prepare("DELETE FROM workspaces_checkout_sessions WHERE session_id = ?").run(sessionId);
    },
  };
}

export type WorkspacesStore = ReturnType<typeof createWorkspacesStore>;
