import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { SessionSummary } from "../chat.ts";
import { rebuildSearchIndex, searchSessions } from "../search-index.ts";

export const search = defineVerb({
  name: "sessions.search",
  scope: { project: "projectId" },
  risk: "read",
  description:
    "Finds sessions and subsessions whose title or message text (the user's messages and " +
    "Claude's replies as dev-hub stored them) contains the query, ignoring case (ASCII " +
    "letters only in titles and in queries under three characters), through a full-text " +
    "index kept current as sessions stream. The most " +
    "recently changed come first, at most 50. Each hit carries a snippet of the first matching " +
    "message, or null when only the title matched. Reads only.",
  input: z.object({
    query: z.string().max(200).describe("Text to look for; blank finds nothing."),
    projectId: z.string().optional().describe("Only this project's sessions; omit for all."),
  }),
  output: z.object({
    results: z
      .array(
        z.object({
          session: SessionSummary,
          snippet: z
            .string()
            .nullable()
            .describe("Part of the first matching message, or null for a title match."),
        }),
      )
      .describe("Matching sessions, most recently changed first."),
  }),
  run: async ({ query, projectId }, ctx) => ({
    results: searchSessions(ctx.db, query, projectId),
  }),
});

export const rebuildSearch = defineVerb({
  name: "sessions.rebuildSearch",
  scope: "beyond",
  risk: "write",
  description:
    "Rebuilds sessions.search's full-text index from every session's stored messages, in all " +
    "projects. The index keeps itself current, so this is only for repair, e.g. after the " +
    "database was edited by hand. Returns how many messages it indexed.",
  input: z.object({}),
  output: z.object({ indexed: z.number().int().describe("Messages in the index.") }),
  run: async (_input, ctx) => ({ indexed: rebuildSearchIndex(ctx.db) }),
});
