// Placeholders (spec 7): plain replacements in the texts of notify, comment
// and reportToLead. No expressions, conditionals or defaults; a name that isn't
// listed is refused when the trigger is saved.

import type { Kind } from "./contract.ts";

/** `agentWritable`: text an agent can write (a title, a field), which a looser-mode job would obey. */
export type Placeholder = { name: string; description: string; agentWritable?: true };

const COMMON: Placeholder[] = [
  { name: "trigger.name", description: "The trigger's name." },
  { name: "project.name", description: "The project's name." },
];

/** A pull request's or workspace's ticket, when it has one (empty otherwise). */
const TICKET_OF_ITEM: Placeholder[] = [
  { name: "ticket.key", description: "Its ticket's key (empty without one)." },
  { name: "ticket.title", description: "Its ticket's title.", agentWritable: true },
  { name: "ticket.state", description: "Its ticket's state." },
  { name: "ticket.category", description: "open or done." },
];

/** What each kind offers; `triggers.catalogue` lists them. */
export const PLACEHOLDERS: Record<Kind, Placeholder[]> = {
  ticket: [
    { name: "ticket.key", description: "The ticket's key, e.g. T-12." },
    { name: "ticket.title", description: "The ticket's title.", agentWritable: true },
    { name: "ticket.state", description: "The ticket's state." },
    { name: "ticket.category", description: "open or done." },
    {
      name: "ticket.field.<name>",
      description: "A field's value (one project's trigger only; empty when it has none).",
      agentWritable: true,
    },
    ...COMMON,
  ],
  session: [
    { name: "session.title", description: "The session's title.", agentWritable: true },
    { name: "session.status", description: "The session's status (idle, stopped, error ...)." },
    ...COMMON,
  ],
  pull: [
    { name: "pull.number", description: "The pull request's number." },
    { name: "pull.title", description: "Its title.", agentWritable: true },
    { name: "pull.state", description: "open, draft, merged or closed." },
    { name: "pull.url", description: "Its link on GitHub." },
    ...TICKET_OF_ITEM,
    ...COMMON,
  ],
  workspace: [
    { name: "workspace.path", description: "The workspace's folder." },
    { name: "workspace.branch", description: "Its branch.", agentWritable: true },
    {
      name: "workspace.report",
      description: "What removeWorkspace reported, in the actions after it (else empty).",
      agentWritable: true,
    },
    ...TICKET_OF_ITEM,
    ...COMMON,
  ],
};

const TOKEN = /\{([A-Za-z][A-Za-z0-9_.]*)\}/g;
const VALUE_MAX = 500;

/**
 * The first name in `text` that isn't a placeholder of the kind, or undefined.
 * `fields` are the field names a project's trigger may use; null (an
 * all-projects trigger) allows none.
 */
export function unknownPlaceholder(
  text: string,
  kind: Kind,
  fields: readonly string[] | null,
): string | undefined {
  const known = new Set(PLACEHOLDERS[kind].map((p) => p.name));
  for (const [, name] of text.matchAll(TOKEN)) {
    if (known.has(name!)) continue;
    const field = name!.match(/^ticket\.field\.([a-z][a-z0-9_]*)$/)?.[1];
    if (field && fields?.includes(field)) continue;
    return name;
  }
  return undefined;
}

/**
 * `text` with each placeholder replaced by its value, cut to `max` characters in
 * all (where the text goes). A field with no value is empty text; an unlisted
 * name stays as written.
 */
export function fill(text: string, values: Readonly<Record<string, string>>, max: number): string {
  const filled = text.replace(TOKEN, (whole, name: string) =>
    Object.hasOwn(values, name)
      ? (values[name] ?? "").slice(0, VALUE_MAX)
      : name.startsWith("ticket.field.")
        ? ""
        : whole,
  );
  return filled.slice(0, max);
}

/**
 * The placeholders in `text` that an agent can write (the looser-mode job's warning, spec 7),
 * from a kind's list as `triggers.catalogue` gives it.
 */
export function agentWritten(
  text: string,
  placeholders: readonly { name: string; agentWritable?: boolean }[],
): string[] {
  const risky = placeholders.filter((p) => p.agentWritable).map((p) => p.name);
  const used = [...text.matchAll(TOKEN)].map((m) => m[1]!);
  return [
    ...new Set(
      used.filter((n) =>
        risky.some((r) => r === n || (r.endsWith("<name>") && n.startsWith(r.slice(0, -6)))),
      ),
    ),
  ];
}
