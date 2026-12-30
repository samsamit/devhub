import { defineVerb, VerbFailure, type Condition, type VerbContext } from "@dev-hub/core";
import { z } from "zod";
import { ConditionsSchema, isLoose, RUNS_PER_HOUR, Trigger } from "../contract.ts";
import { projectEnv, projectsOf, structureFor, subjectsOf } from "../env.ts";
import type { Engine } from "../engine.ts";
import { definitionHash, definitionOf, meaningHash, meaningsHash } from "../hash.ts";
import { createStore, type Stored } from "../store.ts";
import {
  isAgent,
  mustNameProject,
  projectId,
  triggerId,
  triggerIn,
  upserted,
} from "../triggers.ts";
import { checkDefinition } from "../validate.ts";
import { commandStates } from "./command.ts";
import { actions, heldForMin, name } from "./create.ts";

/**
 * The meaning hash of conditions in each project: those of the trigger's scope, or
 * only `projects` when given (an edit keeps the baseline to the projects it has).
 */
export async function meaningsOf(
  ctx: VerbContext,
  t: Pick<Stored, "projectId" | "kind" | "conditions" | "actions">,
  projects?: readonly string[],
) {
  const ids = projects ?? (t.projectId ? [t.projectId] : (await projectsOf(ctx)).map((p) => p.id));
  const out: Record<string, string> = {};
  for (const id of ids) {
    const env = await projectEnv(ctx, id);
    out[id] = meaningHash(t.conditions, subjectsOf(t.kind, env), structureFor(t, env));
  }
  return out;
}

/** The approval of a trigger as it is: its hash, its JSON, and the meaning baseline (only a switch on sets it afresh). */
const approval = (t: Stored, at: string) =>
  ({
    state: "on",
    pausedReason: null,
    approvedHash: definitionHash(t),
    approvedJson: JSON.stringify(definitionOf(t)),
    approvedAt: at,
  }) as const;

/**
 * A job that doesn't say how it starts its ticket stays what it was, or is a
 * session: only triggers.create reads the project's setting. A new trigger is
 * off, so the person sees what it came to before it runs; an edit of one that
 * is on is approved with it.
 */
const keepStartAs = (old: Stored, actions: Stored["actions"]): Stored["actions"] =>
  actions.map((a) => {
    if (a.type !== "startSession" || !a.bindTicket || a.as) return a;
    const was = old.actions.find((b) => b.id === a.id);
    const own = (a.permissionMode && a.permissionMode !== "default") || a.model;
    const room = !own && was?.type === "startSession" && was.as === "room";
    return { ...a, as: room ? "room" : "session" };
  });

export const update = (engine: Engine) =>
  defineVerb({
    name: "triggers.update",
    scope: { project: "projectId" },
    risk: "write",
    description:
      "Changes a trigger's name, conditions, held-for time or actions; what is left out stays. " +
      "Its project is fixed: to move it, delete it and create one there. An agent may change " +
      "only a trigger that is off (switch it off first with triggers.setOn), never ticks the " +
      "all-projects opt-in, and what it changes needs the user's approval again before it " +
      "runs: the user's own edit of a trigger that is on is approved with it. Emits " +
      "triggers.upserted. Returns the trigger and its new definitionHash.",
    input: z.object({
      projectId,
      triggerId,
      name: name.optional(),
      conditions: ConditionsSchema.optional(),
      heldForMin: heldForMin.optional(),
      actions: actions.optional(),
      allowYoursAll: z
        .boolean()
        .optional()
        .describe("The user's opt-in to run their own kind of action in every project."),
      maxPerHour: z
        .number()
        .int()
        .min(1)
        .max(RUNS_PER_HOUR)
        .optional()
        .describe(`Its runs in a rolling hour, at most ${RUNS_PER_HOUR}.`),
    }),
    output: z.object({ trigger: Trigger.describe("The trigger as it is now.") }),
    run: async (input, ctx) => {
      mustNameProject(ctx, input.projectId);
      const store = createStore(ctx.db);
      const old = triggerIn(store, input.projectId, input.triggerId);
      if (isAgent(ctx)) {
        if (old.state !== "off") {
          throw new VerbFailure(
            `the trigger is ${old.state}: an agent edits only a trigger that is off. ` +
              "Switch it off with triggers.setOn first; the user switches it on again",
          );
        }
        if (input.allowYoursAll !== undefined) {
          throw new VerbFailure("only the user ticks the opt-in for actions in every project");
        }
      }
      if (input.allowYoursAll && old.projectId !== null) {
        throw new VerbFailure("the opt-in is for an all-projects trigger");
      }
      const next: Stored = {
        ...old,
        name: input.name ?? old.name,
        conditions: input.conditions ?? old.conditions,
        heldForMin: input.heldForMin ?? old.heldForMin,
        // An agent's edit never keeps a looser mode the person chose: it goes back to default (spec 6).
        actions: keepStartAs(
          old,
          (input.actions ??
            (isAgent(ctx)
              ? old.actions.map((a) =>
                  a.type === "startSession" && isLoose(a.permissionMode)
                    ? { ...a, permissionMode: "default" }
                    : a,
                )
              : old.actions)) as Stored["actions"],
        ),
        allowYoursAll: input.allowYoursAll ?? old.allowYoursAll,
      };
      const checked = await checkDefinition(ctx, next);
      const edited = {
        ...next,
        conditions: checked.conditions as Condition[],
        actions: checked.actions,
      };
      // The person's edit of a trigger that is on keeps it on only if it was approved as it was just
      // before, and what its conditions meant then still holds: the baseline never moves on an edit.
      let held: string | undefined;
      let meanings: Record<string, string> | undefined;
      if (old.state === "on") {
        const baseline = store.meanings(old.id);
        const now = await meaningsOf(ctx, old, Object.keys(baseline));
        if (old.approvedHash !== definitionHash(old))
          held = "edited while its approval was out of date";
        else if (edited.actions.some((a) => a.type === "script" && !edited.commands[a.id])) {
          held = "a script action has no command: set it, then switch the trigger on";
        } else if (Object.keys(baseline).some((p) => now[p] !== baseline[p])) {
          held = "what its conditions mean changed since you approved it";
        } else meanings = await meaningsOf(ctx, edited, Object.keys(baseline));
      }
      const at = new Date(engine.now()).toISOString();
      let approved = false;
      let paused = false;
      const saved = store.tx(() => {
        // Read again: it may have been switched off, paused or edited during the awaits above.
        const cur = store.get(old.id);
        const live =
          cur?.state === "on" &&
          old.state === "on" &&
          definitionHash(cur) === definitionHash(old) &&
          cur.approvedHash === old.approvedHash;
        approved = live && !!meanings;
        paused = live && !!held;
        if (approved && meanings) store.setMeanings(old.id, meanings);
        store.keepCommands(
          old.id,
          edited.actions.filter((a) => a.type === "script").map((a) => a.id),
        );
        return store.update(
          old.id,
          {
            name: edited.name,
            conditions: edited.conditions,
            heldForMin: edited.heldForMin,
            actions: edited.actions,
            allowYoursAll: edited.allowYoursAll,
            ...(input.maxPerHour !== undefined ? { maxPerHour: input.maxPerHour } : {}),
            updatedBy: isAgent(ctx) ? "agent" : "person",
            ...(approved ? approval(edited, at) : {}),
            ...(paused ? { state: "paused" as const, pausedReason: held! } : {}),
          },
          at,
        )!;
      });
      if (paused) await engine.cancel(saved.id, `the trigger is paused: ${held}`);
      else if (approved) await engine.switchedOn(saved.id);
      engine.arm();
      return { trigger: upserted(ctx, store, store.get(saved.id)!) };
    },
  });

