// What Linear sends (docs/specs/ticket-integrations.md 3.2): the fixed list of
// values a mapping may read, one per leaf of the issues query (client.ts).
// No paths: `from` is a name from this list, so core can check it. Each entry
// has a label for people and the words the suggested mapping matches on.
// Browser-safe.

import type { Issue } from "./client.ts";

export type ValueType = "text" | "markdown" | "number" | "date" | "list";

export type CatalogueEntry = {
  name: string;
  label: string;
  type: ValueType;
  /** Other words a project's field may be called for this value (lowercase, letters and digits). */
  words: readonly string[];
  /** The value as text; null when the issue has none. */
  read: (issue: Issue) => string | null;
};

const text = (value: string | null | undefined) => (value && value.trim() ? value : null);
const number = (value: number | null | undefined) =>
  value === null || value === undefined ? null : String(value);

export const CATALOGUE: readonly CatalogueEntry[] = [
  {
    name: "identifier",
    label: "Identifier",
    type: "text",
    words: ["key", "id"],
    read: (i) => i.identifier,
  },
  {
    name: "title",
    label: "Title",
    type: "text",
    words: ["header", "name", "summary"],
    read: (i) => text(i.title),
  },
  {
    name: "description",
    label: "Description",
    type: "markdown",
    words: ["body", "details"],
    read: (i) => text(i.description),
  },
  { name: "url", label: "Link", type: "text", words: ["url", "linear"], read: (i) => i.url },
  {
    name: "state.name",
    label: "State",
    type: "text",
    words: ["status"],
    read: (i) => i.state.name,
  },
  { name: "state.type", label: "State type", type: "text", words: [], read: (i) => i.state.type },
  {
    name: "assignee.name",
    label: "Assignee",
    type: "text",
    words: ["owner", "assigned"],
    read: (i) => text(i.assignee?.name),
  },
  {
    name: "creator.name",
    label: "Creator",
    type: "text",
    words: ["author", "reporter"],
    read: (i) => text(i.creator?.name),
  },
  {
    name: "priorityLabel",
    label: "Priority",
    type: "text",
    words: ["priority"],
    // "No priority" is Linear's way of saying none.
    read: (i) => (i.priority ? text(i.priorityLabel) : null),
  },
  {
    name: "priority",
    label: "Priority number",
    type: "number",
    words: [],
    read: (i) => (i.priority ? String(i.priority) : null),
  },
  {
    name: "estimate",
    label: "Estimate",
    type: "number",
    words: ["points", "size"],
    read: (i) => number(i.estimate),
  },
  {
    name: "labels",
    label: "Labels",
    type: "list",
    words: ["tags"],
    read: (i) => text((i.labels?.nodes ?? []).map((l) => l.name).join(", ")),
  },
  {
    name: "project.name",
    label: "Project",
    type: "text",
    words: ["project"],
    read: (i) => text(i.project?.name),
  },
  {
    name: "cycle.name",
    label: "Cycle",
    type: "text",
    words: ["sprint", "iteration"],
    read: (i) =>
      text(i.cycle?.name) ??
      (typeof i.cycle?.number === "number" ? `Cycle ${i.cycle.number}` : null),
  },
  { name: "team.key", label: "Team key", type: "text", words: [], read: (i) => i.team.key },
  {
    name: "team.name",
    label: "Team",
    type: "text",
    words: ["team"],
    read: (i) => text(i.team.name),
  },
  {
    name: "parent.identifier",
    label: "Parent",
    type: "text",
    words: ["epic"],
    read: (i) => text(i.parent?.identifier),
  },
  {
    name: "dueDate",
    label: "Due date",
    type: "date",
    words: ["due", "deadline"],
    read: (i) => text(i.dueDate),
  },
  {
    name: "branchName",
    label: "Branch",
    type: "text",
    words: ["branch"],
    read: (i) => text(i.branchName),
  },
  {
    name: "createdAt",
    label: "Created",
    type: "date",
    words: ["created"],
    read: (i) => text(i.createdAt),
  },
  {
    name: "updatedAt",
    label: "Updated",
    type: "date",
    words: ["updated"],
    read: (i) => text(i.updatedAt),
  },
];

export const CATALOGUE_NAMES = CATALOGUE.map((e) => e.name);
export const CATALOGUE_LABELS = Object.fromEntries(CATALOGUE.map((e) => [e.name, e.label]));

const byName = new Map(CATALOGUE.map((e) => [e.name, e]));
export const entryOf = (name: string) => byName.get(name);

/** An issue's value for a catalogue name, as text; null for none or an unknown name. */
export const readValue = (issue: Issue, name: string): string | null =>
  byName.get(name)?.read(issue) ?? null;
