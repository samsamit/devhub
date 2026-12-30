// dev-hub's index of the sessions it ran (P1): one row per session or
// subsession, plus each transcript as ordered chat items, so the UI can show a
// transcript after a restart. Claude's own `~/.claude` transcript stays the
// source of truth for the conversation itself.

import type { DatabaseSync } from "@dev-hub/core";
import {
  BoundVerb,
  ChatItem,
  Contact,
  PermissionMode,
  SessionProfile,
  SessionRole,
  StartMode,
  SubagentProgress,
  type SessionSummary,
} from "./chat.ts";
import { ACTIVITY_MIGRATION, recordCost, recordStatus } from "./activity.ts";
import { parseTokenState, tokenCostOf, type TokenState } from "./token-use.ts";

export const migrations = [
  {
    id: "001-create-sessions",
    sql: `CREATE TABLE sessions_sessions (
      id TEXT PRIMARY KEY,
      claude_session_id TEXT,
      project_id TEXT NOT NULL,
      parent_id TEXT REFERENCES sessions_sessions(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      agent_type TEXT,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      seed TEXT
    );
    CREATE INDEX sessions_sessions_project ON sessions_sessions (project_id, created_at);
    CREATE TABLE sessions_items (
      seq INTEGER PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions_sessions(id) ON DELETE CASCADE,
      item_id TEXT NOT NULL,
      data TEXT NOT NULL,
      UNIQUE (session_id, item_id)
    );`,
  },
  {
    // A subagent's Claude Code agent id, so a resumed run lands in the same
    // subsession; `forked` once a new agent carries its transcript on.
    id: "002-subagent-agent-id",
    sql: `ALTER TABLE sessions_sessions ADD COLUMN agent_id TEXT;
    ALTER TABLE sessions_sessions ADD COLUMN forked INTEGER NOT NULL DEFAULT 0;
    CREATE INDEX sessions_sessions_agent ON sessions_sessions (agent_id);`,
  },
  {
    // The model and effort the user picked for a session; null: their Claude Code default.
    id: "003-session-model-effort",
    sql: `ALTER TABLE sessions_sessions ADD COLUMN model TEXT;
    ALTER TABLE sessions_sessions ADD COLUMN effort TEXT;`,
  },
  {
    // Housekeeping: the user's own title (kept apart from the auto title, so
    // clearing it brings that back) and sidebar groups across projects.
    id: "004-housekeeping",
    sql: `CREATE TABLE sessions_groups (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      position INTEGER NOT NULL
    );
    ALTER TABLE sessions_sessions ADD COLUMN custom_title TEXT;
    ALTER TABLE sessions_sessions ADD COLUMN group_id TEXT
      REFERENCES sessions_groups(id) ON DELETE SET NULL;
    CREATE INDEX sessions_sessions_group ON sessions_sessions (group_id);`,
  },
  {
    // Context window usage after the last turn (chat.ts `context`).
    id: "005-session-context",
    sql: `ALTER TABLE sessions_sessions ADD COLUMN context_used INTEGER;
    ALTER TABLE sessions_sessions ADD COLUMN context_max INTEGER;`,
  },
  {
    // The session's permission mode (chat.ts `permissionMode`); older rows ran in "default".
    id: "007-session-permission-mode",
    sql: `ALTER TABLE sessions_sessions ADD COLUMN permission_mode TEXT NOT NULL DEFAULT 'default';`,
  },
  {
    // The outside session an adopted one continues (chat.ts `forkedFrom`); null for older rows.
    id: "008-session-forked-from",
    sql: `ALTER TABLE sessions_sessions ADD COLUMN forked_from TEXT;`,
  },
  {
    // A session that works only through dev-hub (chat.ts `SessionProfile`), as JSON; null for others.
    id: "009-session-profile",
    sql: `ALTER TABLE sessions_sessions ADD COLUMN profile TEXT;`,
  },
  {
    // A session started as a role (chat.ts SessionRole) and the verbs bound into its
    // dev-hub tools (chat.ts BoundVerb), as JSON; null for others.
    id: "010-session-role-bound-verbs",
    sql: `ALTER TABLE sessions_sessions ADD COLUMN role TEXT;
    ALTER TABLE sessions_sessions ADD COLUMN bound_verbs TEXT;`,
  },
  {
    // The dev-hub session whose in-session tools started this one (chat.ts startedBy).
    id: "011-session-started-by",
    sql: `ALTER TABLE sessions_sessions ADD COLUMN started_by TEXT;`,
  },
  // 012 is the search index's (search-index.ts, applied after these).
  {
    // A subagent's latest progress as Claude Code reported it (chat.ts SubagentProgress), as JSON.
    id: "013-subagent-progress",
    sql: `ALTER TABLE sessions_sessions ADD COLUMN progress TEXT;`,
  },
  // 014 and 017 are the providers' (providers.ts, applied after these).
  {
    // Sidebar groups belong to one project (LOCAL-59, docs/specs/sidebar-tree.md). A group
    // with sessions from several projects stays in the one with most of them (a tie: the
    // newest session's) and gets a copy, same name and place, in each other project for
    // that project's sessions. An empty group goes to the project of the newest ordinary
    // session (not a dev-hub agent's, whose folder is hidden); with none it held nothing
    // and is dropped.
    id: "015-groups-per-project",
    sql: `ALTER TABLE sessions_groups ADD COLUMN project_id TEXT;
    UPDATE sessions_groups SET project_id = (
      SELECT s.project_id FROM sessions_sessions s WHERE s.group_id = sessions_groups.id
      GROUP BY s.project_id ORDER BY COUNT(*) DESC, MAX(s.created_at) DESC LIMIT 1
    );
    INSERT INTO sessions_groups (id, name, position, project_id)
      SELECT DISTINCT g.id || '.' || s.project_id, g.name, g.position, s.project_id
      FROM sessions_groups g JOIN sessions_sessions s ON s.group_id = g.id
      WHERE s.project_id <> g.project_id;
    UPDATE sessions_sessions SET group_id = group_id || '.' || project_id
      WHERE group_id IS NOT NULL AND project_id <> (
        SELECT g.project_id FROM sessions_groups g WHERE g.id = sessions_sessions.group_id
      );
    UPDATE sessions_groups SET project_id = (
      SELECT project_id FROM sessions_sessions WHERE parent_id IS NULL AND profile IS NULL
      ORDER BY created_at DESC LIMIT 1
    ) WHERE project_id IS NULL;
    DELETE FROM sessions_groups WHERE project_id IS NULL;
    CREATE INDEX sessions_groups_project ON sessions_groups (project_id);`,
  },
  {
    // Whether a claude process runs for the session now (chat.ts live); cleared at start-up.
    id: "016-session-live",
    sql: `ALTER TABLE sessions_sessions ADD COLUMN live INTEGER NOT NULL DEFAULT 0;`,
  },
  {
    // The start mode new sessions take (docs/specs/start-mode.md): one row. A session's steer
    // key (a room's, never in a summary) and the session it succeeds (a later lead chat).
    id: "019-start-mode",
    sql: `CREATE TABLE sessions_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      start_mode TEXT NOT NULL DEFAULT 'default'
    );
    INSERT INTO sessions_settings (id) VALUES (1);
    ALTER TABLE sessions_sessions ADD COLUMN steer_key TEXT;
    ALTER TABLE sessions_sessions ADD COLUMN predecessor TEXT;`,
  },
  {
    // Resume after a restart (docs/specs/restart-resume.md): the user's switch, and what
    // shutdown cut off (a JSON RestartMark, never in a summary).
    id: "020-restart-resume",
    sql: `ALTER TABLE sessions_settings ADD COLUMN resume_after_restart INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE sessions_sessions ADD COLUMN restart_mark TEXT;`,
  },
  {
    // The session's git branch (chat.ts gitBranch), read from Claude Code's transcript after a turn.
    id: "021-session-git-branch",
    sql: `ALTER TABLE sessions_sessions ADD COLUMN git_branch TEXT;`,
  },
  {
    // The folder a session runs in when it isn't the project's (chat.ts directory, ADR 0005).
    id: "022-session-directory",
    sql: `ALTER TABLE sessions_sessions ADD COLUMN directory TEXT;`,
  },
  {
    // A top-level session whose turn ended while the person wasn't looking (T-56, unread.ts).
    id: "023-session-unread",
    sql: `ALTER TABLE sessions_sessions ADD COLUMN unread INTEGER NOT NULL DEFAULT 0;`,
  },
  {
    // Out of the sidebar, never deleted (sessions.archive, triggers' archive action).
    id: "024-session-archived",
    sql: `ALTER TABLE sessions_sessions ADD COLUMN archived_at TEXT;`,
  },
  {
    // The read verbs a session's brief is built from at every launch, and the brief it last
    // launched with (brief.ts, T-63).
    id: "025-session-brief",
    sql: `ALTER TABLE sessions_sessions ADD COLUMN brief_sources TEXT;
    ALTER TABLE sessions_sessions ADD COLUMN brief TEXT;
    ALTER TABLE sessions_sessions ADD COLUMN brief_at TEXT;`,
  },
  {
    // Whether the started_by session's own agent started it (1), or a schedule or trigger
    // it made did, as the user (0) (chat.ts startedDirectly, T-65).
    id: "026-session-started-directly",
    sql: `ALTER TABLE sessions_sessions ADD COLUMN started_directly INTEGER NOT NULL DEFAULT 0;`,
  },
  {
    // A top-level session the person follows (T-68, unread.ts): only these become unread.
    // One read before this counts; one left unread doesn't, and is read now.
    id: "027-session-engaged",
    sql: `ALTER TABLE sessions_sessions ADD COLUMN engaged INTEGER NOT NULL DEFAULT 0;
    UPDATE sessions_sessions SET engaged = 1 WHERE parent_id IS NULL AND unread = 0;
    UPDATE sessions_sessions SET unread = 0 WHERE engaged = 0;`,
  },
  {
    // How the session may reach the person (docs/specs/room-one-chat.md 3.2).
    id: "028-session-contact",
    sql: `ALTER TABLE sessions_sessions ADD COLUMN contact TEXT NOT NULL DEFAULT 'all';`,
  },
  {
    // Token use and estimated cost (token-use.ts, T-102). Sessions from before start late:
    // their first call was never seen.
    id: "029-session-token-use",
    sql: `ALTER TABLE sessions_sessions ADD COLUMN token_use TEXT;
    ALTER TABLE sessions_sessions ADD COLUMN token_cost REAL;
    UPDATE sessions_sessions SET token_use = '{"late":true}';`,
  },
  // Status spans and cost per 15 minutes for the dashboard (T-116, activity.ts).
  {
    id: ACTIVITY_MIGRATION,
    sql: `CREATE TABLE sessions_activity (
      id INTEGER PRIMARY KEY,
      session_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      parent_id TEXT,
      status TEXT NOT NULL,
      started_at TEXT NOT NULL,
      ended_at TEXT
    );
    CREATE INDEX sessions_activity_project ON sessions_activity (project_id, started_at);
    CREATE INDEX sessions_activity_session ON sessions_activity (session_id, ended_at);
    CREATE TABLE sessions_cost (
      session_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      bucket TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT '',
      usd REAL NOT NULL,
      PRIMARY KEY (session_id, bucket, provider)
    );
    CREATE INDEX sessions_cost_project ON sessions_cost (project_id, bucket);
    CREATE TABLE sessions_cost_base (
      session_id TEXT PRIMARY KEY,
      usd REAL NOT NULL
    );`,
  },
  // Number the next 032 (030 is idle-compaction.ts).
];