export const setOn = (engine: Engine) =>
  defineVerb({
    name: "triggers.setOn",
    scope: { project: "projectId" },
    risk: "write",
    description:
      "Switches a trigger on or off. On is the user's alone, never an agent's: it takes the " +
      "definitionHash the user was shown (from triggers.get) and refuses when the trigger " +
      "changed since, then approves exactly that definition and what its conditions mean in " +
      "each project, and acts on the items that already match (paced: the limits spread a " +
      "backlog over hours). A trigger that was paused for a loop, failing runs or a change " +
      "is confirmed by switching it on again. Off is open to anyone: it stops the trigger " +
      "and skips what waits for a retry or the pacing limits. Emits triggers.upserted. " +
      "Returns the trigger and, when switched on, how many items match now.",
    input: z.object({
      projectId,
      triggerId,
      on: z.boolean().describe("true to switch it on (the user only), false to switch it off."),
      hash: z
        .string()
        .optional()
        .describe("For on: the definitionHash the user saw; it must still be the trigger's."),
      meaningsHash: z
        .string()
        .optional()
        .describe(
          "For on: the meaningsHash the user saw (triggers.get): what its conditions mean in each project.",
        ),
    }),
    output: z.object({
      trigger: Trigger.describe("The trigger as it is now."),
      matching: z.number().int().describe("For on: the items that match it now."),
    }),
    run: async (input, ctx) => {
      mustNameProject(ctx, input.projectId);
      const store = createStore(ctx.db);
      const old = triggerIn(store, input.projectId, input.triggerId);
      const at = new Date(engine.now()).toISOString();
      if (!input.on) {
        const off = store.update(old.id, { state: "off", pausedReason: null }, at)!;
        await engine.cancel(old.id, "the trigger was switched off");
        return { trigger: upserted(ctx, store, off), matching: 0 };
      }
      if (isAgent(ctx)) {
        throw new VerbFailure(
          "switching a trigger on is the user's: they see what it would do and approve it in dev-hub",
        );
      }
      if (input.hash !== definitionHash(old)) {
        throw new VerbFailure(
          "the trigger changed since it was shown: read it again (triggers.get) and approve that",
        );
      }
      // The conditions must still mean something, and the opt-in must be there, as at saving.
      await checkDefinition(ctx, old);
      const bad = (await commandStates(old, await projectsOf(ctx))).find(
        (c) => c.state !== "pinned",
      );
      if (bad) {
        throw new VerbFailure(
          bad.state === "notSet"
            ? "a script action has no command: set it with triggers.setCommand first"
            : `a script's command ${bad.reason}: confirm it again with triggers.setCommand`,
        );
      }
      const meanings = await meaningsOf(ctx, old);
      if (input.meaningsHash === undefined) {
        throw new VerbFailure(
          "give the meaningsHash from triggers.get, the one the user was shown",
        );
      }
      if (input.meaningsHash !== meaningsHash(meanings)) {
        throw new VerbFailure(
          "what its conditions mean in a project changed since it was shown (its states, " +
            "categories or fields): read it again (triggers.get) and approve that",
        );
      }
      const on = store.tx(() => {
        store.setMeanings(old.id, meanings);
        return store.update(old.id, approval(old, at), at)!;
      });
      upserted(ctx, store, on);
      const matching = await engine.switchedOn(on.id);
      return { trigger: upserted(ctx, store, store.get(on.id)!), matching };
    },
  });
