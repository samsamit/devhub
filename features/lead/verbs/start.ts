import { mkdirSync } from "node:fs";
import { defineVerb, type VerbContext } from "@dev-hub/core";
import { z } from "zod";
import {
  call,
  createLeadStore,
  ensureProject,
  leadProfile,
  leadSession,
  type Project,
} from "../lead.ts";

type Session = { id: string; projectId: string };

const Output = z.object({
  sessionId: z.string().describe("The lead's dev-hub session; open it as a session view."),
  projectId: z.string().describe("The project the lead's folder is registered as."),
  folder: z.string().describe("The lead's folder."),
  started: z.boolean().describe("True when this call started a new session."),
});

/**
 * A new lead session in its folder, with no turn unless `prompt`, recorded as the lead's.
 * `previous` is the chat its brief names; `continues` the chat it takes over from, which
 * it succeeds in the sessions feature so it steers the work that chat started (in auto
 * too, docs/specs/start-mode.md), even when the user said to forget that chat.
 */
async function startChat(
  ctx: VerbContext,
  project: Project,
  previous: string | null,
  continues: string | null,
  prompt?: string,
) {
  const profile = await leadProfile(ctx, previous);
  const { session } = await call<{ session: Session }>(ctx, "sessions.startWithProfile", {
    projectId: project.id,
    // No prompt, no turn: the chat stays empty until the user writes.
    ...(prompt ? { prompt } : {}),
    profile,
  });
  createLeadStore(ctx.db).setChat(session.id, previous);
  if (continues) {
    await call(ctx, "sessions.setPredecessor", { id: session.id, predecessor: continues });
  }
  // Its own title, not the first prompt; the user can rename it like any session.
  await call(ctx, "sessions.rename", { id: session.id, title: "Lead" });
  return { sessionId: session.id, projectId: project.id, folder: project.path, started: true };
}

/**
 * lead.start is a write verb with `agents: false` rather than an approve
 * verb: it starts work, it grants nothing, and "approve" stays what it means
 * (answering what a person must answer).
 */
export const start = (leadDir: () => string) =>
  defineVerb({
    name: "lead.start",
    agents: false,
    risk: "write",
    description:
      "Starts the lead, or resumes it: one Claude session dev-hub runs in its own folder " +
      "($DEV_HUB_HOME/lead, registered as a project) that the user talks to and that hands " +
      "work to sessions in their projects. It has no file, edit or shell tools and none of the " +
      "user's MCP servers; its tools are dev-hub's read and write verbs (never approve ones), " +
      "kept to the projects the user lets it see (lead.setVisible). Its brief describes every " +
      "enabled feature and is refreshed on each call. The first call creates the folder and " +
      "the session, which starts with `prompt` or, without one, waits with an empty chat for " +
      "the user's first message; later calls keep the same session and send `prompt` when " +
      "given, nothing otherwise. Only the user may call it, not an agent.",
    input: z.object({
      prompt: z
        .string()
        .min(1)
        .optional()
        .describe("A message to the lead; omit to open it with an empty chat or just resume it."),
    }),
    output: Output,
    run: async ({ prompt }, ctx) => {
      const folder = leadDir();
      mkdirSync(folder, { recursive: true });
      const project = await ensureProject(ctx, folder);
      const existing = await leadSession(ctx);
      if (existing) {
        await call(ctx, "sessions.setProfile", { id: existing, profile: await leadProfile(ctx) });
        if (prompt) await call(ctx, "sessions.send", { id: existing, text: prompt });
        return { sessionId: existing, projectId: project.id, folder: project.path, started: false };
      }
      // A deleted lead session leaves its pointer to the chat before it as it was, and
      // the new chat continues the deleted one, which may have started work.
      const store = createLeadStore(ctx.db);
      const previous = store.previousSessionId();
      return startChat(ctx, project, previous, store.sessionId() ?? previous, prompt);
    },
  });

export const newChat = (leadDir: () => string) =>
  defineVerb({
    name: "lead.newChat",
    agents: false,
    risk: "write",
    scope: "free",
    description:
      "Starts a new, empty chat with the lead: a fresh session in its folder that becomes " +
      "the lead's, with its notes and current brief in its system prompt. The old chat stays " +
      "as it is and readable with lead.chat; the new chat's brief names it, unless `forget` " +
      '("New chat, forget this one"), which leaves no pointer to it and keeps lead.chat from ' +
      "reading it or any chat before it. Only the user may call it, not an agent.",
    input: z.object({
      forget: z
        .boolean()
        .optional()
        .describe("True: the new chat isn't told about the one before it."),
    }),
    output: Output,
    run: async ({ forget }, ctx) => {
      const folder = leadDir();
      mkdirSync(folder, { recursive: true });
      const project = await ensureProject(ctx, folder);
      const store = createLeadStore(ctx.db);
      const current = await leadSession(ctx);
      // The chat it takes over from: the current one, even deleted (its id stays stored).
      const continues = current ?? store.sessionId() ?? store.previousSessionId();
      // Forgotten: no pointer, and lead.chat reads no chat from before now.
      if (forget) store.setForgotAt(new Date().toISOString());
      const previous = forget ? null : (current ?? store.previousSessionId());
      return startChat(ctx, project, previous, continues);
    },
  });
