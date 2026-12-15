import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { SessionSummary, type SessionsEvent } from "../chat.ts";
import { createHousekeeping } from "../housekeeping.ts";

export const rename = defineVerb({
  name: "sessions.rename",
  scope: { session: "id" },
  risk: "write",
  description:
    "Gives a session or subsession the user's own title. It is kept apart from the automatic " +
    "title (the first prompt or the subagent's description), so it survives later changes; an " +
    "empty title brings the automatic one back. Returns the session.",
  input: z.object({
    id: z.string().min(1).describe("The session's id (from sessions.list)."),
    title: z.string().max(200).describe("The new title; empty to go back to the automatic one."),
  }),
  output: z.object({ session: SessionSummary.describe("The session with its new title.") }),
  run: async ({ id, title }, ctx) => {
    const session = createHousekeeping(ctx.db).rename(id, title);
    ctx.emit({ type: "sessions.upserted", session } satisfies SessionsEvent);
    return { session };
  },
});
