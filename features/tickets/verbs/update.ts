import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { Ticket } from "../contract.ts";
import {
  projectId,
  projectStore,
  pushToSource,
  ticketIn,
  ticketRef,
  upserted,
} from "../tickets.ts";
import { title } from "./create.ts";

export const update = defineVerb({
  name: "tickets.update",
  scope: { project: "projectId" },
  risk: "write",
  description:
    "Changes a ticket's title, its state, or both. Moving it to a done state closes it, " +
    "and moving it back reopens it; nothing happens to its sessions either way. The " +
    "states, in order, are the project's structure's (hub.customisations, " +
    "tickets/structure): todo, doing and done by default. A ticket whose stored state the " +
    "structure no longer lists reads as unknown and open; a move puts it in a listed one. " +
    "Field values change with tickets.setFields. On a ticket kept in step with a tracker " +
    "(its `source` is live) the title and state are the tracker's: a change is made there " +
    "first (where `source.writes` names it) and shows once the tracker took it; when it " +
    "can't go out now it is kept as an unsent edit and this fails saying so (don't repeat " +
    "it); a part the tracker doesn't let dev-hub write is refused. Emits tickets.upserted. " +
    "Agents get back { key, title, state } as they are now, not the whole ticket; the UI and " +
    "the CLI get the ticket.",
  input: z.object({
    projectId,
    ticketId: ticketRef,
    title: title.optional(),
    state: z
      .string()
      .min(1)
      .optional()
      .describe("A state's name from the project's states, e.g. doing or done."),
    trigger: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "The name of the trigger moving it: signs a push to a live source as 'Trigger: <name>'. " +
          "Only the triggers feature's own calls may set it; dev-hub fills it in. Omit it.",
      )
      .meta({ internal: true }),
  }),
  output: z.object({ ticket: Ticket.describe("The ticket as it is now.") }),
  agentReply: ({ ticket }) => ({ key: ticket.key, title: ticket.title, state: ticket.state }),
  run: async (input, ctx) => {
    if (input.trigger !== undefined && ctx.from !== "triggers") {
      throw new VerbFailure("only the triggers feature moves a ticket as a trigger");
    }
    const { store, structure } = await projectStore(ctx, input.projectId);
    const ticket_ = ticketIn(store, input.projectId, input.ticketId);
    const { id } = ticket_;
    const states = structure.states.map((s) => s.name);
    if (input.state !== undefined && !states.includes(input.state)) {
      throw new VerbFailure(
        `there is no state "${input.state}"; the states are ${states.join(", ")}`,
      );
    }
    const change = {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.state !== undefined ? { state: input.state } : {}),
    };
    // A live source's title and state: made there, and adopted from its answer.
    if (
      await pushToSource(
        ctx,
        ticket_,
        change,
        input.trigger !== undefined ? { kind: "trigger", name: input.trigger } : undefined,
      )
    ) {
      const ticket = store.get(id);
      if (!ticket) throw new VerbFailure(`the ticket ${input.ticketId} was deleted`);
      return { ticket };
    }
    // No await between the checks and the write (spec 2.3).
    const ticket = store.update(id, { title: input.title, state: input.state });
    if (!ticket) throw new VerbFailure(`the ticket ${input.ticketId} was deleted`);
    upserted(ctx, ticket);
    return { ticket };
  },
});
