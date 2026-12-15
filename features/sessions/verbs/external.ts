import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { ChatItem, ExternalSession, SessionSummary } from "../chat.ts";
import type { External } from "../external.ts";

const claudeSessionId = z
  .string()
  .min(1)
  .describe("Claude Code's session id (from sessions.external).");
const projectId = z.string().min(1).describe("The project (an id from projects.list).");

export const externalVerbs = (external: External) => [
  defineVerb({
    name: "sessions.external",
    scope: { project: "projectId" },
    description:
      "Lists Claude Code sessions in a project's folder that dev-hub didn't start (from the " +
      "terminal, the desktop app or another tool), newest first, as Claude Code records them: " +
      "title (its summary or first prompt), last activity and git branch. Read one with " +
      "sessions.externalTranscript; continue one in dev-hub with sessions.adopt (it then " +
      "leaves this list). Reads only.",
    risk: "read",
    input: z.object({
      projectId,
      limit: z
        .number()
        .int()
        .min(1)
        .max(200)
        .optional()
        .describe("At most this many, newest first (default 50)."),
      refresh: z
        .boolean()
        .optional()
        .describe("Read Claude Code's session list again instead of a copy up to 5 s old."),
    }),
    output: z.object({
      sessions: z.array(ExternalSession).describe("Outside sessions, newest first."),
    }),
    run: async (input, ctx) => ({
      sessions: await external.list(ctx, input.projectId, input.limit ?? 50, input.refresh),
    }),
  }),
  defineVerb({
    name: "sessions.externalTranscript",
    scope: { project: "projectId" },
    description:
      "Returns a Claude Code session started outside dev-hub (from sessions.external) as chat " +
      "items, read-only: the user's prompts, Claude's text and thinking, and tool calls with " +
      "their results. Subagents show as their Agent call only. Long sessions return their " +
      "latest items with a notice in front (truncated: true). Reads only.",
    risk: "read",
    input: z.object({ claudeSessionId, projectId }),
    output: z.object({
      session: ExternalSession.describe("The outside session."),
      items: z.array(ChatItem).describe("Its chat items, oldest first."),
      truncated: z.boolean().describe("True when earlier items were left out."),
    }),
    run: async (input, ctx) =>
      await external.transcript(ctx, input.projectId, input.claudeSessionId),
  }),
  defineVerb({
    name: "sessions.adopt",
    scope: { project: "projectId" },
    description:
      "Continues a Claude Code session started outside dev-hub (from sessions.external) in " +
      "dev-hub, as a copy: Claude Code forks it into a new session with the same history, and " +
      "that copy becomes a dev-hub session (idle, titled like the original plus " +
      '"(continued)", with forkedFrom set to the original\'s id, its transcript starting with ' +
      "the original's history and a notice). The original stays as it was in the terminal, so " +
      "two processes never write one transcript, and leaves sessions.external. Send to the " +
      "returned session with sessions.send.",
    risk: "write",
    input: z.object({ claudeSessionId, projectId }),
    output: z.object({ session: SessionSummary.describe("The new dev-hub session (the copy).") }),
    run: async (input, ctx) => ({
      session: await external.adopt(ctx, input.projectId, input.claudeSessionId),
    }),
  }),
];
