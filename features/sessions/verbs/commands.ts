import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { SessionSummary } from "../chat.ts";
import type { HostOf } from "../host.ts";

export const commands = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.commands",
    scope: { project: "projectId" },
    risk: "read",
    description:
      "Lists what Claude Code offers in a project: its slash commands and skills (user, " +
      "project, plugin and built-in ones) and the models a session can use, as the user's own " +
      "`claude` reports them, and the model and effort a session uses when it sets none. " +
      "Run a command by sending a message that starts with /name " +
      "(then its arguments). Asks a live session in the project, else starts a short " +
      "`claude` there without a prompt or hooks (a few seconds; cached until refresh, or until `claude` is updated). Reads only.",
    input: z.object({
      projectId: z.string().min(1).describe("The project (an id from projects.list)."),
      refresh: z
        .boolean()
        .optional()
        .describe("Ask Claude Code again instead of using the cached list."),
    }),
    output: z.object({
      commands: z
        .array(
          z.object({
            name: z.string().describe("The command's name, without the leading slash."),
            description: z.string().describe("What it does."),
            argumentHint: z.string().describe('Its arguments, e.g. "<file>"; may be empty.'),
            builtin: z
              .boolean()
              .describe("Claude Code's own command or skill, not a user, project or plugin one."),
            skill: z
              .boolean()
              .describe(
                "A skill: /name anywhere in a message makes Claude load it. Otherwise a command " +
                  "that runs only when the message starts with it (e.g. /clear, /compact).",
              ),
          }),
        )
        .describe("Commands and skills, in Claude Code's order."),
      models: z
        .array(
          z.object({
            value: z.string().describe("Pass as sessions.configure's or sessions.start's model."),
            displayName: z.string().describe("The model's name to show."),
            description: z.string().describe("What it is good for."),
            resolvedModel: z
              .string()
              .nullable()
              .describe("The canonical model id the value stands for, when Claude Code says."),
            efforts: z
              .array(SessionSummary.shape.effort.unwrap())
              .describe("Effort levels the model supports; empty when it has none."),
          }),
        )
        .describe("Models a session can use."),
      defaults: z
        .object({
          model: z
            .string()
            .nullable()
            .describe("The canonical model id a session with model null runs on."),
          effort: SessionSummary.shape.effort.describe(
            "The effort a session with model and effort null runs at; null when none is sent.",
          ),
        })
        .describe(
          "What Claude Code applies to a session that sets no model or effort, as it reports " +
            "them for this project (the user's settings); null where it doesn't say.",
        ),
    }),
    run: async ({ projectId, refresh }, ctx) => await hostOf(ctx).commands(projectId, refresh),
  });
