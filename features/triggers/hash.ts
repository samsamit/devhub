// The two hashes a trigger's approval pins (ADR 0014, spec 10): what the
// trigger is, and what its conditions mean in a project. Both are over a
// canonical JSON, so the same definition always gives the same hash.

import { createHash } from "node:crypto";
import type { Condition } from "@dev-hub/core";
import type { Action, Pin } from "./contract.ts";

/** JSON with every object's keys sorted, so equal values give equal text. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/**
 * What a trigger is, as far as the person's approval goes (spec 10). The name is in it
 * (it reaches comments, notices and the lead's prompt); the hourly cap, which only lowers
 * the pace, is not.
 */
export type Definition = {
  name: string;
  kind: string;
  projectId: string | null;
  allowYoursAll: boolean;
  conditions: Condition[];
  heldForMin: number;
  /** A script action also holds its command's pin (or null: none set), so a new command needs approval. */
  actions: (Omit<Action, "id"> & { pin?: Omit<Pin, "files"> | null })[];
};

export function definitionOf(t: {
  name: string;
  kind: string;
  projectId: string | null;
  allowYoursAll: boolean;
  conditions: Condition[];
  heldForMin: number;
  actions: readonly Action[];
  commands?: Readonly<Record<string, Pin>>;
}): Definition {
  return {
    name: t.name,
    kind: t.kind,
    projectId: t.projectId,
    allowYoursAll: t.allowYoursAll,
    conditions: t.conditions,
    heldForMin: t.heldForMin,
    // An action's id is its identity for pins, not part of what it does.
    actions: t.actions.map(({ id, ...rest }) => {
      if (rest.type !== "script") return rest;
      const pin = t.commands?.[id];
      return {
        ...rest,
        pin: pin ? { command: pin.command, args: pin.args, fingerprint: pin.fingerprint } : null,
      };
    }),
  };
}

export const definitionHash = (t: Parameters<typeof definitionOf>[0]) =>
  sha(canonical(definitionOf(t)));

/** A subject as a project offers it. */
export type SubjectInfo = { name: string; type: string; values?: string[] };

/** The ticket structure's parts a meaning hash covers. */
export type StructureInfo = {
  states: { name: string; category: string }[];
  fields: Record<string, string>[];
};

const base = (name: string) =>
  name.startsWith("previous.") ? name.slice("previous.".length) : name;

/**
 * What the conditions mean in one project (spec 10): each used subject's type
 * and allowed values, the state-to-category map, and the definitions of the
 * fields named. An agent changing the project's states or categories changes it.
 */
export function meaningOf(
  conditions: readonly Condition[],
  subjects: readonly SubjectInfo[],
  structure: StructureInfo,
) {
  const used = [...new Set(conditions.map((c) => base(c.on)))].toSorted();
  const byName = new Map(subjects.map((s) => [s.name, s]));
  return {
    subjects: used.map((name) => {
      const s = byName.get(name);
      return s
        ? { name, type: s.type, values: s.values ? [...s.values].toSorted() : null }
        : { name, gone: true };
    }),
    states: structure.states
      .map((s) => ({ name: s.name, category: s.category }))
      .toSorted((a, b) => (a.name < b.name ? -1 : 1)),
    fields: used
      .filter((n) => n.startsWith("field."))
      .map((n) => ({
        name: n,
        definition: structure.fields.find((f) => `field.${f.name}` === n) ?? null,
      })),
  };
}

export const meaningHash = (...args: Parameters<typeof meaningOf>) =>
  sha(canonical(meaningOf(...args)));

/** One hash over the per-project meaning hashes (project id to hash): what switching on pins. */
export const meaningsHash = (meanings: Readonly<Record<string, string>>) =>
  sha(canonical(meanings));
