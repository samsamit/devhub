// The ticket's context provider (docs/specs/context-picker.md 4): a ticket the
// person attaches to a message, read by core's hub.context.

import type { ContextProvider } from "@dev-hub/core";
import { threadOf } from "./structure.ts";
import { ticketContextText, type Thread } from "./block.ts";
import { BLOCK_COMMENTS, linksOf, linksStore, projectStore } from "./tickets.ts";

/** The most comments a full ticket carries (core caps the text too). */
const FULL_COMMENTS = 200;

export const ticketContext: ContextProvider = {
  kind: "ticket",
  read: async ({ target, params }, mode, ctx) => {
    // A picked ticket names its project; a bare id finds its own.
    const project = params.project ?? linksStore(ctx).projectOf(target);
    if (!project) return null;
    const { store, structure } = await projectStore(ctx, project);
    const ticket = store.find(project, target);
    if (!ticket) return null;
    const links = await linksOf(ctx, ticket, structure);
    const limit = mode === "full" ? FULL_COMMENTS : BLOCK_COMMENTS;
    const thread: Thread | undefined = threadOf(structure)
      ? {
          comments: store.comments(ticket.id, { limit }).comments,
          total: store.get(ticket.id)?.commentCount ?? ticket.commentCount,
        }
      : undefined;
    return {
      title: `${ticket.key} ${ticket.title}`,
      text: ticketContextText(ticket, structure, links, thread, mode === "full"),
    };
  },
};
