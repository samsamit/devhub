import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { Message, Room } from "../contract.ts";
import { roomIn } from "../rooms.ts";
import { createRoomsStore } from "../store.ts";
import { shortText } from "../summary.ts";

export const list = defineVerb({
  name: "rooms.list",
  scope: { project: "projectId" },
  risk: "read",
  description:
    "Lists rooms with their members (removed ones with removedAt) and status (open, paused, " +
    "closed; proposed for a proposal from before rooms were created at once, which waits " +
    "for the user to start or decline it), oldest first. rooms.upserted and rooms.removed " +
    "events carry changes. Reads only.",
  input: z.object({
    projectId: z
      .string()
      .min(1)
      .optional()
      .describe("Only this project's rooms; omit for every project's (the user's call only)."),
  }),
  output: z.object({ rooms: z.array(Room).describe("The rooms.") }),
  run: async ({ projectId }, ctx) => ({ rooms: createRoomsStore(ctx.db).list(projectId) }),
});

export const messages = defineVerb({
  name: "rooms.messages",
  scope: { project: "projectId" },
  risk: "read",
  description:
    "A room's log, oldest first, a page at a time: who posted each message to whom, the " +
    "message it answers (replyTo), and per recipient whether it was delivered, is waiting " +
    "(paused room or Claude's usage limit) or was not delivered. Members get only what is " +
    "addressed to them; read this for the rest. A long room is large: by default each long " +
    "message comes as its summary and start (truncated, with its full length); read those " +
    "first, then ask for the ones you need whole with `seqs`, or everything with `full`. " +
    "rooms.message events carry new and changed messages. Reads only.",
  input: z.object({
    projectId: z.string().min(1).describe("The room's project."),
    roomId: z.string().min(1).describe("The room."),
    after: z.number().int().min(0).optional().describe("Only messages after this seq."),
    limit: z.number().int().min(1).max(500).optional().describe("At most this many (200)."),
    full: z
      .boolean()
      .optional()
      .describe("Whole texts for every message; default false: long ones in short."),
    seqs: z
      .array(z.number().int().min(1))
      .min(1)
      .max(20)
      .optional()
      .describe("Exactly these messages (by seq, up to 20), whole; after and limit are ignored."),
  }),
  output: z.object({ messages: z.array(Message).describe("The page of the log.") }),
  run: async ({ projectId, roomId, after, limit, full, seqs }, ctx) => {
    const store = createRoomsStore(ctx.db);
    roomIn(store, projectId, roomId);
    if (seqs) return { messages: store.messagesBySeq(roomId, seqs) };
    const page = store.messages(roomId, after, limit);
    if (full) return { messages: page };
    return {
      messages: page.map((m) => {
        const short = shortText(m.text);
        return short.truncated ? { ...m, ...short, length: m.text.length } : m;
      }),
    };
  },
});
