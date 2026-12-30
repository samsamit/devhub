// What makes a trigger's definition acceptable (spec 5, 7, 11): its conditions
// are checked by core against the subjects the kind offers in its project, its
// texts name only listed placeholders, and an all-projects trigger keeps to the
// shared subjects and to actions that are safe or can be undone.

import { checkConditions, VerbFailure, type Condition, type VerbContext } from "@dev-hub/core";
import { randomUUID } from "node:crypto";
import {
  ACTIONS_MAX,
  classOfAction,
  HELD_FOR_MAX,
  isLoose,
  SCRIPT_TIMEOUT_DEFAULT,
  type Action,
  type ActionInput,
  type Kind,
} from "./contract.ts";
import { call, projectEnv, projectsOf } from "./env.ts";
import { FIXED_SUBJECTS, type Subject } from "./facts.ts";
import { unknownPlaceholder } from "./placeholders.ts";

/** The subjects every project shares (spec 5): an all-projects trigger names no state or field. */
export const SHARED_SUBJECTS: Subject[] = [
  { name: "category", type: "enum", label: "Category", values: ["open", "done"] },
  {
    name: "sessions",
    type: "enum",
    label: "Sessions",
    values: ["needsYou", "error", "running", "idle", "none"],
  },
  { name: "previous.category", type: "enum", label: "Previous Category", values: ["open", "done"] },
];

/** The subjects a trigger of this kind and scope may name. */
export async function subjectsFor(
  ctx: VerbContext,
  projectId: string | null,
  kind: Kind = "ticket",
): Promise<Subject[]> {
  if (kind !== "ticket") return FIXED_SUBJECTS[kind];
  return projectId === null ? SHARED_SUBJECTS : (await projectEnv(ctx, projectId)).subjects;
}

export type Definition = {
  projectId: string | null;
  kind: Kind;
  conditions: unknown;
  heldForMin: number;
  actions: readonly ActionInput[];
  allowYoursAll: boolean;
};

/** How the project's tickets start now (tickets' `start` customisation, T-97), for a job that doesn't say. */
async function startAsOf(ctx: VerbContext, d: Definition): Promise<"session" | "room"> {
  const asks = d.actions.some((a) => a.type === "startSession" && a.bindTicket && !a.as);
  if (!asks || d.projectId === null) return "session";
  const { customisations } = await call<{ customisations: { document: { as?: string } }[] }>(
    ctx,
    "hub.customisations",
    { project: d.projectId, feature: "tickets", name: "start" },
  );
  return customisations[0]?.document.as === "room" ? "room" : "session";
}

/** The checked definition: conditions typed, every action with an id and its options filled in. */
export async function checkDefinition(
  ctx: VerbContext,
  d: Definition,
): Promise<{ conditions: Condition[]; actions: Action[] }> {
  if (d.projectId !== null && !(await projectsOf(ctx)).some((p) => p.id === d.projectId)) {
    throw new VerbFailure(`there is no project ${d.projectId}; see projects.list`);
  }
  if (!Number.isInteger(d.heldForMin) || d.heldForMin < 0 || d.heldForMin > HELD_FOR_MAX) {
    throw new VerbFailure(`held for is 0 to ${HELD_FOR_MAX} minutes (30 days)`);
  }
  if (!Array.isArray(d.conditions) || d.conditions.length === 0) {
    throw new VerbFailure("a trigger needs at least one condition, or it would act on everything");
  }
  const checked = checkConditions(d.conditions, await subjectsFor(ctx, d.projectId, d.kind));
  if (!checked.ok) throw new VerbFailure(checked.reason);
  if (d.actions.length === 0) throw new VerbFailure("a trigger needs at least one action");
  if (d.actions.length > ACTIONS_MAX) throw new VerbFailure(`at most ${ACTIONS_MAX} actions`);
  const env = d.projectId === null ? null : await projectEnv(ctx, d.projectId);
  const fields = env?.fields.map((f) => f.name) ?? null;
  const states = env?.structure.states.map((s) => s.name);
  const startAs = await startAsOf(ctx, d);
  const actions = d.actions.map((a): Action => {
    const id = a.id ?? randomUUID();
    if (a.type === "stopSessions" || a.type === "archiveSessions")
      return { id, type: a.type, includeWaiting: a.includeWaiting ?? false };
    if (a.type === "moveTicket") {
      if (d.projectId === null) {
        throw new VerbFailure(
          "a trigger for all projects can't move a ticket: states differ; name a project",
        );
      }
      const names = states ?? [];
      if (!names.includes(a.state)) {
        throw new VerbFailure(`there is no state "${a.state}"; the states are ${names.join(", ")}`);
      }
      return { id, type: a.type, state: a.state };
    }
    if (a.type === "removeWorkspace") {
      if (d.kind !== "workspace")
        throw new VerbFailure("only a trigger on a workspace can remove one");
      return {
        id,
        type: a.type,
        requireMerged: a.requireMerged ?? true,
        worktreeOnly: a.worktreeOnly ?? true,
      };
    }
    if (a.type === "script") {
      return { id, type: a.type, timeoutSec: a.timeoutSec ?? SCRIPT_TIMEOUT_DEFAULT };
    }
    if (a.type === "comment" && d.kind === "session") {
      throw new VerbFailure("a trigger on a session can't comment: only a ticket has a thread");
    }
    const unknown = unknownPlaceholder(
      a.type === "startSession" ? a.prompt : a.text,
      d.kind,
      fields,
    );
    if (unknown) {
      throw new VerbFailure(
        `{${unknown}} isn't a placeholder${d.projectId === null && unknown.startsWith("ticket.field.") ? " in a trigger for all projects" : ""}; ` +
          "see triggers.catalogue for the ones this kind has",
      );
    }
    if (a.type === "startSession") {
      const permissionMode = a.permissionMode ?? "default";
      if (isLoose(permissionMode) && ctx.caller === "agent") {
        throw new VerbFailure(
          `only the user chooses a looser permission mode than default or plan (${permissionMode}) for a job`,
        );
      }
      const bindTicket = a.bindTicket ?? false;
      const session = permissionMode !== "default" || Boolean(a.model);
      if (a.as === "room" && (session || !bindTicket)) {
        throw new VerbFailure(
          "a room starts only on the item's ticket (bindTicket), and takes no model or " +
            "permission mode: its members start in the user's start mode",
        );
      }
      return {
        id,
        type: a.type,
        prompt: a.prompt,
        permissionMode,
        bindTicket,
        // Settled and stored here, so the approval pins it (ADR 0014); none stored is a session.
        ...(bindTicket && (a.as ?? (session ? "session" : startAs)) === "room"
          ? { as: "room" as const }
          : {}),
        ...(a.model ? { model: a.model } : {}),
      };
    }
    return { id, type: a.type, text: a.text };
  });
  if (
    d.projectId === null &&
    !d.allowYoursAll &&
    actions.some((a) => classOfAction(a) === "yours")
  ) {
    throw new VerbFailure(
      "an action of the person's own can run in every project only with the opt-in " +
        '"Allow my actions in every project"',
    );
  }
  if (new Set(actions.map((a) => a.id)).size !== actions.length) {
    throw new VerbFailure("two actions have the same id; each action's id is its own");
  }
  return { conditions: checked.when, actions };
}
