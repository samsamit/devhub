// What triggers' verbs share: finding a trigger in the project a call names,
// what a caller may do (spec 11), and a trigger as verbs and events carry it.

import { VerbFailure, type VerbContext } from "@dev-hub/core";
import { z } from "zod";
import type { Trigger } from "./contract.ts";
import { definitionHash } from "./hash.ts";
import type { Store, Stored } from "./store.ts";

export const projectId = z
  .string()
  .min(1)
  .nullable()
  .describe(
    "The project (an id from projects.list); null is all projects, which only the user may use.",
  );
export const triggerId = z.string().min(1).describe("The trigger's id (from triggers.list).");

export const isAgent = (ctx: VerbContext) => ctx.caller === "agent";

/** Every triggers verb refuses `projectId: null` to an agent (spec 11): the in-session check doesn't cover the CLI or MCP. */
export function mustNameProject(ctx: VerbContext, project: string | null | undefined): void {
  if (isAgent(ctx) && (project === null || project === undefined)) {
    throw new VerbFailure(
      "name a project: triggers for all projects, and a call without one, are the user's",
    );
  }
}

/** The trigger a call names, which must belong to the project it names, else it is "no such trigger". */
export function triggerIn(store: Store, project: string | null, id: string): Stored {
  const t = store.get(id);
  if (!t || t.projectId !== project) {
    throw new VerbFailure(
      `there is no trigger ${id} in ${project === null ? "all projects" : `project ${project}`}; see triggers.list`,
    );
  }
  return t;
}

/** A trigger as verbs and events carry it. */
export function publicOf(store: Store, t: Stored): Trigger {
  const hash = definitionHash(t);
  return {
    id: t.id,
    projectId: t.projectId,
    name: t.name,
    kind: t.kind,
    conditions: t.conditions,
    heldForMin: t.heldForMin,
    actions: t.actions,
    state: t.state,
    pausedReason: t.pausedReason,
    definitionHash: hash,
    approved: t.approvedHash === hash,
    approvedAt: t.approvedAt,
    maxPerHour: t.maxPerHour,
    allowYoursAll: t.allowYoursAll,
    updatedBy: t.updatedBy,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    lastRun: store.lastRun(t.id) ?? null,
  };
}

/** Publishes a trigger as it is now, and returns it. */
export function upserted(ctx: VerbContext, store: Store, t: Stored): Trigger {
  const trigger = publicOf(store, t);
  ctx.emit({ type: "triggers.upserted", trigger });
  return trigger;
}
