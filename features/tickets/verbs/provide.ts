// The way in for a provided field (docs/specs/provided-fields.md 3, ADR 0004):
// a running feature that adds fields to every project's tickets (core's
// `contributes`) writes their values here. Only that feature can: the call
// must come from its own context (core's `ctx.from`), which no transport sets,
// so neither the person nor an agent can write a provided field.

import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { RESTRUCTURE_MAX } from "../restructure.ts";
import type { Ticket } from "../contract.ts";
import {
  checkFields,
  emit,
  projectId,
  projectStore,
  ticketIn,
  ticketRef,
  upserted,
} from "../tickets.ts";

/** Most tickets one call takes. */
export const PROVIDE_MAX = 100;

export const provide = defineVerb({
  name: "tickets.provide",
  scope: { project: "projectId" },
  risk: "write",
  // A feature's call from its own context; refused to everyone else in run.
  agents: false,
  description:
    "For a feature that provides ticket fields (named `<feature>.<name>`, added to every " +
    "project's structure while it runs); that feature's alone: refused to the user and to " +
    "agents. Writes the values given (null clears one) of fields the calling feature " +
    "provides, each checked against its field's type. A ticket that reads as before changes " +
    "and emits nothing; a change doesn't move its updatedAt. Emits tickets.upserted per " +
    "changed ticket. Returns each ticket given.",
  input: z.object({
    projectId,
    tickets: z
      .array(
        z.object({
          ticketId: ticketRef,
          values: z
            .record(z.string(), z.string().nullable())
            .describe("Values of fields the caller provides; null clears one, one left out stays."),
        }),
      )
      .max(PROVIDE_MAX)
      .describe("The tickets to write, by id or key, each with its values."),
  }),
  output: z.object({
    tickets: z
      .array(
        z.object({
          ticketId: z.string().describe("The ticket's id."),
          changed: z.boolean().describe("Whether this call changed it."),
        }),
      )
      .describe("The tickets given, in order."),
  }),
  run: async (input, ctx) => {
    const from = ctx.from;
    if (!from) {
      throw new VerbFailure(
        "only a feature that provides ticket fields writes them, from its own context; " +
          "people and agents can't",
      );
    }
    // Checks and awaits first, then every write in one synchronous step (spec 2.3).
    const { store, structure } = await projectStore(ctx, input.projectId);
    const work: { ticket: Ticket; values: Record<string, string | null> }[] = [];
    const cache = {};
    for (const item of input.tickets) {
      const ticket = ticketIn(store, input.projectId, item.ticketId);
      for (const name of Object.keys(item.values)) {
        const field = structure.fields.find((f) => f.name === name);
        if (!field?.provider) throw new VerbFailure(`${from} doesn't provide ${name}`);
        if (field.provider !== from) throw new VerbFailure(`${name} is ${field.provider}'s`);
      }
      let values: Record<string, string | null>;
      try {
        values = await checkFields(ctx, input.projectId, structure, item.values, from, cache);
      } catch (error) {
        throw new VerbFailure(
          `${ticket.key}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      work.push({ ticket, values });
    }
    const results = work.map(({ ticket, values }) => {
      const done = store.provide(ticket.id, values);
      if (!done) throw new VerbFailure(`the ticket ${ticket.key} was deleted`);
      return done;
    });
    const changed = results.filter((r) => r.changed).map((r) => r.ticket);
    if (changed.length > RESTRUCTURE_MAX) {
      emit(ctx, { type: "tickets.restructured", projectId: input.projectId });
    } else {
      for (const ticket of changed) upserted(ctx, ticket);
    }
    return { tickets: results.map((r) => ({ ticketId: r.ticket.id, changed: r.changed })) };
  },
});
