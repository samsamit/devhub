import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { call, createLeadStore, leadChat, leadSessionState } from "../lead.ts";
import { createRoomLeadStore, roomLeadOf } from "../room-lead.ts";
import { createWakeStore } from "../wake.ts";

type Summary = {
  id: string;
  projectId: string;
  parentId: string | null;
  title: string;
  status: string;
  startedBy?: string | null;
  archivedAt?: string | null;
  updatedAt: string;
};

export const status = defineVerb({
  name: "lead.status",
  risk: "read",
  scope: "free",
  description:
    "Where the lead stands: its current chat, the chat before it (read it with lead.chat), " +
    "and the sessions any lead chat started (with sessions_start) that are still there, i.e. " +
    "not stopped, in the projects the lead may see, with their status. Call it in a new chat " +
    "or after a compaction to know which work is under way. reportsToLead says whether a " +
    "session's or room's turns still wake you: false once the user wrote in that session or " +
    "posted in that room, true again once you send there. Called by a room lead: no chats, " +
    "no rooms, and only the sessions that room lead started.",
  input: z.object({}),
  output: z.object({
    chat: z
      .object({
        sessionId: z.string().describe("The lead's current session."),
        status: z.string().describe("Its status (starting, running, waiting, idle, ...)."),
      })
      .nullable()
      .describe("The lead's current chat; null before the lead started."),
    previousChat: z
      .string()
      .nullable()
      .describe("The session of the chat before this one; null for none or after a forget."),
    sessions: z
      .array(
        z.object({
          id: z.string().describe("The session's id."),
          title: z.string().describe("Its title."),
          projectId: z.string().describe("Its project."),
          status: z
            .string()
            .describe("running, waiting (needs the user), idle (its turn ended), or error."),
          startedBy: z.string().describe("The lead chat that started it."),
          updatedAt: z.string().describe("ISO timestamp of its last change."),
          reportsToLead: z
            .boolean()
            .describe(
              "Whether its turns wake you: false once the user wrote in it, until you send there.",
            ),
        }),
      )
      .describe("Sessions the lead started that aren't stopped, oldest first."),
    rooms: z
      .array(
        z.object({
          roomId: z.string().describe("The room."),
          title: z.string().describe("Its title."),
          sessionId: z.string().describe("Its own lead's session."),
          reportsToLead: z
            .boolean()
            .describe(
              "Whether its lead reports to you: false once the user posted in the room (or " +
                "started it), until you post there as main-lead.",
            ),
        }),
      )
      .describe("Open rooms in the projects the lead may see, with their own leads."),
  }),
  run: async (_input, ctx) => {
    const store = createLeadStore(ctx.db);
    const wake = createWakeStore(ctx.db);
    const reportsToLead = (id: string) => wake.driver(id) !== "user";
    const roomLead = roomLeadOf(ctx);
    if (roomLead) {
      // Unticked for the lead: the room lead reaches nothing there, its own sessions included.
      if (!store.visible().includes(roomLead.projectId)) {
        return { chat: null, previousChat: null, sessions: [], rooms: [] };
      }
      const { sessions } = await call<{ sessions: Summary[] }>(ctx, "sessions.list", {
        projectId: roomLead.projectId,
      });
      return {
        chat: null,
        previousChat: null,
        sessions: sessions.flatMap((s) =>
          s.parentId === null && s.startedBy === roomLead.sessionId && s.status !== "stopped"
            ? [
                {
                  id: s.id,
                  title: s.title,
                  projectId: s.projectId,
                  status: s.status,
                  startedBy: s.startedBy,
                  updatedAt: s.updatedAt,
                  // Its turns wake no one: a room lead gets no wakes.
                  reportsToLead: false,
                },
              ]
            : [],
        ),
        rooms: [],
      };
    }
    const leadProject = store.projectId();
    const visible = new Set(store.visible());
    const { sessions } = await call<{ sessions: Summary[] }>(ctx, "sessions.list", {});
    const chats = new Set(sessions.filter((s) => s.projectId === leadProject).map((s) => s.id));
    const started = sessions.flatMap((s) =>
      s.parentId === null &&
      !s.archivedAt &&
      s.startedBy &&
      chats.has(s.startedBy) &&
      visible.has(s.projectId) &&
      s.status !== "stopped"
        ? [
            {
              id: s.id,
              title: s.title,
              projectId: s.projectId,
              status: s.status,
              startedBy: s.startedBy,
              updatedAt: s.updatedAt,
              reportsToLead: reportsToLead(s.id),
            },
          ]
        : [],
    );
    const rooms = createRoomLeadStore(ctx.db)
      .open()
      .filter((l) => visible.has(l.projectId))
      .map((l) => ({
        roomId: l.roomId,
        title: l.title,
        sessionId: l.sessionId,
        reportsToLead: reportsToLead(l.sessionId),
      }));
    const chat = leadProject ? await leadSessionState(ctx) : null;
    return {
      chat: chat ? { sessionId: chat.id, status: chat.status } : null,
      previousChat: store.previousSessionId(),
      sessions: started,
      rooms,
    };
  },
});

type Item = { kind: string; text?: string; at: string };

export const chat = defineVerb({
  name: "lead.chat",
  risk: "read",
  scope: "free",
  description:
    "Reads one of the lead's own chats: the user's messages and the lead's replies, oldest " +
    "first. Without `id`, the chat before the current one (lead.status's previousChat). Only " +
    "lead chats, and none the user told the lead to forget (a chat from before their last " +
    '"New chat, forget this one"); for other sessions use sessions.transcript.',
  input: z.object({
    id: z
      .string()
      .min(1)
      .optional()
      .describe("A lead chat's session id; omit for the previous chat."),
  }),
  output: z.object({
    sessionId: z.string().describe("The chat's session."),
    createdAt: z.string().describe("When it started (ISO timestamp)."),
    messages: z
      .array(
        z.object({
          from: z.enum(["user", "lead"]).describe("Who wrote it."),
          text: z.string().describe("What they wrote (Markdown)."),
          at: z.string().describe("ISO timestamp."),
        }),
      )
      .describe("Its messages, oldest first."),
  }),
  run: async ({ id }, ctx) => {
    if (roomLeadOf(ctx)) throw new VerbFailure("the lead's chats aren't a room lead's to read");
    const sessionId = id ?? createLeadStore(ctx.db).previousSessionId();
    if (!sessionId) throw new VerbFailure("there is no previous lead chat");
    const found = await leadChat(ctx, sessionId);
    if (!found) throw new VerbFailure(`session ${sessionId} isn't one of the lead's chats`);
    const forgotAt = createLeadStore(ctx.db).forgotAt();
    if (forgotAt && found.createdAt < forgotAt) {
      throw new VerbFailure(
        `the user asked you to forget chat ${sessionId}: it started before their last ` +
          '"New chat, forget this one"',
      );
    }
    const { session, items } = await call<{ session: { createdAt: string }; items: Item[] }>(
      ctx,
      "sessions.transcript",
      { id: sessionId },
    );
    const messages = items.flatMap((i) =>
      (i.kind === "user" || i.kind === "assistant") && i.text
        ? [
            {
              from: i.kind === "user" ? ("user" as const) : ("lead" as const),
              text: i.text,
              at: i.at,
            },
          ]
        : [],
    );
    return { sessionId, createdAt: session.createdAt, messages };
  },
});
