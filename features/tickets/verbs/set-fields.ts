import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { Ticket } from "../contract.ts";
import {
  by,
  checkFields,
  checkKey,
  projectId,
  projectStore,
  pushToSource,
  ticketIn,
  ticketRef,
  upserted,
} from "../tickets.ts";
import { fieldValues } from "./create.ts";
import { fillerOf } from "./enrich.ts";

export const setFields = defineVerb({
  name: "tickets.setFields",
  scope: { project: "projectId" },
  risk: "write",
  description:
    "Sets the named fields of a ticket and leaves the others as they are; null clears " +
    "one. Each value is checked against its field's type in the project's structure and " +
    "replaces the whole value, so read the ticket first (tickets.get) and send the full new " +
    "text. A link is an http(s) URL, a path relative to the project, or a path in Claude " +
    "Code's plans folder; a choice is one of its options. It never changes the title or " +
    "the state, and refuses a comments field (post with tickets.comment). In a ticket's own " +
    "session this tool already knows the ticket. On a ticket kept in step with a tracker " +
    "(its `source` is live) the fields `source.owns.fields` names are the tracker's: those " +
    "the tracker lets dev-hub write (`source.writes`) are made there first, and a call naming " +
    "one it doesn't is refused whole; when the tracker can't take them now they are kept as " +
    "an unsent edit and the call fails saying so, writing nothing. The other fields are " +
    "written as on any ticket. A field an enrichment fills (`enriched`) is refused. Emits tickets.upserted. " +
    "Agents get back { key, set } (set: the names of the fields written), not the ticket; " +
    "the UI and the CLI get the ticket.",
  input: z.object({ projectId, ticketId: ticketRef, fields: fieldValues, by }),
  output: z.object({ ticket: Ticket.describe("The ticket as it is now.") }),
  agentReply: ({ ticket }, { fields }) => ({ key: ticket.key, set: Object.keys(fields) }),
  run: async (input, ctx) => {
    const { store, structure } = await projectStore(ctx, input.projectId);
    const found = ticketIn(store, input.projectId, input.ticketId);
    const { id, key } = found;
    const owned = found.source?.live ? found.source.owns.fields : [];
    const what = "change the ticket";
    checkKey(store, id, input.by, key, what);
    // A field an enrichment fills is its command's alone, for the person and agents alike.
    for (const name of Object.keys(input.fields)) {
      const filled = fillerOf(found, name);
      if (filled) throw new VerbFailure(`${filled}; it can't be set here`);
    }
    const values = await checkFields(ctx, input.projectId, structure, input.fields);
    const theirs = Object.entries(values).filter(([name]) => owned.includes(name));
    if (theirs.length > 0) {
      checkKey(store, id, input.by, key, what);
      // The source's fields are made there and adopted from its answer; ours follow.
      await pushToSource(ctx, found, { fields: Object.fromEntries(theirs) });
      for (const [name] of theirs) delete values[name];
      if (Object.keys(values).length === 0) {
        const ticket = store.get(id);
        if (!ticket) throw new VerbFailure(`the ticket ${key} was deleted`);
        return { ticket };
      }
    }
    // After every await: the link may have gone meanwhile; then one synchronous merge (2.3).
    checkKey(store, id, input.by, key, what);
    const ticket = store.mergeFields(id, values);
    if (!ticket) throw new VerbFailure(`the ticket ${key} was deleted`);
    upserted(ctx, ticket);
    return { ticket };
  },
});