/** What shutdown cut off in a session (docs/specs/restart-resume.md 3). */
export type RestartMark = {
  /** cut-off: a turn was under way; waiting: a request to the user was denied. */
  kind: "cut-off" | "waiting";
  at: string;
  /** Its subagents stopped with it. */
  subagents: { id: string; title: string }[];
};

export type SessionRow = {
  id: string;
  claude_session_id: string | null;
  project_id: string;
  parent_id: string | null;
  kind: SessionSummary["kind"];
  title: string;
  agent_type: string | null;
  status: SessionSummary["status"];
  created_at: string;
  updated_at: string;
  seed: string | null;
  agent_id: string | null;
  forked: number;
  context_used: number | null;
  context_max: number | null;
  custom_title: string | null;
  group_id: string | null;
  model: string | null;
  effort: SessionSummary["effort"];
  permission_mode: string | null;
  forked_from: string | null;
  profile: string | null;
  role?: string | null;
  started_by?: string | null;
  started_directly?: number;
  progress?: string | null;
  live?: number;
  account_id?: string | null;
  home_directory?: string | null;
  git_branch?: string | null;
  directory?: string | null;
  unread?: number;
  archived_at?: string | null;
  brief_at?: string | null;
  contact?: string;
  token_cost?: number | null;
};

