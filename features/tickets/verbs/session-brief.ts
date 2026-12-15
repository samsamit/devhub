import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { LEAD_NAME, roomsIn } from "../rooms.ts";
import { mainLeadSession, startingFor, ticketBrief } from "../session-brief.ts";
import { call, linksStore, projectId, projectStore } from "../tickets.ts";

/** The verb that knows a ticket's workspace; absent while workspaces is off. */
const WORKSPACE_VERB = "workspaces.get";

export const sessionBrief = defineVerb({
  name: "tickets.sessionBrief",
  scope: { project: "projectId" },
  risk: "read",
  // Sessions calls it to build a session's system prompt; an agent has the text already.
  agents: false,
  description:
    "The ticket part of a session's brief (sessions.setBrief), from current data: the " +
    "ticket the session is on (directly, or through a linked room, as a member or its " +
    "lead), its key and title quoted as data, the project, the ticket's workspace and " +
    "branch when it has one, and where to read the rest (tickets_get). Null when the " +
    "session is on no ticket of the project. Sessions calls it at every launch and resume.",
  input: z.object({
    projectId,
    sessionId: z.string().min(1).describe("The session whose brief is built."),
    starting: z
      .string()
      .optional()
      .describe("The link key of the tickets.start that starts it, while that start runs."),
    roomId: z
      .string()
      .optional()
      .describe(
        "The room the session is a member of, with `member`: a member's first launch comes " +
          "before the room records its session.",
      ),
    member: z.string().optional().describe("The session's name in roomId."),
  }),
  output: z.object({
    brief: z.string().nullable().describe("The ticket's part of the brief, or null."),
  }),
  run: async ({ projectId: project, sessionId, starting, roomId, member: name }, ctx) => {
    const links = linksStore(ctx);
    let ticketId =
      links.linkOf(sessionId)?.ticketId ??
      (starting ? startingFor(ctx.db).get(starting) : undefined);
    let room: { title: string; lead: boolean } | null = null;
    if (!ticketId || links.projectOf(ticketId) !== project) {
      ticketId = undefined;
      for (const r of (await roomsIn(ctx, project)) ?? []) {
        const link = links.roomLink(r.id);
        // A closed room's members are done: a resumed one isn't told it is in the room.
        if (!link || r.status === "closed") continue;
        const member = r.members.find(
          (m) =>
            m.sessionId === sessionId ||
            (r.id === roomId && m.name === name && m.sessionId === null),
        );
        if (!member) continue;
        if (member.name === LEAD_NAME && sessionId === (await mainLeadSession(ctx))) break;
        ticketId = link.ticketId;
        room = { title: r.title, lead: member.name === LEAD_NAME };
        break;
      }
    }
    if (!ticketId || links.projectOf(ticketId) !== project) return { brief: null };
    const { store } = await projectStore(ctx, project);
    const ticket = store.get(ticketId);
    if (!ticket) return { brief: null };
    const { projects } = await call<{ projects: { id: string; name: string }[] }>(
      ctx,
      "projects.list",
      { includeHidden: true },
    );
    const workspace = ctx.verb?.(WORKSPACE_VERB)
      ? (
          await call<{ workspace: { path: string; branch: string | null } | null }>(
            ctx,
            WORKSPACE_VERB,
            { projectId: project, ticketId },
          )
        ).workspace
      : null;
    return {
      brief: ticketBrief({
        key: ticket.key,
        title: ticket.title,
        project: projects.find((p) => p.id === project)?.name ?? project,
        workspace,
        room,
      }),
    };
  },
});
