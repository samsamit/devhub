import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { Notice, Run, Trigger } from "../contract.ts";
import { definitionOf } from "../hash.ts";
import { canonical } from "../hash.ts";
import { createStore } from "../store.ts";
import {
  isAgent,
  mustNameProject,
  projectId,
  publicOf,
  triggerId,
  triggerIn,
} from "../triggers.ts";
import { meaningsHash } from "../hash.ts";
import { CommandState } from "../contract.ts";
import { projectsOf } from "../env.ts";
import { commandStates } from "./command.ts";
import { meaningsOf } from "./update.ts";

const optionalProject = projectId
  .optional()
  .describe(
    "One project's own triggers (an id from projects.list). null: those for all projects. " +
      "Left out: every trigger of every project. An agent must name its project.",
  );

export const list = defineVerb({
  name: "triggers.list",
  scope: { project: "projectId" },
  risk: "read",
  description:
    "Lists triggers, oldest first, each with its state (off, on, or paused with the reason), " +
    "its definitionHash, whether the user approved it as it is, and its latest run; and the " +
    "notices the user has not dismissed. A project's list holds the triggers made for it; " +
    "those for all projects are the user's, listed with projectId null or none. Reads only.",
  input: z.object({ projectId: optionalProject }),
  output: z.object({
    triggers: z.array(Trigger).describe("The triggers."),
    notices: z.array(Notice).describe("What triggers told the user and they have not dismissed."),
  }),
  run: async ({ projectId }, ctx) => {
    mustNameProject(ctx, projectId);
    const store = createStore(ctx.db);
    const all =
      projectId === undefined
        ? store.list()
        : store.list().filter((t) => t.projectId === projectId);
    const ids = new Set(all.map((t) => t.id));
    // An agent hears of its project's triggers only, not of what an all-projects trigger told about it.
    const notices = store
      .notices()
      .filter((n) =>
        projectId === undefined ? true : n.projectId === projectId || ids.has(n.triggerId),
      )
      .filter((n) => !isAgent(ctx) || ids.has(n.triggerId));
    return { triggers: all.map((t) => publicOf(store, t)), notices };
  },
});

export const get = defineVerb({
  name: "triggers.get",
  scope: { project: "projectId" },
  risk: "read",
  description:
    "One trigger with the definition the user last approved and which parts differ from it " +
    "now (a trigger the user did not approve as it is does not run). Its definitionHash is " +
    "what triggers.setOn takes to approve exactly this. Reads only.",
  input: z.object({ projectId, triggerId }),
  output: z.object({
    trigger: Trigger.describe("The trigger."),
    meaningsHash: z
      .string()
      .describe(
        "What its conditions mean in each project it covers, as one hash: triggers.setOn takes it with the definitionHash.",
      ),
    approvedDefinition: z
      .record(z.string(), z.unknown())
      .nullable()
      .describe(
        "What the user last approved (kind, scope, conditions, held for, actions), or null.",
      ),
    commands: z
      .array(CommandState)
      .describe("Each script action's pinned command and whether the pin still holds."),
    definition: z
      .record(z.string(), z.unknown())
      .describe("What the trigger is now, as approval pins it (scripts with their command's pin)."),
    changes: z
      .array(z.string())
      .describe(
        "The parts that differ from the approved definition; empty when it is as approved.",
      ),
  }),
  run: async (input, ctx) => {
    mustNameProject(ctx, input.projectId);
    const store = createStore(ctx.db);
    const t = triggerIn(store, input.projectId, input.triggerId);
    const approved = t.approvedJson
      ? (JSON.parse(t.approvedJson) as Record<string, unknown>)
      : null;
    const now = definitionOf(t) as Record<string, unknown>;
    return {
      trigger: publicOf(store, t),
      meaningsHash: meaningsHash(await meaningsOf(ctx, t)),
      approvedDefinition: approved,
      commands: await commandStates(t, await projectsOf(ctx)),
      definition: now,
      changes: Object.keys(now).filter((k) => canonical(now[k]) !== canonical(approved?.[k])),
    };
  },
});

export const runs = defineVerb({
  name: "triggers.runs",
  scope: { project: "projectId" },
  risk: "read",
  description:
    "A trigger's latest runs (up to 200 are kept), newest first, each with the item, its " +
    "outcome and each action's result; or, with itemId, the runs of any of the project's " +
    "triggers that touched that item (a ticket's, or a session's, also when a ticket's run " +
    "stopped or archived it); or, with neither, the project's latest runs. Reads only.",
  input: z.object({
    projectId,
    triggerId: triggerId.optional().describe("The trigger whose runs to list."),
    itemId: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Instead of a trigger: an item's id (a ticket's or a session's), for the runs that touched it.",
      ),
    limit: z.number().int().min(1).max(200).optional().describe("How many, 50 by default."),
  }),
  output: z.object({ runs: z.array(Run).describe("The runs, newest first.") }),
  run: async (input, ctx) => {
    mustNameProject(ctx, input.projectId);
    const store = createStore(ctx.db);
    const limit = input.limit ?? 50;
    if (input.triggerId) {
      triggerIn(store, input.projectId, input.triggerId);
      return { runs: store.runs(input.triggerId, limit) };
    }
    // Null is any project: the person's own screens look an item up without knowing its project.
    if (input.itemId) return { runs: store.runsOfItem(input.projectId, input.itemId, limit) };
    // Neither: the project's latest runs across its triggers (the marks on sessions and tickets).
    if (input.projectId !== null) return { runs: store.runsOfProject(input.projectId, limit) };
    throw new VerbFailure("name a project, or a trigger (triggerId) or an item (itemId)");
  },
});
