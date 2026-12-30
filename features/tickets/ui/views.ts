// The documents the views follow (spec 8.7, 9.1): a project's structure, card
// and page, each its own live customisation item (core's `useCustomisation`,
// D13), with the feature's default until it loads or when none is set. A
// card or page asks `shownEntries` which entries show for its own ticket,
// from facts built here out of the ticket's store items: its state and
// category, its sessions' most urgent status, its field values and its
// comment count. The names a view may draw and the subjects a condition may
// test follow the structure in force, as core resolves them (an entry naming
// a field that is gone shows nothing).

import {
  customisationKey,
  customisationStore,
  useCustomisation,
  type Condition,
  type Entry,
  type Fact,
  type Facts,
} from "@dev-hub/core/client";
import { useMemo } from "react";
import type { Ticket } from "../contract.ts";
import {
  CARD_FIELD_TYPES,
  DEFAULT_CARD,
  DEFAULT_PAGE,
  DEFAULT_SIDEBAR,
  DEFAULT_START,
  rowFromCard,
  SESSIONS_VALUES,
  SUBJECT_TYPES,
  UNREAD_VALUES,
  type CardDoc,
  type PageDoc,
  type RowDoc,
  type SessionsValue,
  type SidebarDoc,
  type StartAs,
  type StartDoc,
  type UnreadValue,
} from "../customisations.ts";
import { fieldValue, optionsOf, structureOfItem, threadOf, type Structure } from "../structure.ts";
import type { Summary } from "./apply.ts";

export { DEFAULT_CARD, DEFAULT_PAGE, type CardDoc, type PageDoc, type RowDoc };

const FEATURE = "tickets";

/** The structure in force in a project, live. */
export function useStructure(projectId: string): Structure {
  // With the fields running features provide (core's `added`, provided-fields.md 3).
  return structureOfItem(useCustomisation(projectId, FEATURE, "structure"));
}

/** The structure as the store holds it now, for code outside render (a menu being built). */
export function structureNow(projectId: string): Structure {
  const key = customisationKey(projectId, FEATURE, "structure");
  return structureOfItem(customisationStore.getState().items.get(key));
}

/**
 * Loads and follows what the tree's snapshot reads of a project outside
 * render: its sidebar filter, and its structure (the states' order, and the
 * names a rule's conditions are checked against).
 */
export function useFollowSidebar(projectId: string): void {
  useCustomisation(projectId, FEATURE, "sidebar");
  useCustomisation(projectId, FEATURE, "structure");
}

/** The project's sidebar filter now (the tree's snapshot reads it outside render). */
export function sidebarDocNow(projectId: string): SidebarDoc {
  const key = customisationKey(projectId, FEATURE, "sidebar");
  const doc = customisationStore.getState().items.get(key)?.document as SidebarDoc | undefined;
  return doc ?? DEFAULT_SIDEBAR;
}

/**
 * The facts the sidebar filter tests a ticket against: the card's. A ticket
 * with a linked room whose members haven't joined yet has no sessions to
 * summarise, but it is being worked on: its sessions read idle, not none.
 */
export function sidebarFacts(
  ticket: Ticket,
  structure: Structure,
  summary: Summary | undefined,
): Facts {
  const value = sessionsValue(summary);
  const linked = ticket.sessionIds.length + ticket.roomIds.length > 0;
  return factsOf(
    ticket,
    structure,
    value === "none" && linked ? "idle" : value,
    unreadValue(summary),
  );
}

/** The card document in force, live. */
export function useCardDoc(projectId: string): CardDoc {
  return (useCustomisation(projectId, FEATURE, "card")?.document as CardDoc) ?? DEFAULT_CARD;
}

/**
 * The sidebar row's document in force, live (T-12): the project's own once
 * set; until then its card's, in the row's layout, so nothing changes.
 */
export function useRowDoc(projectId: string): RowDoc {
  const row = useCustomisation(projectId, FEATURE, "row");
  const card = useCardDoc(projectId);
  return useMemo(
    () => (row?.set ? (row.document as RowDoc) : rowFromCard(card)),
    [row?.set, row?.document, card],
  );
}

/** How the project's tickets start, live (T-97). */
export function useStartAs(projectId: string): StartAs {
  const doc = useCustomisation(projectId, FEATURE, "start")?.document as StartDoc | undefined;
  return (doc ?? DEFAULT_START).as;
}

/** The page document in force, live. */
export function usePageDoc(projectId: string): PageDoc {
  return (useCustomisation(projectId, FEATURE, "page")?.document as PageDoc) ?? DEFAULT_PAGE;
}

/** The parts a view may draw in this structure: the card's fixed ones (the title too) and one-line fields, or the page's. */
export function partsOf(structure: Structure, view: "card" | "page"): string[] {
  const fields = structure.fields
    .filter((f) => view === "page" || (CARD_FIELD_TYPES as readonly string[]).includes(f.type))
    .map((f) => `field.${f.name}`);
  return [...(view === "card" ? ["title", "key", "state", "sessions"] : ["sessions"]), ...fields];
}

/** A ticket's sessions subject: its most urgent status, idle when none is busy, none without sessions. */
export function sessionsValue(summary: Summary | undefined): SessionsValue {
  if (!summary || summary.total === 0) return "none";
  if (summary.urgent === "waiting") return "needsYou";
  return summary.urgent ?? "idle";
}

/** A ticket's unread subject (T-56): yes while a session finished unseen and none needs you or failed. */
export function unreadValue(summary: Summary | undefined): UnreadValue {
  if (!summary || (summary.unread ?? 0) === 0) return "no";
  return summary.urgent === "waiting" || summary.urgent === "error" ? "no" : "yes";
}

/** The subjects a ticket's summary answers: a view testing one listens to the summaries. */
export const SUMMARY_SUBJECTS: readonly string[] = ["sessions", "unread"];

/** Whether any entry's condition tests this subject: only then does a view listen to it. */
export const tests = (entries: readonly Entry[], subject: string) =>
  entries.some(
    (e) => typeof e !== "string" && (e.when ?? []).some((c: Condition) => c.on === subject),
  );

/** The facts a condition on this ticket is tested against, each with its subject's type and values. */
export function factsOf(
  ticket: Ticket,
  structure: Structure,
  sessions: SessionsValue,
  unread: UnreadValue = "no",
): Facts {
  const facts: Record<string, Fact> = {
    state: { type: "enum", value: ticket.state, values: structure.states.map((s) => s.name) },
    category: { type: "enum", value: ticket.category, values: ["open", "done"] },
    sessions: { type: "enum", value: sessions, values: SESSIONS_VALUES },
    unread: { type: "enum", value: unread, values: UNREAD_VALUES },
  };
  const thread = threadOf(structure);
  for (const field of structure.fields) {
    const type = SUBJECT_TYPES[field.type];
    const name = `field.${field.name}`;
    if (Object.hasOwn(facts, name)) continue;
    facts[name] =
      field.type === "comments"
        ? // Only the thread has comments; an unused extra reads as empty.
          { type, value: field === thread ? ticket.commentCount : 0 }
        : field.type === "choice"
          ? { type, value: fieldValue(ticket.fields, field.name), values: optionsOf(field) }
          : { type, value: fieldValue(ticket.fields, field.name) };
  }
  return facts;
}
