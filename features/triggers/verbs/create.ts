import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import {
  ActionInput,
  ConditionsSchema,
  HELD_FOR_MAX,
  KINDS,
  RUNS_PER_HOUR,
  Trigger,
} from "../contract.ts";
import type { Engine } from "../engine.ts";
import { isAgent, mustNameProject, projectId, upserted } from "../triggers.ts";
import { createStore } from "../store.ts";
import { checkDefinition } from "../validate.ts";

export const name = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .describe("What the user calls it, e.g. Done cleanup. Its comments and notices carry it.");
export const kind = z
  .enum(KINDS)
  .describe("The kind of item it watches: ticket or session (a top-level session).");
export const heldForMin = z
  .number()
  .int()
  .min(0)
  .max(HELD_FOR_MAX)
  .describe(
    "Minutes the conditions must keep holding before it acts, 0 to 43,200 (30 days). 0 acts at once.",
  );
export const actions = z
  .array(ActionInput)
  .min(1)
  .describe(
    "What it does, in order: notify (Tell me), reportToLead, comment, stopSessions, archiveSessions, moveTicket, startSession. " +
      "triggers.catalogue lists them with their placeholders.",
  );

export const create = (engine: Engine) =>
  defineVerb({
    name: "triggers.create",
    scope: { project: "projectId" },
    risk: "write",
    description:
      "Adds a trigger, switched off: a rule that, when an item (a ticket, or a top-level session) has matched its " +
      "conditions for the held-for time, does its actions on it (stops or archives its sessions, starts one, moves its ticket, comments, " +
      "tells the user or the lead). Look at triggers.catalogue first for the subjects, " +
      "actions and placeholders. It acts with the user's rights, so it runs only after the " +
      "user switches it on (triggers.setOn, the user's alone) and only while it equals what " +
      "they approved. An agent may create one for its own project only: never for all " +
      "projects (projectId null) and never with the all-projects opt-in. Made from a " +
      "session's own tools, the trigger records that session as its maker. Emits " +
      "triggers.upserted. Returns the trigger with its definitionHash.",
    input: z.object({
      projectId,
      name,
      kind,
      conditions: ConditionsSchema,
      heldForMin,
      actions,
      allowYoursAll: z
        .boolean()
        .optional()
        .describe(
          "The user's opt-in to run their own kind of action in every project; only for an " +
            "all-projects trigger, and only the user may set it.",
        ),
      maxPerHour: z
        .number()
        .int()
        .min(1)
        .max(RUNS_PER_HOUR)
        .optional()
        .describe(`Its runs in a rolling hour, at most ${RUNS_PER_HOUR} (the default).`),
    }),
    output: z.object({ trigger: Trigger.describe("The new trigger, off.") }),
    run: async (input, ctx) => {
      mustNameProject(ctx, input.projectId);
      if (isAgent(ctx) && input.allowYoursAll) {
        throw new VerbFailure("only the user ticks the opt-in for actions in every project");
      }
      if (input.allowYoursAll && input.projectId !== null) {
        throw new VerbFailure("the opt-in is for an all-projects trigger");
      }
      const checked = await checkDefinition(ctx, {
        ...input,
        allowYoursAll: input.allowYoursAll ?? false,
      });
      const store = createStore(ctx.db);
      const made = store.insert(
        {
          projectId: input.projectId,
          name: input.name,
          kind: input.kind,
          conditions: checked.conditions,
          heldForMin: input.heldForMin,
          actions: checked.actions,
          maxPerHour: input.maxPerHour ?? RUNS_PER_HOUR,
          allowYoursAll: input.allowYoursAll ?? false,
          // Only from the calling session's own tools: never an input (as schedules.create).
          createdBy: ctx.session ?? null,
          updatedBy: isAgent(ctx) ? "agent" : "person",
        },
        new Date(engine.now()).toISOString(),
      );
      return { trigger: upserted(ctx, store, made) };
    },
  });
