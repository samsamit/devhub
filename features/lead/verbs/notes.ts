// The lead's notes at two levels (T-40): general notes every lead chat starts
// with in its system prompt, and one notes text per project that the lead
// reads on demand (its prompt carries only an index of them). Only the person
// and the lead's own chats write either; a room lead reads them. An agent
// reads a project's notes only while the lead sees that project.

import { applyEdits, defineVerb, VerbFailure, type VerbContext } from "@dev-hub/core";
import { z } from "zod";
import {
  call,
  createLeadStore,
  inLeadProject,
  seenProjectIds,
  stampLeadProfile,
  NOTES_MAX_BYTES,
  NOTES_MAX_LINES,
  type LeadEvent,
  type NotesAuthor,
} from "../lead.ts";
import { roomLeadOf } from "../room-lead.ts";

const Author = z
  .enum(["user", "lead"])
  .nullable()
  .describe("Who last changed them: the user, or one of the lead's chats; null before then.");

const Notes = z.object({
  text: z.string().describe("The notes: one short Markdown text; empty before any were written."),
  at: z.string().nullable().describe("When they last changed (ISO timestamp); null before then."),
  by: Author,
});

const ProjectNotes = Notes.extend({
  projectId: z.string().describe("The project they are about."),
});

const projectId = z
  .string()
  .min(1)
  .describe("The project's id (lead.visible lists the ones the lead sees).");

/**
 * Who writes, or a refusal: the user, or one of the lead's own chats. A room
 * lead, any other session, and an agent with no session (the CLI, `devhub
 * mcp`) are refused.
 */
async function author(ctx: VerbContext, whose: string): Promise<NotesAuthor> {
  if (roomLeadOf(ctx)) {
    throw new VerbFailure(
      `a room lead reads ${whose} but doesn't write them: post what is worth keeping ` +
        "in the room, to user",
    );
  }
  if (ctx.caller !== "agent") return "user";
  if (ctx.session && (await inLeadProject(ctx, ctx.session))) return "lead";
  throw new VerbFailure(`only the lead's own sessions and the user write ${whose}`);
}

/** Refuses a text over the cap, with what to do about it. */
function checkSize(text: string, what: string) {
  const lines = text.split("\n").length;
  if (lines > NOTES_MAX_LINES) {
    throw new VerbFailure(
      `${what} have ${lines} lines, more than ${NOTES_MAX_LINES}: keep them short, drop what is done`,
    );
  }
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > NOTES_MAX_BYTES) {
    throw new VerbFailure(
      `${what} are ${Math.ceil(bytes / 1024)} KB, more than ${NOTES_MAX_BYTES / 1024} KB: ` +
        "keep them short, drop what is done",
    );
  }
}

/**
 * The lead's next launch starts with what changed: its stored profile renewed
 * (stampLeadProfile, which calls sessions.setProfile, the user's alone, with
 * the lead feature's own profile built from its own store; only capped notes
 * text came from the caller). A failure there is logged, never the save's.
 */
const renewLeadProfile = (ctx: VerbContext) => stampLeadProfile(ctx);

/**
 * Whether an agent may reach a project's notes: the lead sees the project now
 * (ticked and still listed, as lead.visible says), and a room lead only its
 * own open room's. The user reaches every project's.
 */
async function agentMayReach(ctx: VerbContext, projectId: string): Promise<boolean> {
  if (ctx.caller !== "agent") return true;
  const visible = (await seenProjectIds(ctx)).includes(projectId);
  const room = roomLeadOf(ctx);
  if (room) return visible && !room.closed && room.projectId === projectId;
  return visible;
}

const edits = z
  .array(
    z.object({
      find: z.string().describe("Text in the notes now, exactly once."),
      replace: z.string().describe("What replaces it; empty removes it."),
    }),
  )
  .min(1)
  .optional()
  .describe(
    "Find-and-replace changes, applied in order, all or none: prefer them to resending the " +
      "whole text for a small change.",
  );

/** The new notes: the whole `text`, or `edits` applied to the current text; never both. */
function newText(
  current: string,
  input: { text?: string; edits?: { find: string; replace: string }[] },
) {
  if (input.text !== undefined && input.edits !== undefined) {
    throw new VerbFailure("send the whole text or edits, not both");
  }
  if (input.edits !== undefined) return applyEdits(current, input.edits, "the notes");
  if (input.text === undefined) throw new VerbFailure("nothing to change: give text or edits");
  return input.text;
}

/** What an agent gets back for a save: not the notes it just wrote. */
const saved = ({ text, at }: { text: string; at: string | null }) => ({
  saved: true,
  at,
  chars: text.length,
  lines: text === "" ? 0 : text.split("\n").length,
});

const SAVED =
  "Agents get back { saved, at, chars, lines }, not the notes; the UI and the CLI get the notes.";

