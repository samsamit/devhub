// The lead's state: its folder, the project that folder is registered as, its
// session, the chat before it, its notes, and which projects it may see
// (`lead_state`, `lead_visible`). It reaches the projects feature and sessions
// only through their verbs (D8).

import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  PROMPT_PART_SEPARATOR,
  type AgentEntry,
  type AgentMakeup,
  type DatabaseSync,
  type VerbContext,
} from "@dev-hub/core";
import { firstLine, leadBriefParts, type FeatureInfo, type ProjectNotesEntry } from "./brief.ts";
import type { WakeEvent } from "./wake.ts";

export const migrations = [
  {
    id: "001-create-lead",
    sql: `CREATE TABLE lead_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      project_id TEXT,
      session_id TEXT
    );
    CREATE TABLE lead_visible (project_id TEXT PRIMARY KEY);`,
  },
  {
    // The lead's notes (one short Markdown text it rewrites whole), the chat before its
    // current one (null after "New chat, forget this one"), and when it was last told to
    // forget: lead.chat reads no chat from before then.
    id: "002-lead-notes",
    sql: `ALTER TABLE lead_state ADD COLUMN notes TEXT NOT NULL DEFAULT '';
    ALTER TABLE lead_state ADD COLUMN notes_at TEXT;
    ALTER TABLE lead_state ADD COLUMN previous_session_id TEXT;
    ALTER TABLE lead_state ADD COLUMN forgot_at TEXT;`,
  },
];

/**
 * T-40: who last wrote the general notes, and one notes text per project (kept
 * when the project is removed from dev-hub, as the personal library is).
 */
export const projectNotesMigration = {
  id: "006-lead-project-notes",
  sql: `ALTER TABLE lead_state ADD COLUMN notes_by TEXT;
    CREATE TABLE lead_project_notes (
      project_id TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      at TEXT NOT NULL,
      changed_by TEXT NOT NULL
    );`,
};

/** Who last wrote a notes text: the person, or one of the lead's own chats. */
export type NotesAuthor = "user" | "lead";

/** A notes text, when it last changed and who changed it (nulls before any write). */
export type Notes = { text: string; at: string | null; by: NotesAuthor | null };

/** The events this feature emits; each carries the changed state (D13). */
export type LeadEvent =
  | { type: "lead.visibleChanged"; projectIds: string[] }
  | { type: "lead.notesChanged"; text: string; at: string | null; by: NotesAuthor | null }
  | {
      type: "lead.projectNotesChanged";
      projectId: string;
      text: string;
      at: string;
      by: NotesAuthor;
    }
  | WakeEvent;

/**
 * The notes' cap (the general notes' and each project's): the general ones ride
 * in every request's system prompt. The amount Claude Code loads of auto
 * memory's MEMORY.md.
 */
export const NOTES_MAX_LINES = 200;
export const NOTES_MAX_BYTES = 25 * 1024;

/** `$DEV_HUB_HOME/lead` (default `~/.dev-hub/lead`). */
export const defaultLeadDir = () =>
  join(process.env.DEV_HUB_HOME ?? join(homedir(), ".dev-hub"), "lead");

/** The read verb the lead's session asks for its scope on every tool call. */
export const SCOPE_VERB = "lead.visible";

/**
 * The verbs the lead calls most: their tools
 * load in full at the start; tool search finds every other one.
 */
export const LEAD_UP_FRONT = [
  "tickets.update",
  "tickets.create",
  "tickets.get",
  "tickets.start",
  "sessions.start",
  "sessions.send",
  "sessions.stop",
  "sessions.search",
  "sessions.transcript",
  "lead.notes",
  "lead.setNotes",
  "lead.projectNotes",
  "lead.setProjectNotes",
  SCOPE_VERB,
  "hub.openView",
  "hub.features",
];

/** The lead as a dev-hub agent whose tools the user switches (every switch on by default). */
export const LEAD_AGENT: AgentEntry = {
  key: "lead",
  title: "Lead",
  description: "The session you talk to first; it hands work to sessions in your projects.",
  defaults: "all",
  makeup: (ctx) => leadMakeup(ctx),
};

export type Project = { id: string; name: string; path: string };

