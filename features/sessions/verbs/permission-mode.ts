import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { PermissionMode, SessionSummary } from "../chat.ts";
import type { HostOf } from "../host.ts";

export const setPermissionMode = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.setPermissionMode",
    // Changing what Claude may do without asking is the user's call (D17).
    risk: "approve",
    description:
      "Sets a session's permission mode: what Claude may do without asking the user. A live " +
      "session switches at once, the running turn included; a stopped or idle one resumes " +
      "in it. The session keeps its mode. Not for a subagent running inside its parent " +
      "(it runs in its parent's mode). Returns the session. The user's call only (D17): " +
      "dev-hub's tools for agents never offer it and its server refuses agent callers. That " +
      "is dev-hub's own guarantee, not a sandbox: a session that already runs commands " +
      "without asking has the user's own power.",
    input: z.object({
      id: z.string().min(1).describe("The session's id (from sessions.list)."),
      mode: PermissionMode,
    }),
    output: z.object({ session: SessionSummary.describe("The session in its new mode.") }),
    run: async ({ id, mode }, ctx) => ({
      session: await hostOf(ctx).setPermissionMode(id, mode),
    }),
  });
