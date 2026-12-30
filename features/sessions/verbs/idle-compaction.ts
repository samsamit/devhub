import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import type { HostOf } from "../host.ts";
import { IdleCompactionSettings } from "../idle-compaction.ts";

const Output = z.object({
  settings: IdleCompactionSettings.describe("The idle compaction settings now."),
});

export const idleCompaction = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.idleCompaction",
    risk: "read",
    scope: "free",
    description:
      "The user's idle compaction settings: whether dev-hub compacts a live dev-hub agent's session " +
      "(one with a profile, such as a lead, or a role, such as a room member; never an " +
      "ordinary session) that sat idle `idleMinutes` with at least `minTokens` in context, so its next " +
      "turn sends a summary before the one-hour prompt cache expires. Never mid-turn or while " +
      "it waits for the user; once per idle stretch. On, 50 minutes and 120k tokens by default.",
    input: z.object({}),
    output: Output,
    run: async (_input, ctx) => ({ settings: hostOf(ctx).idleCompaction() }),
  });

export const setIdleCompaction = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.setIdleCompaction",
    // It runs turns in sessions nobody asked to, and a summary loses detail: the user's call.
    agents: false,
    risk: "write",
    scope: "free",
    description:
      "Changes the idle compaction settings; fields left out stay. Applies at once to sessions " +
      "idle now. Only the user may call it, never an agent. Emits sessions.idleCompaction.",
    input: IdleCompactionSettings.partial(),
    output: Output,
    run: async (patch, ctx) => ({ settings: hostOf(ctx).setIdleCompaction(patch) }),
  });