const unseen = (projectId: string) =>
  new VerbFailure(
    `the lead doesn't see project ${projectId}, so its notes aren't readable here: the user ` +
      "ticks the projects the lead sees in Settings → Lead",
  );

export const notes = defineVerb({
  name: "lead.notes",
  risk: "read",
  scope: "free",
  description:
    "The lead's general notes: one short Markdown text (how it works, the user's " +
    "preferences, what applies everywhere) that every lead chat starts with in its system " +
    "prompt, when it last changed and who changed it. What is about one project goes in that " +
    "project's notes (lead.projectNotes). Read them before rewriting them with " +
    "lead.setNotes: the user may have edited them.",
  input: z.object({}),
  output: Notes,
  run: async (_input, ctx) => createLeadStore(ctx.db).notes(),
});

export const setNotes = defineVerb({
  name: "lead.setNotes",
  risk: "write",
  scope: "free",
  description:
    `Replaces the lead's general notes with \`text\`, or changes a part of them by \`edits\` ` +
    `(at most ${NOTES_MAX_LINES} lines or ${NOTES_MAX_BYTES / 1024} KB in all): call ` +
    "lead.notes first, the user may have edited them. Prefer edits for a small change. Every " +
    "later launch of the lead (a new chat, a resume) starts with them in its system prompt; a " +
    "running chat keeps the ones it launched with. Forgetting something is a rewrite " +
    "without it. Only the user and the lead's own chats may write them (a room lead only " +
    `reads them). ${SAVED}`,
  input: z.object({
    text: z.string().optional().describe("The whole new notes text; empty to clear them."),
    edits,
  }),
  output: Notes,
  agentReply: saved,
  run: async (input, ctx) => {
    const by = await author(ctx, "the lead's notes");
    const store = createLeadStore(ctx.db);
    const text = newText(store.notes().text, input);
    checkSize(text, "the notes");
    const at = new Date().toISOString();
    store.setNotes(text, at, by);
    ctx.emit({ type: "lead.notesChanged", text, at, by } satisfies LeadEvent);
    await renewLeadProfile(ctx);
    return { text, at, by };
  },
});

export const projectNotes = defineVerb({
  name: "lead.projectNotes",
  risk: "read",
  scope: { project: "projectId" },
  description:
    "One project's lead notes: a short Markdown text with that project's conventions, rules, " +
    "decisions, work in flight and what waits for the user, when it last changed and who " +
    "changed it. They are not in the lead's system prompt (it lists only which projects have " +
    "notes): read a project's notes before acting in it (starting or steering a session " +
    "there, answering about it). Only for a project the lead sees; empty before any were " +
    "written. A project removed from dev-hub keeps its notes.",
  input: z.object({ projectId }),
  output: ProjectNotes,
  run: async ({ projectId }, ctx) => {
    if (!(await agentMayReach(ctx, projectId))) throw unseen(projectId);
    return { projectId, ...createLeadStore(ctx.db).projectNotes(projectId) };
  },
});

export const setProjectNotes = defineVerb({
  name: "lead.setProjectNotes",
  risk: "write",
  scope: { project: "projectId" },
  description:
    `Replaces one project's lead notes with \`text\`, or changes a part of them by \`edits\` ` +
    `(at most ${NOTES_MAX_LINES} lines or ${NOTES_MAX_BYTES / 1024} KB in all): call ` +
    "lead.projectNotes first, the user may have edited them; prefer edits for a small change. Keep there what is about that project (its conventions, " +
    "rules, decisions, work in flight, what waits for the user) and keep the general notes " +
    "(lead.setNotes) for what applies everywhere. Only for a project the lead sees; only the " +
    `user and the lead's own chats may write them (a room lead only reads them). ${SAVED}`,
  input: z.object({
    projectId,
    text: z
      .string()
      .optional()
      .describe("The project's whole new notes text; empty to clear them."),
    edits,
  }),
  output: ProjectNotes,
  agentReply: saved,
  run: async ({ projectId, ...change }, ctx) => {
    const by = await author(ctx, "the lead's project notes");
    if (!(await agentMayReach(ctx, projectId))) throw unseen(projectId);
    const store = createLeadStore(ctx.db);
    const { projects } = await call<{ projects: { id: string }[] }>(ctx, "projects.list", {
      includeHidden: true,
    });
    // The lead's own folder is no project it works in.
    if (projectId === store.projectId() || !projects.some((p) => p.id === projectId)) {
      throw new VerbFailure(`there is no project with id "${projectId}" to keep notes for`);
    }
    const text = newText(store.projectNotes(projectId).text, change);
    checkSize(text, "the project's notes");
    const at = new Date().toISOString();
    store.setProjectNotes(projectId, text, at, by);
    ctx.emit({
      type: "lead.projectNotesChanged",
      projectId,
      text,
      at,
      by,
    } satisfies LeadEvent);
    // The lead's prompt carries the index of projects with notes.
    await renewLeadProfile(ctx);
    return { projectId, text, at, by };
  },
});
