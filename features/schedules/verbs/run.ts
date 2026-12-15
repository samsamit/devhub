import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { Run, Schedule } from "../contract.ts";
import type { Scheduler } from "../scheduler.ts";
import { projectId, publicOf, refuseLooseSchedule, scheduleId, scheduleIn } from "../schedules.ts";
import { createStore } from "../store.ts";

export const run = (scheduler: Scheduler) =>
  defineVerb({
    name: "schedules.run",
    scope: { project: "projectId" },
    risk: "write",
    description:
      "Runs a schedule now: starts a session in its project with its prompt, in its " +
      "permission mode, without waiting for the due time and whether it is on or off. The " +
      "due time stays as it is. Refused while the schedule's previous run still works or " +
      "waits for the user, or an earlier run waits for Claude's usage limit; fails with the " +
      "reason when the session can't start. An agent can't run a schedule the user put in a " +
      "permission mode looser than default or plan. Emits schedules.upserted. Returns the " +
      "schedule and the run, whose sessionId is the new session.",
    input: z.object({ projectId, scheduleId }),
    output: z.object({
      schedule: Schedule.describe("The schedule, with this run as its lastRun."),
      run: Run.describe("The run just started."),
    }),
    run: async (input, ctx) => {
      const store = createStore(ctx.db);
      const schedule = scheduleIn(store, input.projectId, input.scheduleId);
      refuseLooseSchedule(ctx, schedule);
      // Checked again when its turn comes: the schedule may change while a tick runs.
      const started = await scheduler.runNow(ctx, schedule.id, (s) => refuseLooseSchedule(ctx, s));
      const now = store.get(schedule.id);
      if (!now) throw new VerbFailure(`the schedule ${schedule.id} was deleted`);
      return { schedule: publicOf(now), run: started };
    },
  });
