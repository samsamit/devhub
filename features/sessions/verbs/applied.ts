import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { SessionSummary } from "../chat.ts";
import type { HostOf } from "../host.ts";

export const applied = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.applied",
    scope: { session: "id" },
    risk: "read",
    description:
      "The model and reasoning effort a running session's next turn uses, as its Claude Code " +
      "reports them: the session's own choice, a /model or /effort typed in its chat, or the " +
      "user's Claude Code settings. Null when the session isn't running (or is a subagent " +
      "inside its parent) or Claude Code doesn't say; sessions.commands then gives the " +
      "settings' defaults. Reads only.",
    input: z.object({
      id: z.string().min(1).describe("The session's id (from sessions.list)."),
    }),
    output: z.object({
      applied: z
        .object({
          model: z
            .string()
            .nullable()
            .describe("The canonical model id, e.g. claude-opus-5-5; null if not reported."),
          effort: SessionSummary.shape.effort.describe(
            "The effort sent with the next turn; null when none is sent or not reported.",
          ),
        })
        .nullable()
        .describe("What the session runs on now, or null when that isn't known."),
    }),
    run: async ({ id }, ctx) => ({ applied: await hostOf(ctx).applied(id) }),
  });
