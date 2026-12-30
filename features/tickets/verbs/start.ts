import { randomUUID } from "node:crypto";
import { defineVerb, VerbFailure, type VerbContext } from "@dev-hub/core";
import { z } from "zod";
import { firstPrompt } from "../block.ts";
import { DEFAULT_START, START_KINDS, type StartAs, type StartDoc } from "../customisations.ts";
import { startRoom, type StartedRoom } from "../rooms.ts";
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

const RoomStarted: z.ZodType<StartedRoom> = z.object({
  id: z.string().describe("The room's id."),
  title: z.string().describe("Its title."),
  status: z.string().describe("open; an existing room may also be proposed or paused."),
  members: z
    .array(z.object({ name: z.string(), sessionId: z.string().nullable() }))
    .describe("Its members and their sessions: at first only `lead`, its own lead."),
});

const input = z.object({
  projectId,
  ticketId: ticketRef,
  as: z
    .enum(START_KINDS)
    .optional()
    .describe(
      "session, or room: a room of its own lead, which adds members as the work needs them. " +
        "Omit for the project's setting (hub.customisations, tickets/start; session by " +
        "default), or for a session when model, effort or permissionMode is given.",
    ),
  prompt: z
    .string()
    .optional()
    .describe(
      "The person's message after the ticket; omit for 'Start work on this ticket.' (in a " +
        "room's goal: for the ticket alone).",
    ),
  model: z
    .string()
    .min(1)
    .nullable()
    .optional()
    .describe(
      "A session's model, from sessions.commands; omit or null for the user's default. Not for a room.",
    ),
  effort: z
    .enum(["low", "medium", "high", "xhigh", "max"])
    .nullable()
    .optional()
    .describe(
      "A session's reasoning effort; omit or null for the model's default. Not for a room.",
    ),
  permissionMode: z
    .enum(["default", "plan"])
    .optional()
    .describe(
      "default (asks before edits and commands) or plan (only reads and plans). Not for a room: " +
        "its members start in the user's start mode.",
    ),
});
type Input = z.infer<typeof input>;

/** What was asked that only a session takes. */
const sessionOnly = (asked: Input) => [
  ...(asked.model ? ["model"] : []),
  ...(asked.effort ? ["effort"] : []),
  ...(asked.permissionMode ? ["permissionMode"] : []),
];

/** A session or a room: as asked, else by what only a session takes, else the project's setting. */
async function kindOf(ctx: VerbContext, asked: Input): Promise<StartAs> {
  const own = sessionOnly(asked);
  if (asked.as === "room" && own.length > 0) {
    throw new VerbFailure(
      `${own.join(", ")} can't be set for a room, only for a session: leave it out, or start ` +
        'the ticket with as: "session"',
    );
  }
  if (asked.as) return asked.as;
  if (own.length > 0) return "session";
  if (!ctx.verb?.("hub.customisations")) return DEFAULT_START.as;
  const { customisations } = await call<{ customisations: { document: StartDoc }[] }>(
    ctx,
    "hub.customisations",
    { project: asked.projectId, feature: "tickets", name: "start" },
  );
  return customisations[0]?.document.as ?? DEFAULT_START.as;
}

export const start = defineVerb({
  name: "tickets.start",
  scope: { project: "projectId" },
  risk: "write",
  description:
    "Starts work on a ticket, in a session or a room (`as`; left out, the project's setting). " +
    "A session: a new one in the ticket's project whose first message " +
    "opens with the ticket block (its key, title, state and every field with a value; " +
    "links as paths or URLs, never the file's text), then the person's message. The " +
    "session is linked to the ticket, gets tickets_setFields and tickets_comment for that " +
    "ticket from its first turn, and is renamed `T-12 · <title>`. model, effort and permissionMode pass " +
    "on to sessions.start. When the project gives each ticket its own place (workspaces), the " +
    "session runs inside the ticket's workspace, made or reused first. Started by an agent, the session is that agent's (its " +
    "startedBy). A room: one titled `T-12 · <title>` with only its own lead, linked to the ticket, its " +
    "goal the ticket's brief (tickets.get) then the person's message; its lead adds members, who work in the ticket's " +
    "workspace. A ticket has one such room at a time: while it has one that isn't closed, that room comes " +
    "back with existing true and nothing is started or sent. The room reports to the user, not to " +
    "you: you aren't woken as it finishes, so follow it with rooms.list and rooms.messages. Refused while rooms or the lead is off, the lead " +
    "can't see the project, or you are a room's lead (start it with as session). Emits tickets.upserted. Returns the session at once (status starting), or the room.",
  input,
  output: z.object({
    session: Session.optional().describe("The new session, as sessions.start returns it."),
    room: RoomStarted.optional().describe("The room, when it started in one; then no session."),
    existing: z
      .literal(true)
      .optional()
      .describe(
        "True when the ticket's room was there already: nothing was started and prompt wasn't " +
          "sent (post it with rooms.post).",
      ),
  }),
  run: async (input, ctx) => {
    const { store, structure } = await projectStore(ctx, input.projectId);
    const ticket = ticketIn(store, input.projectId, input.ticketId);
    if ((await kindOf(ctx, input)) === "room") {
      return startRoom(ctx, input.projectId, ticket.id, input.prompt);
    }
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
