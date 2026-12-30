import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { Ticket } from "../contract.ts";
import { CONTROL } from "../links.ts";
import { checkFields, projectId, projectPath, projectStore, upserted } from "../tickets.ts";

/** Short enough that `T-12 · <title>` fits sessions.rename's 200 characters. */
export const TITLE_MAX = 180;

export const title = z
  .string()
  .trim()
  .min(1)
  .max(TITLE_MAX)
  .refine((t) => !CONTROL.test(t), "a title is one line, without control characters")
  .describe(`Short text naming the work, up to ${TITLE_MAX} characters.`);

export const fieldValues = z
  .record(z.string(), z.string().nullable())
  .describe(
    "Field values by field name, from the project's structure (hub.customisations, " +
      "tickets/structure; by default description, markdown, and plan, a link). By type: " +
      "markdown, long text; link, an http(s) URL, a path relative to the project, or a path " +
      "in Claude Code's plans folder; text, one line; choice, one of its options. A comments " +
      "field takes no value (tickets.comment). Each value replaces the field's whole value; " +
      "null or empty clears it.",
  );

export const create = defineVerb({
  name: "tickets.create",
  scope: { project: "projectId" },
  risk: "write",
  description:
    "Makes a ticket in a project from a title and optional field values. It takes the " +
    "project's first state (todo by default) and the project's next number, shown as its " +
    "key (T-12). Emits tickets.upserted. Agents get back { id, key, state }, not the whole " +
    "ticket; the UI and the CLI get the ticket.",
  input: z.object({
    projectId,
    title,
    fields: fieldValues.optional(),
  }),
  output: z.object({ ticket: Ticket.describe("The new ticket.") }),
  agentReply: ({ ticket }) => ({ id: ticket.id, key: ticket.key, state: ticket.state }),
  run: async (input, ctx) => {
    // Checks and awaits first, then one synchronous write (spec 2.3).
    const { store, structure } = await projectStore(ctx, input.projectId);
    await projectPath(ctx, input.projectId);
    const checked = await checkFields(ctx, input.projectId, structure, input.fields ?? {});
    const values = Object.fromEntries(
      Object.entries(checked).filter((e): e is [string, string] => e[1] !== null),
    );
    const ticket = store.create(input.projectId, input.title, structure.states[0]!.name, values);
    upserted(ctx, ticket);
    return { ticket };
  },
});
