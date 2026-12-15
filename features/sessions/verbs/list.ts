import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { SessionSummary } from "../chat.ts";
import type { HostOf } from "../host.ts";

export const list = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.list",
    scope: { project: "projectId" },
    risk: "read",
    description:
      "Lists the Claude Code sessions dev-hub started, oldest first, with their subsessions " +
      "(subagents; parentId links them). Each has a status: " +
      "running, waiting (needs an answer via sessions.answer), idle (ready for sessions.send), " +
      "stopped or error. Every session is listed, archived ones too (archivedAt is set); " +
      "archived filters: true only the archived top-level sessions, false leaves them and " +
      "their subsessions out. Reads only.",
    input: z.object({
      projectId: z
        .string()
        .optional()
        .describe("Only this project's sessions (an id from projects.list); omit for all."),
      archived: z
        .boolean()
        .optional()
        .describe(
          "true: only the archived sessions (sessions.archive); false: leave them and their subsessions out. Omit for all.",
        ),
    }),
    output: z.object({
      sessions: z.array(SessionSummary).describe("Sessions and subsessions, oldest first."),
    }),
    run: async ({ projectId, archived }, ctx) => ({
      sessions: hostOf(ctx).list(projectId, archived),
    }),
  });