type StateRow = {
  project_id: string | null;
  session_id: string | null;
  notes: string;
  notes_at: string | null;
  notes_by: NotesAuthor | null;
  previous_session_id: string | null;
  forgot_at: string | null;
};

const EMPTY: StateRow = {
  project_id: null,
  session_id: null,
  notes: "",
  notes_at: null,
  notes_by: null,
  previous_session_id: null,
  forgot_at: null,
};

export function createLeadStore(db: DatabaseSync) {
  const row = (): StateRow => ({
    ...EMPTY,
    ...(db
      .prepare(
        "SELECT project_id, session_id, notes, notes_at, notes_by, previous_session_id, forgot_at FROM lead_state WHERE id = 1",
      )
      .get() as StateRow | undefined),
  });
  const save = (next: StateRow) =>
    db
      .prepare(
        `INSERT INTO lead_state (id, project_id, session_id, notes, notes_at, notes_by, previous_session_id, forgot_at)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET project_id = excluded.project_id,
           session_id = excluded.session_id, notes = excluded.notes,
           notes_at = excluded.notes_at, notes_by = excluded.notes_by,
           previous_session_id = excluded.previous_session_id,
           forgot_at = excluded.forgot_at`,
      )
      .run(
        next.project_id,
        next.session_id,
        next.notes,
        next.notes_at,
        next.notes_by,
        next.previous_session_id,
        next.forgot_at,
      );
  return {
    projectId: () => row().project_id,
    sessionId: () => row().session_id,
    previousSessionId: () => row().previous_session_id,
    notes: (): Notes => {
      const r = row();
      return { text: r.notes, at: r.notes_at, by: r.notes_by };
    },
    setProjectId: (id: string) => save({ ...row(), project_id: id }),
    setSessionId: (id: string | null) => save({ ...row(), session_id: id }),
    /** A new chat: `id` becomes the lead's session, `previous` the one before it (or null). */
    setChat: (id: string, previous: string | null) =>
      save({ ...row(), session_id: id, previous_session_id: previous }),
    setNotes: (text: string, at: string, by: NotesAuthor) =>
      save({ ...row(), notes: text, notes_at: at, notes_by: by }),
    /** One project's notes; empty (nulls) before any were written. */
    projectNotes(projectId: string): Notes {
      const r = db
        .prepare("SELECT text, at, changed_by AS by FROM lead_project_notes WHERE project_id = ?")
        .get(projectId) as Notes | undefined;
      return r ? { text: r.text, at: r.at, by: r.by } : { text: "", at: null, by: null };
    },
    setProjectNotes(projectId: string, text: string, at: string, by: NotesAuthor) {
      db.prepare(
        `INSERT INTO lead_project_notes (project_id, text, at, changed_by) VALUES (?, ?, ?, ?)
         ON CONFLICT (project_id) DO UPDATE SET text = excluded.text, at = excluded.at,
           changed_by = excluded.changed_by`,
      ).run(projectId, text, at, by);
    },
    /** Every project's notes that hold text, by project id. */
    allProjectNotes(): Map<string, Notes> {
      const rows = db
        .prepare(
          "SELECT project_id, text, at, changed_by AS by FROM lead_project_notes WHERE text != ''",
        )
        .all() as (Notes & { project_id: string })[];
      return new Map(rows.map((r) => [r.project_id, { text: r.text, at: r.at, by: r.by }]));
    },
    /** When the user last chose "New chat, forget this one"; null if never. */
    forgotAt: () => row().forgot_at,
    setForgotAt: (at: string) => save({ ...row(), forgot_at: at }),
    visible: () =>
      (
        db.prepare("SELECT project_id FROM lead_visible ORDER BY rowid").all() as {
          project_id: string;
        }[]
      ).map((r) => r.project_id),
    setVisible(ids: readonly string[]) {
      db.exec("BEGIN");
      try {
        db.exec("DELETE FROM lead_visible");
        const insert = db.prepare("INSERT OR IGNORE INTO lead_visible (project_id) VALUES (?)");
        for (const id of ids) insert.run(id);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

/** Calls another feature's verb; the lead needs `ctx.call` (D8). */
export async function call<T>(ctx: VerbContext, name: string, input: unknown): Promise<T> {
  if (!ctx.call) throw new Error("lead needs ctx.call to reach other features");
  return (await ctx.call(name, input)) as T;
}

/** The projects lists show (hidden ones, like the lead's own folder, left out). */
export async function listProjects(ctx: VerbContext): Promise<Project[]> {
  return (await call<{ projects: Project[] }>(ctx, "projects.list", {})).projects;
}

/**
 * The lead's own folder's project: the one stored, else the one whose path is
 * the folder, else added now (projects.add). Hidden from project lists (also
 * one registered before projects could be hidden) and kept out of what the
 * lead sees.
 */
export async function ensureProject(ctx: VerbContext, folder: string): Promise<Project> {
  const store = createLeadStore(ctx.db);
  const real = realpathSync(folder);
  const { projects } = await call<{ projects: (Project & { hidden: boolean })[] }>(
    ctx,
    "projects.list",
    { includeHidden: true },
  );
  const existing =
    projects.find((p) => p.id === store.projectId() && p.path === real) ??
    projects.find((p) => p.path === real);
  let found: Project;
  if (!existing) {
    found = (await call<{ project: Project }>(ctx, "projects.add", { path: real, hidden: true }))
      .project;
  } else if (!existing.hidden) {
    const input = { id: existing.id, hidden: true };
    found = (await call<{ project: Project }>(ctx, "projects.setHidden", input)).project;
  } else found = existing;
  store.setProjectId(found.id);
  // A folder ticked before it became the lead's own is no delegation target.
  if (store.visible().includes(found.id))
    store.setVisible(store.visible().filter((id) => id !== found.id));
  return found;
}

/**
 * The projects the lead sees now: those ticked that are still listed (a
 * removed or hidden project drops out), as lead.visible gives them.
 */
export async function seenProjectIds(ctx: VerbContext): Promise<string[]> {
  const listed = new Set((await listProjects(ctx)).map((p) => p.id));
  return createLeadStore(ctx.db)
    .visible()
    .filter((id) => listed.has(id));
}

/**
 * The projects the lead sees that have notes, in the order it sees them: the
 * index its prompt carries (the notes themselves it reads on demand).
 */
export async function projectNotesIndex(ctx: VerbContext): Promise<ProjectNotesEntry[]> {
  const store = createLeadStore(ctx.db);
  const all = store.allProjectNotes();
  if (all.size === 0) return [];
  const byId = new Map((await listProjects(ctx)).map((p) => [p.id, p]));
  return store.visible().flatMap((id) => {
    const notes = all.get(id);
    const project = byId.get(id);
    return notes && project
      ? [{ id, name: project.name, at: notes.at, line: firstLine(notes.text) }]
      : [];
  });
}

/**
 * The lead's session profile: its brief (every enabled feature, its notes and
 * the previous chat), its scope verb, and AskUserQuestion. Built anew on every
 * lead.start, lead.newChat and lead.setNotes, so each launch has current notes.
 */
export async function leadProfile(
  ctx: VerbContext,
  previousSessionId = createLeadStore(ctx.db).previousSessionId(),
) {
  return (await leadLaunch(ctx, previousSessionId)).profile;
}

/** The lead's profile and the named parts its appended prompt is joined from. */
async function leadLaunch(ctx: VerbContext, previousSessionId: string | null) {
  const { features } = await call<{ features: FeatureInfo[] }>(ctx, "hub.features", {});
  const memory = {
    ...createLeadStore(ctx.db).notes(),
    previousSessionId,
    projects: await projectNotesIndex(ctx),
  };
  const parts = leadBriefParts(features, memory);
  const profile = {
    appendSystemPrompt: parts.map((part) => part.text).join(PROMPT_PART_SEPARATOR),
    scopeVerb: SCOPE_VERB,
    askUser: true,
    agent: LEAD_AGENT.key,
    upFront: LEAD_UP_FRONT,
  };
  return { profile, parts };
}

/**
 * What the lead is made of now (`hub.agentMakeup`): the profile its next
 * launch gets, built as lead.start builds it, named by its parts, and what
 * sessions says a session with that profile is launched with. The lead's
 * current chat, when there is one, adds what only it holds: the verbs bound
 * into it, its model and its effort.
 */
export async function leadMakeup(ctx: VerbContext): Promise<AgentMakeup> {
  const { profile, parts } = await leadLaunch(ctx, createLeadStore(ctx.db).previousSessionId());
  const sessionId = await leadSession(ctx);
  const made = await call<
    Omit<AgentMakeup, "prompt" | "firstMessage" | "notes"> & { systemPrompt: Prompt }
  >(ctx, "sessions.makeup", { ...(sessionId ? { sessionId } : {}), profile });
  // The parts shown must be the text a launch passes, whole: a mismatch is a bug, never shown.
  if (parts.map((part) => part.text).join(PROMPT_PART_SEPARATOR) !== made.systemPrompt.text) {
    throw new Error("the lead's prompt parts don't add up to the prompt its session gets");
  }
  return {
    prompt: { mode: made.systemPrompt.mode, parts },
    // The lead starts with an empty chat: dev-hub writes it no first message.
    firstMessage: [],
    tools: made.tools,
    builtIn: made.builtIn,
    model: made.model,
    effort: made.effort,
    notes: [
      "This is the prompt the lead's next launch gets, built from its brief and notes as they " +
        "are now. A chat that is running was launched with them as they were then.",
      "Tools follow the switches from the lead's next turn, and every call is kept to the " +
        "projects the lead sees.",
      ...(sessionId ? [] : ["The lead has no chat yet: this is what its first one starts with."]),
    ],
  };
}

type Prompt = { mode: "append" | "replace"; text: string };

/** The lead's session, when it still exists in its project (the user may delete it). */
export async function leadSession(ctx: VerbContext): Promise<string | null> {
  return (await leadSessionState(ctx))?.id ?? null;
}

/** One of the lead's chats (a top-level session in its folder's project), or undefined. */
export async function leadChat(
  ctx: VerbContext,
  sessionId: string,
): Promise<{ id: string; createdAt: string } | undefined> {
  const projectId = createLeadStore(ctx.db).projectId();
  if (!projectId) return undefined;
  const { sessions } = await call<{
    sessions: { id: string; parentId?: string | null; createdAt: string }[];
  }>(ctx, "sessions.list", { projectId });
  return sessions.find((s) => s.id === sessionId && !s.parentId);
}

/** Whether a session is one of the lead's chats. */
export const inLeadProject = async (ctx: VerbContext, sessionId: string) =>
  (await leadChat(ctx, sessionId)) !== undefined;

/**
 * Rebuilds the current lead session's stored profile: at start-up, so a lead
 * launched before tool switches (whose profile names no agent) follows them
 * from the next change on; and when the running features change, with
 * `restart`, so its brief's feature lines are the running ones from its next
 * turn on (its `claude` process restarts between turns). Only the current
 * chat: an older one reopened from the layout keeps its stored profile (spec 9.2).
 */
export async function stampLeadProfile(ctx: VerbContext, restart = false): Promise<void> {
  const user = ctx.as?.("user") ?? ctx;
  try {
    const id = await leadSession(user);
    if (id) {
      const profile = await leadProfile(user);
      await call(user, "sessions.setProfile", { id, profile, ...(restart ? { restart } : {}) });
    }
  } catch (error) {
    console.error("dev-hub: couldn't renew the lead's profile", error);
  }
}

/** The lead's session and its status (sessions.list's), or null as for `leadSession`. */
export async function leadSessionState(
  ctx: VerbContext,
): Promise<{ id: string; status: string; unread: boolean } | null> {
  const store = createLeadStore(ctx.db);
  const projectId = store.projectId();
  const id = store.sessionId();
  if (!projectId || !id) return null;
  const { sessions } = await call<{ sessions: { id: string; status: string; unread?: boolean }[] }>(
    ctx,
    "sessions.list",
    { projectId },
  );
  const session = sessions.find((s) => s.id === id);
  return session ? { id, status: session.status, unread: session.unread === true } : null;
}

/**
 * At start-up, hides a lead folder registered before projects could be
 * hidden, so lists leave it out before the lead is next opened. Does nothing
 * when the lead never ran.
 */
export async function hideOwnFolder(ctx: VerbContext, folder: string): Promise<void> {
  if (createLeadStore(ctx.db).projectId() && existsSync(folder)) await ensureProject(ctx, folder);
}
