import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { Run, Schedule } from "../contract.ts";
import { projectId, publicOf, scheduleId, scheduleIn } from "../schedules.ts";
import { createStore, RUNS_KEPT } from "../store.ts";

export const list = defineVerb({
  name: "schedules.list",
  scope: { project: "projectId" },
  risk: "read",
  description:
    "Lists the schedules: prompts dev-hub sends on a time rule, each starting a session in " +
    "its project when due. Each has its rule, the permission mode its sessions start in, " +
    "whether it is on, when it is next due and its latest run. Leave out projectId for every " +
    "project's schedules (a session's tools fill it in, or ask for it). For a schedule's " +
    "earlier runs use schedules.runs. Reads only.",
  input: z.object({
    projectId: z
      .string()
      .min(1)
      .optional()
      .describe("The project (an id from projects.list); omit for every project."),
  }),
  output: z.object({
    schedules: z.array(Schedule).describe("The schedules, by project, oldest first."),
  }),
  run: async (input, ctx) => ({
    schedules: createStore(ctx.db).list(input.projectId).map(publicOf),
  }),
});

/** How many runs schedules.runs returns when not told. */
const RUNS_DEFAULT = 20;

export const runs = defineVerb({
  name: "schedules.runs",
  scope: { project: "projectId" },
  risk: "read",
  description:
    "Lists a schedule's past runs, newest first: when each was due, how it went (started, " +
    "skipped, missed, waiting, failed), why, and the session it started. Read a run's work " +
    `with sessions.transcript on its sessionId. dev-hub keeps a schedule's last ${RUNS_KEPT} ` +
    "runs. Reads only.",
  input: z.object({
    projectId,
    scheduleId,
    limit: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe(`How many runs to return, newest first; ${RUNS_DEFAULT} when omitted.`),
  }),
  output: z.object({ runs: z.array(Run).describe("The runs, newest first.") }),
  run: async (input, ctx) => {
    const store = createStore(ctx.db);
    const { id } = scheduleIn(store, input.projectId, input.scheduleId);
    return { runs: store.runs(id, input.limit ?? RUNS_DEFAULT) };
  },
});
