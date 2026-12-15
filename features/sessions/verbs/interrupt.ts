import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { SessionSummary } from "../chat.ts";
import type { HostOf } from "../host.ts";

export const interrupt = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.interrupt",
    scope: { session: "id" },
    risk: "write",
    // Ends or settles work, so it still runs while dev-hub shuts down.
    whileClosing: true,
    description:
      "Interrupts what Claude is doing in a session (Esc in Claude Code): the current turn " +
      "ends, unanswered permission requests and questions are denied, and the session stays " +
      "live, ready for the next sessions.send. Unlike sessions.stop it keeps the `claude` " +
      "process. Does nothing when no turn is running. Not for a subagent running inside its " +
      "parent (sessions.stop stops one). Returns the session.",
    input: z.object({
      id: z.string().min(1).describe("The session's id (from sessions.list)."),
    }),
    output: z.object({ session: SessionSummary.describe("The session after the interrupt.") }),
    run: async ({ id }, ctx) => ({ session: await hostOf(ctx).interrupt(id) }),
  });
