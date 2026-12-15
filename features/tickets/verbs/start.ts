import { randomUUID } from "node:crypto";
import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { firstPrompt } from "../block.ts";
import { briefSource, startingFor } from "../session-brief.ts";
import {
  asUser,
  bindingsOf,
  briefOf,
  call,
  projectId,
  projectStore,
  ticketIn,
  ticketRef,
  upserted,
} from "../tickets.ts";

/** The verb that makes or reuses a ticket's workspace; absent while workspaces is off. */
const WORKSPACE_VERB = "workspaces.ensure";

const Session = z.object({
  id: z.string().describe("The session's id."),
  title: z.string().describe("Its title."),
  status: z.string().describe("Its status (starting at first)."),
});

export const start = defineVerb({
  name: "tickets.start",
  scope: { project: "projectId" },
  risk: "write",
  description:
    "Starts work on a ticket: a new session in the ticket's project whose first message " +
    "opens with the ticket block (its key, title, state and every field with a value; " +
    "links as paths or URLs, never the file's text), then the person's message. The " +
    "session is linked to the ticket, gets tickets_setFields and tickets_comment for that " +
    "ticket from its first turn, and is renamed `T-12 · <title>`. model, effort and permissionMode pass " +
    "on to sessions.start. When the project gives each ticket its own place (workspaces), the " +
    "session runs inside the ticket's workspace, made or reused first. Started by an agent, the session is that agent's (its " +
    "startedBy). Emits tickets.upserted. Returns the session at once (status starting).",
  input: z.object({
    projectId,
    ticketId: ticketRef,
    prompt: z
      .string()
      .optional()
      .describe("The person's message after the ticket; omit for 'Start work on this ticket.'"),
    model: z
      .string()
      .min(1)
      .nullable()
      .optional()
      .describe("A model value from sessions.commands; omit or null for the user's default."),
    effort: z
      .enum(["low", "medium", "high", "xhigh", "max"])
      .nullable()
      .optional()
      .describe("Reasoning effort; omit or null for the model's default."),
    permissionMode: z
      .enum(["default", "plan"])
      .optional()
      .describe("default (asks before edits and commands) or plan (only reads and plans)."),
  }),
  output: z.object({ session: Session.describe("The new session, as sessions.start returns it.") }),
  run: async (input, ctx) => {
    const { store, structure } = await projectStore(ctx, input.projectId);
    const ticket = ticketIn(store, input.projectId, input.ticketId);
    // The ticket's own place to work, by the project's setting (workspaces.md 4): made or
    // reused first, so a failure starts nothing. Asked as the caller it is.
    const workspace = ctx.verb?.(WORKSPACE_VERB)
      ? (
          await call<{ workspace: { path: string; branch: string | null } | null }>(
            ctx,
            WORKSPACE_VERB,
            { projectId: input.projectId, ticketId: ticket.id },
          )
        ).workspace
      : null;
    const { brief } = await briefOf(ctx, store, structure, ticket);
    // Made before the start: the session has no id yet, and its first turn needs the binding.
    const key = randomUUID();
    // Its first launch reads the ticket by this key: the link comes after the start.
    const pending = startingFor(ctx.db);
    pending.set(key, ticket.id);
    const { session } = await call<{ session: z.infer<typeof Session> }>(
      asUser(ctx),
      "sessions.start",
      {
        projectId: input.projectId,
        prompt: firstPrompt(brief, input.prompt, workspace),
        ...(workspace ? { directory: workspace.path } : {}),
        ...(input.model !== undefined ? { model: input.model } : {}),
        ...(input.effort !== undefined ? { effort: input.effort } : {}),
        ...(input.permissionMode ? { permissionMode: input.permissionMode } : {}),
        boundVerbs: bindingsOf(input.projectId, ticket.id, key),
        // The key, title and workspace in its system prompt, which compaction keeps (T-63).
        ...(ctx.verb?.("sessions.setBrief") ? { briefs: [briefSource(input.projectId, key)] } : {}),
      },
    ).finally(() => pending.delete(key));
    // Right after the start returns, before Claude can call a tool. A ticket deleted
    // meanwhile leaves the session running unlinked, its tool refusing.
    if (store.link(session.id, ticket.id, key)) {
      const linked = store.get(ticket.id);
      if (linked) upserted(ctx, linked);
    }
    try {
      // Fits sessions.rename's 200 characters: a title has at most 180.
      const renamed = await call<{ session: z.infer<typeof Session> }>(ctx, "sessions.rename", {
        id: session.id,
        title: `${ticket.key} · ${store.get(ticket.id)?.title ?? ticket.title}`,
      });
      return { session: renamed.session };
    } catch {
      // The session works without the title.
      return { session };
    }
  },
});
