// Scheduled prompts (D19, docs/specs/schedules.md): a schedule is a name, a
// project, a prompt and a time rule; when it is due, dev-hub starts a session
// in that project with that prompt, whether or not a browser is open.
// `createSchedulesFeature` takes the clock in tests.

import { defineFeature, type Clock } from "@dev-hub/core";
import { createScheduler } from "./scheduler.ts";
import { removeSchedule } from "./schedules.ts";
import { createStore, migrations } from "./store.ts";
import { create } from "./verbs/create.ts";
import { remove } from "./verbs/delete.ts";
import { list, runs } from "./verbs/list.ts";
import { run } from "./verbs/run.ts";
import { setOn, update } from "./verbs/update.ts";

export function createSchedulesFeature(options: { clock?: Clock } = {}) {
  const scheduler = createScheduler(options.clock);
  return defineFeature({
    name: "schedules",
    description:
      "Schedules: prompts dev-hub sends on a time rule. A schedule is a name, a project, a " +
      "prompt and a rule (every N minutes, or at a time of day on every day or chosen " +
      "weekdays, in the machine's local time). When it is due, dev-hub starts a new session " +
      "in the project with the prompt, whether or not anyone has dev-hub open, so the work " +
      "is there to review. Find them with schedules.list and a schedule's past runs, each " +
      "linked to its session, with schedules.runs. Add one with schedules.create, change it " +
      "with schedules.update, switch it with schedules.setOn, run it at once with " +
      "schedules.run. A due time is skipped while the previous run still works, held until " +
      "Claude's usage limit resets, and never replayed after dev-hub was stopped. A " +
      "schedule's sessions start in its permission mode: default (a run waits for the user " +
      "at the first edit or command that needs an OK) or plan; looser modes, which let runs " +
      "work unattended, are the user's alone to set, and a schedule in one takes changes " +
      "from the user only. Deleting (schedules.delete) is the user's.",
    summary: "Scheduled prompts: sessions that start on a time rule, ready to review.",
    requires: ["projects", "sessions"],
    verbs: [
      list,
      runs,
      create(scheduler),
      update(scheduler),
      setOn(scheduler),
      run(scheduler),
      remove(scheduler),
    ],
    migrations,
    start: (ctx) => scheduler.start(ctx),
    stop: () => scheduler.stop(),
    on: {
      // A removed project takes its schedules with it (spec 3).
      "projects.removed": (event, ctx) => {
        const store = createStore(ctx.db);
        for (const schedule of store.list(String(event.id))) removeSchedule(ctx, store, schedule);
        scheduler.arm();
      },
      // A switch to an account with room starts the runs held for the old one's reset.
      "sessions.account": () => scheduler.accountChanged(),
    },
  });
}

export default createSchedulesFeature();
