import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { PermissionModeSchema, Schedule } from "../contract.ts";
import { nextDue, Rule, tidyRule } from "../rule.ts";
import type { Scheduler } from "../scheduler.ts";
import { call, projectId, refuseLooseChoice, upserted } from "../schedules.ts";
import { createStore } from "../store.ts";

export const name = z.string().trim().min(1).max(200).describe("What the user calls it.");
export const prompt = z
  .string()
  .min(1)
  .describe(
    "The first message of each run's session: what the run is for and everything it needs, " +
      "since each run is a new session that knows nothing of the runs before it. Written as " +
      "for sessions.start: it may start with a /command and mention @files.",
  );

export const create = (scheduler: Scheduler) =>
  defineVerb({
    name: "schedules.create",
    scope: { project: "projectId" },
    risk: "write",
    description:
      "Adds a schedule: from then on dev-hub starts a new session in the project with the " +
      "prompt each time the rule is due, whether or not anyone has dev-hub open. A due time " +
      "is skipped while the schedule's previous run still works, held until Claude's usage " +
      "limit resets, and never replayed after dev-hub was stopped. It is on at once unless " +
      "`on` is false. Sessions start in the default permission mode (they wait for the user " +
      "at the first edit or command that needs an OK) or plan; a looser mode is the user's " +
      "alone to choose, and an agent's call with one is refused. Made from a session's own " +
      "dev-hub tools, the schedule's sessions record that session as their startedBy. Emits " +
      "schedules.upserted. Returns the schedule with its first due time.",
    input: z.object({
      projectId,
      name,
      prompt,
      rule: Rule,
      permissionMode: PermissionModeSchema.optional(),
      on: z.boolean().optional().describe("false to create it switched off; on when omitted."),
    }),
    output: z.object({ schedule: Schedule.describe("The new schedule.") }),
    run: async (input, ctx) => {
      refuseLooseChoice(ctx, input.permissionMode);
      const { projects } = await call<{ projects: { id: string }[] }>(ctx, "projects.list", {
        includeHidden: true,
      });
      if (!projects.some((p) => p.id === input.projectId)) {
        throw new VerbFailure(`there is no project ${input.projectId}; see projects.list`);
      }
      const now = scheduler.now();
      const on = input.on ?? true;
      const rule = tidyRule(input.rule);
      const stored = createStore(ctx.db).insert(
        {
          projectId: input.projectId,
          name: input.name,
          prompt: input.prompt,
          rule,
          permissionMode: input.permissionMode ?? "default",
          on,
          nextAt: on ? new Date(nextDue(rule, now)).toISOString() : null,
          // Only from the calling session's own tools: never an input (as sessions.start's startedBy).
          createdBy: ctx.session ?? null,
        },
        new Date(now).toISOString(),
      );
      scheduler.arm();
      return { schedule: upserted(ctx, stored) };
    },
  });
