// What schedules' verbs and its timer share: reaching other features through
// their verbs (D8), publishing a changed schedule (D13), finding a schedule in
// the project a call names, and the rule that keeps looser permission modes
// the person's (spec 4).

import { VerbFailure, type VerbContext } from "@dev-hub/core";
import { z } from "zod";
import { isLoose, type PermissionMode, type Schedule, type SchedulesEvent } from "./contract.ts";
import type { Store, Stored } from "./store.ts";

export const projectId = z.string().min(1).describe("The project (an id from projects.list).");
export const scheduleId = z.string().min(1).describe("The schedule's id (from schedules.list).");

export async function call<T>(ctx: VerbContext, name: string, input: unknown): Promise<T> {
  if (!ctx.call) throw new Error("schedules needs ctx.call to reach other features");
  return (await ctx.call(name, input)) as T;
}

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** A stored schedule as verbs and events carry it. */
export function publicOf(stored: Stored): Schedule {
  const { createdBy: _createdBy, ...schedule } = stored;
  return schedule;
}

/** Publishes a schedule as it is now, and returns it. */
export function upserted(ctx: VerbContext, stored: Stored): Schedule {
  const schedule = publicOf(stored);
  ctx.emit({ type: "schedules.upserted", schedule } satisfies SchedulesEvent);
  return schedule;
}

/** Deletes a schedule with its runs and publishes that; false when it was gone. */
export function removeSchedule(ctx: VerbContext, store: Store, schedule: Stored): boolean {
  if (!store.remove(schedule.id)) return false;
  ctx.emit({
    type: "schedules.removed",
    id: schedule.id,
    projectId: schedule.projectId,
  } satisfies SchedulesEvent);
  return true;
}

/** The schedule a call names, which must be in the project it names (the verb's scope). */
export function scheduleIn(store: Store, project: string, id: string): Stored {
  const schedule = store.get(id);
  if (!schedule || schedule.projectId !== project) {
    throw new VerbFailure(`there is no schedule ${id} in project ${project}; see schedules.list`);
  }
  return schedule;
}

/** An agent may not choose a looser mode than default or plan (spec 4). */
export function refuseLooseChoice(ctx: VerbContext, mode: PermissionMode | undefined): void {
  if (ctx.caller === "agent" && mode && isLoose(mode)) {
    throw new VerbFailure(
      `only the user puts a schedule in the ${mode} permission mode: its sessions would work ` +
        "unattended without asking. Use default or plan, or ask the user to set it in dev-hub",
    );
  }
}

/** A schedule the person put in a looser mode takes changes from the person only (spec 4). */
export function refuseLooseSchedule(ctx: VerbContext, schedule: Stored): void {
  if (ctx.caller === "agent" && isLoose(schedule.permissionMode)) {
    throw new VerbFailure(
      `the user put this schedule in the ${schedule.permissionMode} permission mode, so only ` +
        "they change, switch or run it",
    );
  }
}
