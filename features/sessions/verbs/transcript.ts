import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { ChatItem, SessionSummary } from "../chat.ts";
import type { HostOf } from "../host.ts";

export const transcript = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.transcript",
    scope: { session: "id" },
    risk: "read",
    description:
      "Returns one session's (or subsession's) transcript as chat items in order: user and " +
      "assistant messages, thinking, tool calls with results, permission requests and questions " +
      "(with the requestId to answer), notices and turn results. Live changes then arrive as " +
      "sessions.item and sessions.delta events. Reads only.",
    input: z.object({
      id: z.string().min(1).describe("The session's id (from sessions.list)."),
    }),
    output: z.object({
      session: SessionSummary.describe("The session itself."),
      items: z.array(ChatItem).describe("Its chat items, oldest first."),
    }),
    run: async ({ id }, ctx) => hostOf(ctx).transcript(id),
  });
