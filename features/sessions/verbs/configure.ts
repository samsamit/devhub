import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { SessionSummary } from "../chat.ts";
import type { HostOf } from "../host.ts";

export const configure = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.configure",
    scope: { session: "id" },
    risk: "write",
    description:
      "Sets the model and/or reasoning effort of a session. A live session switches from its " +
      "next turn on (a turn already running keeps its model), and choosing a model in one started " +
      "before a `claude` update starts `claude` again with its next message, which ends its " +
      "background commands; a stopped or idle one uses them " +
      "when it resumes. null goes back to the user's Claude Code default; leave a field out " +
      "to keep it. sessions.commands lists the models a project offers and their effort " +
      "levels. Not for a subagent running inside its parent. Returns the session.",
    input: z.object({
      id: z.string().min(1).describe("The session's id (from sessions.list)."),
      model: z
        .string()
        .min(1)
        .nullable()
        .optional()
        .describe(
          "A model value from sessions.commands (an alias like sonnet or a full id), " +
            "or null for the default.",
        ),
      effort: SessionSummary.shape.effort
        .optional()
        .describe("low, medium, high or max, or null for the model's default."),
    }),
    output: z.object({ session: SessionSummary.describe("The session with its new settings.") }),
    run: async ({ id, model, effort }, ctx) => ({
      session: await hostOf(ctx).configure(id, { model, effort }),
    }),
  });
