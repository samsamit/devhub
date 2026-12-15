import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import type { HostOf } from "../host.ts";

export const remove = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.remove",
    // Deleting history is the user's call: agents never get it (D17).
    risk: "approve",
    description:
      "Deletes a session and its subsessions from dev-hub, stopping any of them that still " +
      "run. Only dev-hub's index and stored transcript go: Claude Code's own transcript in " +
      "~/.claude stays, so `claude --resume <claudeSessionId>` in a terminal still works. " +
      "Emits sessions.removed for each id. Not undoable in dev-hub; confirm with the user first.",
    input: z.object({
      id: z.string().min(1).describe("The session's id (from sessions.list)."),
    }),
    output: z.object({
      removed: z
        .array(z.string())
        .describe("The ids deleted: subsessions first, the session last."),
    }),
    run: async ({ id }, ctx) => ({ removed: await hostOf(ctx).remove(id) }),
  });
