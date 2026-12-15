import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import type { Scheduler } from "../scheduler.ts";
import { projectId, removeSchedule, scheduleId, scheduleIn } from "../schedules.ts";
import { createStore } from "../store.ts";

export const remove = (scheduler: Scheduler) =>
  defineVerb({
    name: "schedules.delete",
    scope: { project: "projectId" },
    // A schedule's runs have no undo, as with deleting a session or a ticket (D17).
    risk: "approve",
    description:
      "Deletes a schedule with its list of past runs. The sessions its runs started stay in " +
      "the Sessions tree, and one still running goes on. To pause a schedule instead, use " +
      "schedules.setOn. Not undoable; the user's alone (agents can't call it). Emits " +
      "schedules.removed.",
    input: z.object({ projectId, scheduleId }),
    output: z.object({ id: z.string().describe("The deleted schedule's id.") }),
    run: async (input, ctx) => {
      const store = createStore(ctx.db);
      const schedule = scheduleIn(store, input.projectId, input.scheduleId);
      removeSchedule(ctx, store, schedule);
      scheduler.arm();
      return { id: schedule.id };
    },
  });
