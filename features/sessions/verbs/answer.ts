import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { ChatItem } from "../chat.ts";
import type { HostOf } from "../host.ts";

export const answer = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.answer",
    risk: "approve",
    // Ends or settles work, so it still runs while dev-hub shuts down.
    whileClosing: true,
    description:
      "Answers a pending permission request or question in a session (status waiting). For a " +
      "permission item, allow runs the tool call and deny refuses it, telling Claude `message`. " +
      "For a question item, allow sends `answers` (one per question) and deny tells Claude the " +
      "user chose not to answer. Returns the updated item. The user's call only (D17): " +
      "dev-hub's tools for agents never offer it and its server refuses agent callers. That " +
      "is dev-hub's own guarantee, not a sandbox: a session that already runs commands " +
      "without asking has the user's own power.",
    input: z.object({
      id: z.string().min(1).describe("The session holding the request, or its top-level session."),
      requestId: z
        .string()
        .min(1)
        .describe("The requestId of the pending permission or question item."),
      decision: z
        .enum(["allow", "deny"])
        .describe("allow: run the tool / send the answers; deny: refuse / decline to answer."),
      answers: z
        .record(z.string(), z.string())
        .optional()
        .describe(
          "For a question with decision allow: question text → answer (an option's label, " +
            'several labels joined with ", " for multiSelect, or the user\'s own words).',
        ),
      message: z
        .string()
        .optional()
        .describe("For deny: what to tell Claude instead, e.g. what to do differently."),
    }),
    output: z.object({ item: ChatItem.describe("The permission or question item, answered.") }),
    run: async (input, ctx) => ({ item: hostOf(ctx).answer(input) }),
  });
