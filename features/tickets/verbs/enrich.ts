// The way in for an enrichment (docs/specs/enrichment.md 5): another feature
// that works out some fields of a project's tickets from a command the person
// set calls tickets.enrich with the values, and tickets records it as those
// fields' filler, so nobody else changes them (tickets.setFields refuses
// them). tickets never names the feature. The user's alone (`agents: false`):
// a feature calls it from its own context, an agent never does.

import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { CONTROL } from "../links.ts";
import { RESTRUCTURE_MAX } from "../restructure.ts";
import {
  checkFields,
  emit,
  projectId,
  projectStore,
  ticketIn,
  ticketRef,
  upserted,
} from "../tickets.ts";
import type { Ticket } from "../contract.ts";

/** Most tickets one call takes. */
export const ENRICH_MAX = 100;

const oneLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((t) => !CONTROL.test(t), "one line, without control characters");

const fieldName = z.string().regex(/^[a-z][a-z0-9_]*$/);

/** Who fills a field of this ticket other than `except`, in words; undefined when nobody does. */
export function fillerOf(
  ticket: Ticket,
  field: string,
  except?: { feature: string; owner: string },
): string | undefined {
  const by = ticket.enriched?.find(
    (e) =>
      e.fields.includes(field) &&
      !(except && e.feature === except.feature && e.owner === except.owner),
  );
  return by ? `${field} is filled by ${by.label}` : undefined;
}

export const enrich = defineVerb({
  name: "tickets.enrich",
  scope: { project: "projectId" },
  risk: "write",
  // A feature's call, made as the user from its own context; no agent's tool.
  agents: false,
  description:
    "For a feature that fills some of a project's ticket fields from a command the user " +
    "set (an enrichment); the user's and features' alone. Names the enrichment (`feature`, " +
    "its own `owner` id, a `label`) as the filler of exactly `fields` on each ticket given, " +
    "and writes the values given (null clears one), each checked against its field's type. " +
    "Those fields are then read-only to everyone else: tickets.setFields refuses them. A " +
    "field another enrichment or the ticket's live source fills is refused. `release` drops " +
    "the enrichment from every ticket it fills, keeping the values as ordinary ones. A " +
    "ticket that reads as before changes and emits nothing. Emits tickets.upserted per " +
    "changed ticket. Returns each changed or given ticket.",
  input: z.object({
    projectId,
    feature: z
      .string()
      .regex(/^[a-z][a-z0-9-]*$/)
      .describe("The calling feature's own name."),
    owner: oneLine(200).describe("The feature's own id for the enrichment."),
    label: oneLine(40).describe("What people call the enrichment, e.g. Review pages."),
    fields: z
      .array(fieldName)
      .max(50)
      .describe("The fields the enrichment fills, by name; empty with release."),
    tickets: z
      .array(
        z.object({
          ticketId: ticketRef,
          values: z
            .record(fieldName, z.string().nullable())
            .describe("Values of some of `fields`; null clears one, a field left out stays."),
        }),
      )
      .max(ENRICH_MAX)
      .optional()
      .describe("The tickets to fill."),
    release: z
      .boolean()
      .optional()
      .describe("Drop the enrichment from every ticket of the project it fills."),
  }),
  output: z.object({
    tickets: z
      .array(
        z.object({
          ticketId: z.string().describe("The ticket's id."),
          changed: z.boolean().describe("Whether this call changed it."),
        }),
      )
      .describe("The tickets given, in order, then those a release changed."),
  }),
  run: async (input, ctx) => {
    // Checks and awaits first, then every write in one synchronous step (spec 2.3).
    const { store, structure } = await projectStore(ctx, input.projectId);
    const fields = [...new Set(input.fields)].toSorted();
    const self = { feature: input.feature, owner: input.owner };
    for (const name of fields) {
      const field = structure.fields.find((f) => f.name === name);
      if (!field) {
        const names = structure.fields.map((f) => f.name).join(", ");
        throw new VerbFailure(`there is no field "${name}"; the fields are ${names || "none"}`);
      }
      if (field.type === "comments") throw new VerbFailure(`${name} is a comment thread`);
    }
    const work: { ticket: Ticket; values: Record<string, string | null> }[] = [];
    for (const item of input.tickets ?? []) {
      const ticket = ticketIn(store, input.projectId, item.ticketId);
      for (const name of Object.keys(item.values)) {
        if (!fields.includes(name)) throw new VerbFailure(`${input.label} doesn't fill ${name}`);
      }
      for (const name of fields) {
        const taken = fillerOf(ticket, name, self);
        if (taken) throw new VerbFailure(`${ticket.key}: ${taken}`);
        if (ticket.source?.live && ticket.source.owns.fields.includes(name)) {
          throw new VerbFailure(`${ticket.key}: ${name} is ${ticket.source.label}'s`);
        }
      }
      let values: Record<string, string | null>;
      try {
        values = await checkFields(ctx, input.projectId, structure, item.values);
      } catch (error) {
        throw new VerbFailure(
          `${ticket.key}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      work.push({ ticket, values });
    }

    const owner = { ...self, label: input.label, fields };
    const results = work.map(({ ticket, values }) => {
      const done = store.enrich(ticket.id, owner, values);
      if (!done) throw new VerbFailure(`the ticket ${ticket.key} was deleted`);
      return done;
    });
    if (input.release) {
      const given = new Set(results.map((r) => r.ticket.id));
      for (const id of store.enrichedBy(input.projectId, input.feature, input.owner)) {
        if (given.has(id)) continue;
        const done = store.enrich(id, { ...owner, fields: [] }, {});
        if (done) results.push(done);
      }
    }
    const changed = results.filter((r) => r.changed).map((r) => r.ticket);
    if (changed.length > RESTRUCTURE_MAX) {
      emit(ctx, { type: "tickets.restructured", projectId: input.projectId });
    } else {
      for (const ticket of changed) upserted(ctx, ticket);
    }
    return { tickets: results.map((r) => ({ ticketId: r.ticket.id, changed: r.changed })) };
  },
});
