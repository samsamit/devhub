import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { ChatItem } from "../chat.ts";
import type { HostOf } from "../host.ts";

export const pending = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.pending",
    // Reads what sessions.transcript already shows, so the same callers may ask: an
    // agent sees the requests of its own projects, and still can't answer one (D17).
    scope: { project: "projectId" },
    risk: "read",
    description:
      "Lists every permission request and question that waits for the user right now, across " +
      "sessions, subsessions (subagents) and room members, oldest first: the session holding " +
      "it and the request itself (what Claude asks, a question's options, the requestId). " +
      "Use it to see what the user has to decide without reading each transcript. Only the " +
      "user answers, with sessions.answer; a request leaves the list once answered or when " +
      "its session stops. Live changes arrive as sessions.item events. Reads only.",
    input: z.object({
      projectId: z
        .string()
        .optional()
        .describe("Only this project's requests (an id from projects.list); omit for all."),
    }),
    output: z.object({
      requests: z
        .array(
          z.object({
            sessionId: z
              .string()
              .describe("The session or subsession that asks; sessions.answer takes it as id."),
            item: ChatItem.describe("The pending permission or question item, as in a transcript."),
          }),
        )
        .describe("The unanswered requests, oldest first."),
    }),
    run: async ({ projectId }, ctx) => ({ requests: hostOf(ctx).pending(projectId) }),
  });