/** A stored progress report; one this dev-hub can't read (a newer one wrote it) reads as none. */
function progressOf(row: SessionRow): SubagentProgress | null {
  if (!row.progress) return null;
  try {
    return SubagentProgress.safeParse(JSON.parse(row.progress)).data ?? null;
  } catch {
    return null;
  }
}

/** How sessions.send continues a subagent (chat.ts `continuation`). */
function continuationOf(row: SessionRow): SessionSummary["continuation"] {
  if (row.kind !== "subagent") return null;
  if (row.forked) return "fork";
  // Claude Code resumes a subagent by its id, but not one that was stopped.
  return row.agent_id && row.status !== "stopped" ? "resume" : "fork";
}

export const fromRow = (row: SessionRow): SessionSummary => ({
  id: row.id,
  claudeSessionId: row.claude_session_id,
  projectId: row.project_id,
  parentId: row.parent_id,
  kind: row.kind,
  title: row.custom_title ?? row.title,
  agentType: row.agent_type,
  agentId: row.agent_id,
  continuation: continuationOf(row),
  status: row.status,
  model: row.model,
  effort: row.effort,
  // A mode this dev-hub doesn't know (written by a newer one) reads as the safe default.
  permissionMode: PermissionMode.safeParse(row.permission_mode).data ?? "default",
  groupId: row.group_id,
  context:
    row.context_used === null || row.context_max === null
      ? null
      : { usedTokens: row.context_used, maxTokens: row.context_max },
  forkedFrom: row.forked_from ?? null,
  hubToolsOnly: row.profile !== null && row.profile !== undefined,
  role: row.role ? SessionRole.parse(JSON.parse(row.role)).name : null,
  startedBy: row.started_by ?? null,
  startedDirectly: row.started_directly === 1,
  progress: progressOf(row),
  live: row.live === 1,
  accountId: row.account_id ?? null,
  homeDirectory: row.home_directory ?? null,
  gitBranch: row.git_branch ?? null,
  directory: row.directory ?? null,
  unread: row.unread === 1,
  archivedAt: row.archived_at ?? null,
  briefAt: row.brief_at ?? null,
  // One this dev-hub doesn't know (a newer one wrote it) reads as the narrowest.
  contact:
    row.contact === undefined ? "all" : (Contact.safeParse(row.contact).data ?? "permissions"),
  estimatedCostUsd: row.token_cost ?? null,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/** The sessions tables behind one small API. */
export function createStore(db: DatabaseSync) {
  return {
    saveSession(session: SessionSummary): void {
      recordStatus(db, session);
      db.prepare(
        `INSERT INTO sessions_sessions
           (id, claude_session_id, project_id, parent_id, kind, title, agent_type, agent_id, status, created_at, updated_at, model, effort, permission_mode, forked_from)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           claude_session_id = excluded.claude_session_id,
           -- A summary's title is the custom one when there is one; keep the auto title.
           title = CASE WHEN custom_title IS NULL THEN excluded.title ELSE title END,
           agent_type = excluded.agent_type, agent_id = excluded.agent_id,
           status = excluded.status, updated_at = excluded.updated_at,
           model = excluded.model, effort = excluded.effort,
           permission_mode = excluded.permission_mode,
           -- Set once, by sessions.adopt; a summary without it keeps it.
           forked_from = COALESCE(excluded.forked_from, forked_from)`,
      ).run(
        session.id,
        session.claudeSessionId,
        session.projectId,
        session.parentId,
        session.kind,
        session.title,
        session.agentType,
        session.agentId,
        session.status,
        session.createdAt,
        session.updatedAt,
        session.model,
        session.effort,
        session.permissionMode,
        session.forkedFrom ?? null,
      );
    },

    getSession(id: string): SessionSummary | undefined {
      const row = db.prepare("SELECT * FROM sessions_sessions WHERE id = ?").get(id) as
        | SessionRow
        | undefined;
      return row && fromRow(row);
    },

    /**
     * Oldest first; every session and subsession, or one project's. `archived` filters:
     * true lists the archived top-level sessions, false leaves them and their subsessions out.
     */
    listSessions(projectId?: string, archived?: boolean): SessionSummary[] {
      const rows = (
        projectId === undefined
          ? db.prepare("SELECT * FROM sessions_sessions ORDER BY created_at, rowid").all()
          : db
              .prepare(
                "SELECT * FROM sessions_sessions WHERE project_id = ? ORDER BY created_at, rowid",
              )
              .all(projectId)
      ) as SessionRow[];
      const all = rows.map(fromRow);
      if (archived === undefined) return all;
      // A subsession is archived with its root, however deep.
      const byId = new Map(all.map((x) => [x.id, x]));
      const rootArchived = (x: SessionSummary): boolean => {
        for (let at: SessionSummary | undefined = x, n = 0; at && n < 100; n++) {
          if (at.archivedAt) return true;
          at = at.parentId ? byId.get(at.parentId) : undefined;
        }
        return false;
      };
      return all.filter((x) =>
        archived ? x.parentId === null && !!x.archivedAt : !rootArchived(x),
      );
    },

    children(parentId: string): SessionSummary[] {
      const rows = db
        .prepare("SELECT * FROM sessions_sessions WHERE parent_id = ? ORDER BY created_at, rowid")
        .all(parentId) as SessionRow[];
      return rows.map(fromRow);
    },

    /** The subsession of a subagent, by Claude Code's agent id. */
    byAgentId(agentId: string): SessionSummary | undefined {
      const row = db
        .prepare("SELECT * FROM sessions_sessions WHERE agent_id = ? ORDER BY rowid DESC")
        .get(agentId) as SessionRow | undefined;
      return row && fromRow(row);
    },

    /** Context window usage after the last turn; saveSession leaves it as it is. */
    setContext(id: string, context: SessionSummary["context"]): void {
      db.prepare("UPDATE sessions_sessions SET context_used = ?, context_max = ? WHERE id = ?").run(
        context?.usedTokens ?? null,
        context?.maxTokens ?? null,
        id,
      );
    },

    /** Its token use (token-use.ts); null before its first call. saveSession leaves it. */
    getTokenUse(id: string): TokenState | null {
      const row = db.prepare("SELECT token_use FROM sessions_sessions WHERE id = ?").get(id) as
        | { token_use: string | null }
        | undefined;
      return parseTokenState(row?.token_use ?? null);
    },

    /** A turn's result moved the cost: the rise goes to the activity history (activity.ts). */
    recordCost(id: string, before: number | null): void {
      recordCost(db, id, before);
    },

    setTokenUse(id: string, state: TokenState): void {
      db.prepare("UPDATE sessions_sessions SET token_use = ?, token_cost = ? WHERE id = ?").run(
        JSON.stringify(state),
        tokenCostOf(state),
        id,
      );
    },

    /** The session's git branch (null: unknown); saveSession leaves it as it is. */
    setGitBranch(id: string, branch: string | null): void {
      db.prepare("UPDATE sessions_sessions SET git_branch = ? WHERE id = ?").run(branch, id);
    },

    /** The folder a new session runs in (null: the project's); set once, at its start. */
    setDirectory(id: string, directory: string | null): void {
      db.prepare("UPDATE sessions_sessions SET directory = ? WHERE id = ?").run(directory, id);
    },

    /** A subagent's latest progress (null: none); saveSession leaves it as it is. */
    setProgress(id: string, progress: SubagentProgress | null): void {
      db.prepare("UPDATE sessions_sessions SET progress = ? WHERE id = ?").run(
        progress ? JSON.stringify(progress) : null,
        id,
      );
    },

    /** When the session was archived (null: not); saveSession leaves it. */
    setArchived(id: string, at: string | null): void {
      db.prepare("UPDATE sessions_sessions SET archived_at = ? WHERE id = ?").run(at, id);
    },

    /** Whether the person has yet to see the session's last turn (unread.ts); saveSession leaves it. */
    setUnread(id: string, on: boolean): void {
      db.prepare("UPDATE sessions_sessions SET unread = ? WHERE id = ?").run(on ? 1 : 0, id);
    },

    /**
     * Whether the person follows the session (T-68, unread.ts): only these become
     * unread. saveSession leaves it.
     */
    engaged(id: string): boolean {
      const row = db.prepare("SELECT engaged FROM sessions_sessions WHERE id = ?").get(id) as
        | { engaged: number }
        | undefined;
      return row?.engaged === 1;
    },

    /** The person follows the session from now on; never undone. */
    engage(id: string): void {
      db.prepare("UPDATE sessions_sessions SET engaged = 1 WHERE id = ? AND engaged = 0").run(id);
    },

    /** Reads every unread top-level session of a project; returns their ids. */
    readProject(projectId: string): string[] {
      const rows = db
        .prepare(
          "SELECT id FROM sessions_sessions WHERE project_id = ? AND unread = 1 AND parent_id IS NULL",
        )
        .all(projectId) as { id: string }[];
      db.prepare(
        "UPDATE sessions_sessions SET unread = 0 WHERE project_id = ? AND unread = 1 AND parent_id IS NULL",
      ).run(projectId);
      return rows.map((r) => r.id);
    },

    /** Whether a claude process runs for it; saveSession leaves it as it is. */
    setLive(id: string, live: boolean): void {
      db.prepare("UPDATE sessions_sessions SET live = ? WHERE id = ?").run(live ? 1 : 0, id);
    },

    /** No process outlives the server: at start-up no session is live. */
    clearLive(): void {
      db.prepare("UPDATE sessions_sessions SET live = 0 WHERE live = 1").run();
    },

    isForked(id: string): boolean {
      const row = db.prepare("SELECT forked FROM sessions_sessions WHERE id = ?").get(id) as
        | { forked: number }
        | undefined;
      return row?.forked === 1;
    },

    /** From now on a new agent carrying its transcript continues this subagent. */
    setForked(id: string): void {
      db.prepare("UPDATE sessions_sessions SET forked = 1 WHERE id = ?").run(id);
    },

    /** Context handed to Claude with the first message of a forked subagent (or a session taken over before forks existed). */
    setSeed(id: string, seed: string | null): void {
      db.prepare("UPDATE sessions_sessions SET seed = ? WHERE id = ?").run(seed, id);
    },

    /** The profile a session launches with (sessions.startWithProfile), or null. */
    setProfile(id: string, profile: SessionProfile | null): void {
      db.prepare("UPDATE sessions_sessions SET profile = ? WHERE id = ?").run(
        profile ? JSON.stringify(profile) : null,
        id,
      );
    },

    getProfile(id: string): SessionProfile | null {
      const row = db.prepare("SELECT profile FROM sessions_sessions WHERE id = ?").get(id) as
        | { profile: string | null }
        | undefined;
      return row?.profile ? SessionProfile.parse(JSON.parse(row.profile)) : null;
    },

    /**
     * Records which dev-hub session started this one (set once, at the start), and whether
     * its own agent did (`directly`) or a schedule or trigger it made did.
     */
    setStartedBy(id: string, startedBy: string, directly: boolean): void {
      db.prepare(
        "UPDATE sessions_sessions SET started_by = ?, started_directly = ? WHERE id = ?",
      ).run(startedBy, directly ? 1 : 0, id);
    },

    /** How the session may reach the person (chat.ts `Contact`). */
    setContact(id: string, contact: Contact): void {
      db.prepare("UPDATE sessions_sessions SET contact = ? WHERE id = ?").run(contact, id);
    },

    /** A session's steer key (sessions.start's steerKey), set once; never in a summary. */
    setSteerKey(id: string, key: string): void {
      db.prepare("UPDATE sessions_sessions SET steer_key = ? WHERE id = ?").run(key, id);
    },

    getSteerKey(id: string): string | null {
      const row = db.prepare("SELECT steer_key FROM sessions_sessions WHERE id = ?").get(id) as
        | { steer_key: string | null }
        | undefined;
      return row?.steer_key ?? null;
    },

    /** The session this one succeeds (sessions.setPredecessor), or null. */
    setPredecessor(id: string, predecessor: string): void {
      db.prepare("UPDATE sessions_sessions SET predecessor = ? WHERE id = ?").run(predecessor, id);
    },

    getPredecessor(id: string): string | null {
      const row = db.prepare("SELECT predecessor FROM sessions_sessions WHERE id = ?").get(id) as
        | { predecessor: string | null }
        | undefined;
      return row?.predecessor ?? null;
    },

    /** The mode new sessions start in when none is asked for (the user's setting). */
    startMode(): StartMode {
      const row = db.prepare("SELECT start_mode FROM sessions_settings WHERE id = 1").get() as
        | { start_mode: string }
        | undefined;
      // A mode this dev-hub doesn't offer (written by a newer one) reads as the safe default.
      return StartMode.safeParse(row?.start_mode).data ?? "default";
    },

    setStartMode(mode: StartMode): void {
      db.prepare("UPDATE sessions_settings SET start_mode = ? WHERE id = 1").run(mode);
    },

    /** Whether sessions a restart cut off resume by themselves (the user's switch). */
    restartResume(): boolean {
      const row = db
        .prepare("SELECT resume_after_restart FROM sessions_settings WHERE id = 1")
        .get() as { resume_after_restart: number } | undefined;
      return row?.resume_after_restart === 1;
    },

    setRestartResume(on: boolean): void {
      db.prepare("UPDATE sessions_settings SET resume_after_restart = ? WHERE id = 1").run(
        on ? 1 : 0,
      );
    },

    /** Records (or with null clears) what shutdown cut off in a session. */
    setRestartMark(id: string, mark: RestartMark | null): void {
      db.prepare("UPDATE sessions_sessions SET restart_mark = ? WHERE id = ?").run(
        mark ? JSON.stringify(mark) : null,
        id,
      );
    },

    getRestartMark(id: string): RestartMark | null {
      const row = db.prepare("SELECT restart_mark FROM sessions_sessions WHERE id = ?").get(id) as
        | { restart_mark: string | null }
        | undefined;
      return row?.restart_mark ? (JSON.parse(row.restart_mark) as RestartMark) : null;
    },

    /** The marked sessions, oldest mark first. */
    restartMarks(): { id: string; mark: RestartMark }[] {
      const rows = db
        .prepare("SELECT id, restart_mark FROM sessions_sessions WHERE restart_mark IS NOT NULL")
        .all() as { id: string; restart_mark: string }[];
      return rows
        .map((r) => ({ id: r.id, mark: JSON.parse(r.restart_mark) as RestartMark }))
        .toSorted((a, b) => a.mark.at.localeCompare(b.mark.at));
    },

    clearRestartMarks(): void {
      db.prepare(
        "UPDATE sessions_sessions SET restart_mark = NULL WHERE restart_mark IS NOT NULL",
      ).run();
    },

    /** The role a session launches as, or null. */
    setRole(id: string, role: SessionRole | null): void {
      db.prepare("UPDATE sessions_sessions SET role = ? WHERE id = ?").run(
        role ? JSON.stringify(role) : null,
        id,
      );
    },

    getRole(id: string): SessionRole | null {
      const row = db.prepare("SELECT role FROM sessions_sessions WHERE id = ?").get(id) as
        | { role: string | null }
        | undefined;
      return row?.role ? SessionRole.parse(JSON.parse(row.role)) : null;
    },

    /** The verbs bound into a session's dev-hub tools (never in a summary or an event). */
    setBoundVerbs(id: string, bound: readonly BoundVerb[]): void {
      db.prepare("UPDATE sessions_sessions SET bound_verbs = ? WHERE id = ?").run(
        bound.length > 0 ? JSON.stringify(bound) : null,
        id,
      );
    },

    getBoundVerbs(id: string): BoundVerb[] {
      const row = db.prepare("SELECT bound_verbs FROM sessions_sessions WHERE id = ?").get(id) as
        | { bound_verbs: string | null }
        | undefined;
      return row?.bound_verbs ? BoundVerb.array().parse(JSON.parse(row.bound_verbs)) : [];
    },

    /** The read verbs a session's brief is built from (never in a summary or an event). */
    setBriefSources(id: string, sources: readonly BoundVerb[]): void {
      db.prepare("UPDATE sessions_sessions SET brief_sources = ? WHERE id = ?").run(
        sources.length > 0 ? JSON.stringify(sources) : null,
        id,
      );
    },

    getBriefSources(id: string): BoundVerb[] {
      const row = db.prepare("SELECT brief_sources FROM sessions_sessions WHERE id = ?").get(id) as
        | { brief_sources: string | null }
        | undefined;
      return row?.brief_sources ? BoundVerb.array().parse(JSON.parse(row.brief_sources)) : [];
    },

    /** The brief a session last launched with (null: none), and when. */
    setBrief(id: string, brief: string | null, at: string): void {
      db.prepare("UPDATE sessions_sessions SET brief = ?, brief_at = ? WHERE id = ?").run(
        brief,
        brief === null ? null : at,
        id,
      );
    },

    getBrief(id: string): { text: string; at: string } | null {
      const row = db
        .prepare("SELECT brief, brief_at FROM sessions_sessions WHERE id = ?")
        .get(id) as { brief: string | null; brief_at: string | null } | undefined;
      return row?.brief && row.brief_at ? { text: row.brief, at: row.brief_at } : null;
    },

    getSeed(id: string): string | null {
      const row = db.prepare("SELECT seed FROM sessions_sessions WHERE id = ?").get(id) as
        | { seed: string | null }
        | undefined;
      return row?.seed ?? null;
    },

    /** Inserts the item, or replaces the one with its id in place (keeping its position). */
    saveItem(sessionId: string, item: ChatItem): void {
      db.prepare(
        `INSERT INTO sessions_items (session_id, item_id, data) VALUES (?, ?, ?)
         ON CONFLICT (session_id, item_id) DO UPDATE SET data = excluded.data`,
      ).run(sessionId, item.id, JSON.stringify(item));
    },

    /** Whether the session has an item with this id. */
    hasItem(sessionId: string, itemId: string): boolean {
      return (
        db
          .prepare("SELECT 1 FROM sessions_items WHERE session_id = ? AND item_id = ?")
          .get(sessionId, itemId) !== undefined
      );
    },

    /** The transcript in the order items first appeared. */
    items(sessionId: string): ChatItem[] {
      const rows = db
        .prepare("SELECT data FROM sessions_items WHERE session_id = ? ORDER BY seq")
        .all(sessionId) as { data: string }[];
      return rows.map((r) => readItem(r.data));
    },

    /** Sessions that were live when dev-hub last stopped. */
    liveSessions(): SessionSummary[] {
      const rows = db
        .prepare(
          "SELECT * FROM sessions_sessions WHERE status IN ('starting', 'running', 'waiting')",
        )
        .all() as SessionRow[];
      return rows.map(fromRow);
    },
  };
}

export type Store = ReturnType<typeof createStore>;

/**
 * Reads a stored chat item. Items are saved as JSON as they were when written,
 * so fields added to the contract later are filled with their "none" value
 * here before parsing: an old transcript must keep loading.
 */
export function readItem(data: string): ChatItem {
  const raw = JSON.parse(data) as Record<string, unknown>;
  if (raw.kind === "user" && raw.attachments === undefined) raw.attachments = [];
  return ChatItem.parse(raw);
}
