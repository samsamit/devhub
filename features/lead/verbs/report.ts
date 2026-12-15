// A trigger's report to the lead (docs/specs/triggers.md 6): the triggers
// feature calls it from its own actions; the person's own, never an agent's.

import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import type { Wake } from "../wake.ts";

const TEXT_MAX = 1500;

export const report = (wake: Wake) =>
  defineVerb({
    name: "lead.report",
    risk: "write",
    agents: false,
    scope: { project: "projectId" },
    description:
      "Tells the main lead, in its next wake, what a trigger did: one report per trigger run, " +
      "worded as a trigger's report, not a session's. It goes out with the other reports " +
      "after the settle window (a burst is one wake), once the lead is idle and Claude's " +
      "usage limit allows, and counts toward the wakes in a row without the user. Kept only " +
      "for a project the lead sees and while the lead's wakes are on; told: false says why " +
      "not. The triggers feature calls it; only the user may call it, not an agent.",
    input: z.object({
      projectId: z.string().min(1).describe("The project the trigger's item is in."),
      runId: z
        .string()
        .min(1)
        .describe("The trigger run it reports; a second report of the same run replaces it."),
      trigger: z.string().min(1).max(200).describe("The trigger's name."),
      text: z.string().min(1).max(TEXT_MAX).describe("What the lead is told."),
    }),
    output: z.object({
      told: z.boolean().describe("Whether it is kept for the lead's next wake."),
      reason: z.string().optional().describe("Why not, when told is false."),
    }),
    run: async ({ projectId, runId, trigger, text }, ctx) => {
      const result = await wake.triggerReport(ctx, { runId, projectId, title: trigger, text });
      return result.told ? { told: true } : { told: false, reason: result.reason };
    },
  });
