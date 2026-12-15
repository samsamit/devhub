import { defineVerb, TryResultSchema, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { ActionInput, ConditionsSchema, KINDS } from "../contract.ts";
import { dryRun } from "../dry-run.ts";
import type { Engine } from "../engine.ts";
import { createStore } from "../store.ts";
import { mustNameProject, projectId, triggerId, triggerIn } from "../triggers.ts";
import { meaningsHash } from "../hash.ts";
import { checkDefinition } from "../validate.ts";
import { meaningsOf } from "./update.ts";
import { heldForMin, name } from "./create.ts";

export const test = (engine: Engine) =>
  defineVerb({
    name: "triggers.test",
    scope: { project: "projectId" },
    risk: "read",
    description:
      "A dry run of a stored trigger (triggerId) or a draft (draft, in the scope projectId " +
      "names): which items match now, how long each has matched, when each is due and what " +
      "each action would do. The user sees it before switching a trigger on. Changes nothing, " +
      "sends nothing. Returns the matches (the first 50) and a preview for core's form.",
    input: z.object({
      projectId,
      triggerId: triggerId.optional().describe("A stored trigger to test."),
      draft: z
        .object({
          name,
          kind: z.enum(KINDS).describe("The item kind."),
          conditions: ConditionsSchema,
          heldForMin,
          actions: z.array(ActionInput).min(1).describe("The actions, as for triggers.create."),
        })
        .optional()
        .describe("Instead of a stored trigger: one not saved yet."),
    }),
    output: z.object({
      matching: z.number().int().describe("How many items match now."),
      meaningsHash: z
        .string()
        .describe(
          "What the conditions mean in each project it covers, as one hash (see triggers.get).",
        ),
      items: z
        .array(
          z.object({
            itemId: z.string().describe("The item's id."),
            projectId: z.string().describe("Its project."),
            label: z.string().describe("Its key and title."),
            matchedSince: z.string().describe("When it started matching (ISO 8601)."),
            matchedForMin: z.number().describe("Minutes it has matched."),
            dueAt: z.string().describe("When the trigger would act on it (now when due)."),
            due: z.boolean().describe("Whether the held-for time has passed."),
            wouldDo: z.array(z.string()).describe("What each action would do."),
          }),
        )
        .describe("The matches, the first 50."),
      result: TryResultSchema.describe("The same, as core's form shows a dry run."),
    }),
    run: async (input, ctx) => {
      mustNameProject(ctx, input.projectId);
      const store = createStore(ctx.db);
      if (input.triggerId) {
        const t = triggerIn(store, input.projectId, input.triggerId);
        const { items, total, result } = await dryRun(ctx, t, engine.now());
        return {
          matching: total,
          meaningsHash: meaningsHash(await meaningsOf(ctx, t)),
          items,
          result,
        };
      }
      if (!input.draft) throw new VerbFailure("name a trigger (triggerId) or give a draft");
      const draft = input.draft;
      const checked = await checkDefinition(ctx, {
        projectId: input.projectId,
        kind: draft.kind,
        conditions: draft.conditions,
        heldForMin: draft.heldForMin,
        actions: draft.actions,
        // A dry run changes nothing: the opt-in matters when the trigger is saved.
        allowYoursAll: true,
      });
      const { items, total, result } = await dryRun(
        ctx,
        {
          projectId: input.projectId,
          kind: draft.kind,
          name: draft.name,
          conditions: checked.conditions,
          heldForMin: draft.heldForMin,
          actions: checked.actions,
        },
        engine.now(),
      );
      const meanings = await meaningsOf(ctx, {
        projectId: input.projectId,
        kind: draft.kind,
        conditions: checked.conditions,
        actions: checked.actions,
      });
      return { matching: total, meaningsHash: meaningsHash(meanings), items, result };
    },
  });
