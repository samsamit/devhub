// Tickets in the context picker (docs/specs/context-picker.md 1): from the
// client's own store; the chat's project's first.

import { matchOptions, type ContextKind, type ContextOption } from "@dev-hub/core/client";
import { TicketIcon } from "lucide-react";
import type { Ticket } from "../contract.ts";
import { projectsStore, ticketsStore } from "./data.ts";
import { ticketFor } from "./mentions.tsx";

/** A ticket as an item that can go along as context: board cards and the ticket page are picked as it. */
export const ticketOption = (t: Ticket): ContextOption => {
  const project = projectsStore.getState().items.get(t.projectId)?.name;
  return {
    kind: "ticket",
    target: t.key,
    params: { project: t.projectId },
    title: t.title,
    detail: [t.key, project, t.state].filter(Boolean).join(" · "),
  };
};

export const ticketsContext: ContextKind = {
  kind: "ticket",
  label: "Tickets",
  icon: TicketIcon,
  order: 10,
  search: (query, scope) => {
    const all = [...ticketsStore.getState().items.values()].toSorted(
      (a, b) =>
        Number(b.projectId === scope.project) - Number(a.projectId === scope.project) ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
    return matchOptions(all.map(ticketOption), query);
  },
  fromTree: (id) => {
    const ticket = ticketsStore.getState().items.get(id);
    return ticket ? ticketOption(ticket) : null;
  },
  // A mention names a ticket by its key, in the project its link names or the chat's, as its chip does.
  fromMention: (target, params, scope) => {
    const { items } = ticketsStore.getState();
    const id = ticketFor(
      items.values(),
      projectsStore.getState().items.values(),
      target,
      params.project,
      scope.project,
    );
    const ticket = items.get(id);
    return ticket ? ticketOption(ticket) : null;
  },
};
