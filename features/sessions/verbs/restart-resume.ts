import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import type { HostOf } from "../host.ts";

const On = z
  .boolean()
  .describe(
    "On: when dev-hub starts, sessions its last shutdown cut off in a turn, or stopped while " +
      "they waited for the user, go on by themselves with a notice from dev-hub, 3 at a time.",
  );

export const restartResume = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.restartResume",
    risk: "read",
    scope: "free",
    description:
      "Whether sessions a restart cut off resume by themselves when dev-hub starts again (the " +
      "user's switch, off by default): those whose turn was running at shutdown, or that " +
      "waited for the user. Sessions the user stopped never resume.",
    input: z.object({}),
    output: z.object({ on: On }),
    run: async (_input, ctx) => ({ on: hostOf(ctx).restartResume() }),
  });

export const setRestartResume = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.setRestartResume",
    // It starts turns nobody asked for, in whatever mode a session runs in: the user's call.
    agents: false,
    risk: "write",
    scope: "free",
    description:
      "Turns resuming after a restart on or off: when on, dev-hub's next start resumes the " +
      "sessions its shutdown cut off. Only the user may call it, never an agent. Emits " +
      "sessions.restartResume.",
    input: z.object({ on: On }),
    output: z.object({ on: On }),
    run: async ({ on }, ctx) => ({ on: hostOf(ctx).setRestartResume(on) }),
  });
