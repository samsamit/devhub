import { defineVerb, VerbFailure, type ProposalField } from "@dev-hub/core";
import { z } from "zod";
import { isLoose, modeRank, PermissionModeSchema, Schedule } from "../contract.ts";
import { describeRule, nextDue, Rule, tidyRule } from "../rule.ts";
import type { Scheduler } from "../scheduler.ts";
import {
  projectId,
  refuseLooseChoice,
  refuseLooseSchedule,
  scheduleId,
  scheduleIn,
  upserted,
} from "../schedules.ts";
import { createStore } from "../store.ts";
import { name, prompt } from "./create.ts";

const gone = (id: string) => new VerbFailure(`the schedule ${id} was deleted`);

export const update = (scheduler: Scheduler) =>
  defineVerb({
    name: "schedules.update",
    scope: { project: "projectId" },
    risk: "write",
    description:
      "Changes a schedule's name, prompt, rule or permission mode; what is left out stays. A " +
      "new rule counts its next due time from now; other changes keep the due time. Runs " +
      "already started are not touched. Its project is fixed: to move it, delete it and " +
      "create one there. An agent can't choose a permission mode looser than default or " +
      "plan, and can't change a schedule the user put in a looser mode at all. Switch it " +
      "with schedules.setOn. Emits schedules.upserted. Returns the schedule.",
    input: z.object({
      projectId,
      scheduleId,
      name: name.optional(),
      prompt: prompt.optional(),
      rule: Rule.optional(),
      permissionMode: PermissionModeSchema.optional(),
    }),
    output: z.object({ schedule: Schedule.describe("The schedule as it is now.") }),
    // An agent may propose what it can't set itself (settings.propose, ADR 0016): a looser
    // mode, or a change to a schedule the person put in one. The person approves it.
    proposable: {
      setting: (input) => `schedules.schedule:${input.scheduleId}`,
      describe: async (input, ctx) => {
        const old = scheduleIn(createStore(ctx.db), input.projectId, input.scheduleId);
        const mode = input.permissionMode ?? old.permissionMode;
        const loosens = modeRank(mode) > modeRank(old.permissionMode);
        // Under a looser mode its prompt runs unattended, so the card always shows the
        // prompt and the rule that would run, changed or not: one the agent edits after
        // proposing changes what the card shows and makes the proposal stale.
        const loose = isLoose(mode);
        const fields: ProposalField[] = [];
        if (input.name !== undefined) {
          fields.push({ label: "Name", current: old.name, proposed: input.name });
        }
        if (input.prompt !== undefined || loose) {
          const prompt = input.prompt ?? old.prompt;
          fields.push({
            label: "Prompt",
            current: old.prompt,
            proposed: prompt,
            widens: loose && (loosens || prompt !== old.prompt),
          });
        }
        if (input.rule !== undefined || loose) {
          const now = describeRule(old.rule);
          const next = input.rule ? describeRule(tidyRule(input.rule)) : now;
          fields.push({
            label: "When",
            current: now,
            proposed: next,
            widens: loose && next !== now,
          });
        }
        if (input.permissionMode !== undefined || loose) {
          fields.push({
            label: "Permission mode",
            current: old.permissionMode,
            proposed: mode,
            widens: loosens,
          });
        }
        return { title: `Schedule "${old.name}"`, fields };
      },
    },
    run: async (input, ctx) => {
      const store = createStore(ctx.db);
      const old = scheduleIn(store, input.projectId, input.scheduleId);
      refuseLooseSchedule(ctx, old);
      refuseLooseChoice(ctx, input.permissionMode);
      const now = scheduler.now();
      const { name, prompt, permissionMode } = input;
      const rule = input.rule && tidyRule(input.rule);
      const stored = store.update(
        old.id,
        {
          ...(name !== undefined ? { name } : {}),
          ...(prompt !== undefined ? { prompt } : {}),
          ...(permissionMode !== undefined ? { permissionMode } : {}),
          // The same rule sent again (a form saves every field) keeps the due time.
          ...(rule !== undefined && JSON.stringify(rule) !== JSON.stringify(old.rule)
            ? { rule, ...(old.on ? { nextAt: new Date(nextDue(rule, now)).toISOString() } : {}) }
            : {}),
        },
        new Date(now).toISOString(),
      );
      if (!stored) throw gone(old.id);
      scheduler.arm();
      return { schedule: upserted(ctx, stored) };
    },
  });

export const setOn = (scheduler: Scheduler) =>
  defineVerb({
    name: "schedules.setOn",
    scope: { project: "projectId" },
    risk: "write",
    description:
      "Switches a schedule on or off. Off, dev-hub starts nothing for it and it has no due " +
      "time; it keeps its past runs, a run already started goes on, and a run held for " +
      "Claude's usage limit is dropped. On, its next due time counts from now. An agent " +
      "can't switch a schedule the user put in a permission mode looser than default or " +
      "plan. Emits schedules.upserted. Returns the schedule.",
    input: z.object({
      projectId,
      scheduleId,
      on: z.boolean().describe("true to switch it on, false to switch it off."),
    }),
    output: z.object({ schedule: Schedule.describe("The schedule as it is now.") }),
    run: async (input, ctx) => {
      const store = createStore(ctx.db);
      const old = scheduleIn(store, input.projectId, input.scheduleId);
      refuseLooseSchedule(ctx, old);
      if (old.on === input.on) return { schedule: upserted(ctx, old) };
      const now = scheduler.now();
      if (!input.on) {
        // A run held for the usage limit is dropped; the history says so.
        for (const held of store.waiting(old.id)) {
          store.removeRun(held.id);
          store.addRun(old.id, new Date(now).toISOString(), {
            outcome: "skipped",
            note: "switched off while it waited for Claude's usage limit",
          });
        }
      }
      const stored = store.update(
        old.id,
        {
          on: input.on,
          nextAt: input.on ? new Date(nextDue(old.rule, now)).toISOString() : null,
        },
        new Date(now).toISOString(),
      );
      if (!stored) throw gone(old.id);
      scheduler.arm();
      return { schedule: upserted(ctx, stored) };
    },
  });
