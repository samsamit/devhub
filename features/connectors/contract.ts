// What the connectors feature hands out (docs/specs/connectors.md 11): the
// kind, connection, target, link and unsent-edit items its verbs return and
// its events carry. No secret, and no part of one, is in any of them.
// Browser-safe: the UI imports these types.

import { z } from "zod";

const Field = z.object({
  name: z.string().describe("The value's name in the setup values or the rule."),
  label: z.string().describe("What the form calls it."),
  type: z
    .enum(["text", "secret", "choice", "boolean", "path", "args"])
    .describe("text, secret (a key; never shown again), choice, boolean, path (a file), args."),
  help: z.string().optional().describe("A line of help under it."),
  required: z.boolean().optional().describe("Whether it must be given."),
  choices: z
    .array(z.object({ value: z.string(), label: z.string() }))
    .optional()
    .describe("For a choice: its values."),
});
export type Field = z.infer<typeof Field>;

export const Kind = z.object({
  kind: z.string().describe("The kind's name: linear or custom."),
  label: z.string().describe("Its name for people."),
  setup: z.array(Field).describe("The connection's setup fields; at most one is a secret."),
});
export type Kind = z.infer<typeof Kind>;

export const CONNECTION_STATES = ["ok", "refused", "unreadable", "changed"] as const;
export const SetupValues = z.record(
  z.string(),
  z.union([z.string(), z.boolean(), z.array(z.string())]),
);

export const Connection = z.object({
  id: z.string().describe("The connection's id, for connectors.link and the other verbs."),
  kind: z.string().describe("Its kind (connectors.kinds)."),
  kindLabel: z.string().describe("The kind's name for people: Linear, Custom."),
  label: z.string().describe("Its name: the Linear workspace's, or the one the person gave."),
  account: z.string().describe("Who its credential acts as (a Linear user), or what it reads."),
  canWrite: z.boolean().nullable().describe("Whether it can write back; null when unknown."),
  values: SetupValues.describe("Its setup values, never the secret."),
  hasSecret: z.boolean().describe("Whether dev-hub holds a secret for it."),
  rule: z.array(Field).describe("The entry rule fields a project's link fills in."),
  writes: z.array(z.string()).describe("What dev-hub may write back to it, by catalogue name."),
  intervalMinutes: z.number().describe("How often its links ask for what changed."),
  state: z
    .enum(CONNECTION_STATES)
    .describe(
      "ok: it answered when last used; refused: its key was refused, syncing stopped until the " +
        "user replaces it; unreadable: dev-hub couldn't read the key from its secret store; " +
        "changed: a Custom command's file changed since the user set it, and runs only after " +
        "the user confirms it.",
    ),
  stateText: z.string().nullable().describe("The state in plain words; null while it is ok."),
  checkedAt: z.string().describe("When it was last checked (ISO 8601)."),
  links: z.number().int().describe("How many projects follow one of its targets."),
  enriches: z
    .array(z.object({ name: z.string(), label: z.string() }))
    .nullable()
    .describe(
      "For a command that fills fields on tickets (an enrichment): the values it works out " +
        "per ticket, by name; null for a connection that doesn't.",
    ),
});
export type Connection = z.infer<typeof Connection>;

/** A target's state as dev-hub reads it (linear.md 3.1). */
export const TargetState = z.object({
  name: z.string().describe("The state's name in the source, e.g. In Review."),
  slug: z
    .string()
    .describe("The dev-hub state name it corresponds to: lowercased, other characters as _."),
  category: z.enum(["open", "done"]).describe("Whether the source counts it as done."),
});
export type TargetState = z.infer<typeof TargetState>;

export const Target = z.object({
  id: z.string().describe("The target's id in the source, for connectors.link."),
  key: z.string().describe("Its short key (a Linear team's ENG); its name when it has none."),
  name: z.string().describe("Its name."),
  states: z.array(TargetState).describe("Its states in workflow order."),
});
export type Target = z.infer<typeof Target>;

export const ERROR_KINDS = ["key", "rate", "network", "source"] as const;

export const Link = z.object({
  projectId: z.string().describe("The dev-hub project."),
  connectionId: z.string().describe("The connection it follows a target of."),
  connectionLabel: z.string().describe("That connection's name."),
  label: z.string().describe("What its tickets call the source: Linear, or a Custom name."),
  kind: z.string().describe("The connection's kind."),
  target: z.string().describe("The target's id."),
  targetKey: z.string().describe("The target's key (ENG)."),
  targetName: z.string().describe("The target's name."),
  rule: z
    .record(z.string(), z.union([z.string(), z.boolean()]))
    .describe("The entry rule's values, by the connection's rule fields."),
  syncedAt: z.string().nullable().describe("When it last synced (ISO 8601), if ever."),
  error: z
    .string()
    .nullable()
    .describe("Why it isn't syncing, in plain words; null while all is well."),
  errorKind: z
    .enum(ERROR_KINDS)
    .nullable()
    .describe(
      "key (the key was refused or can't be read: replace it), rate (the source's rate limit), " +
        "network (it can't be reached), source (it answered with an error).",
    ),
  retryAt: z
    .string()
    .nullable()
    .describe("When dev-hub tries again on its own (ISO 8601); null when it won't or needn't."),
  note: z
    .string()
    .nullable()
    .describe("Something to look at though syncing works, e.g. records it stopped returning."),
  tickets: z.number().int().describe("How many of the project's tickets are in step."),
  detached: z.number().int().describe("How many were in step and no longer are."),
  states: z.array(TargetState).describe("The target's states as last read, in workflow order."),
  missingStates: z
    .array(z.string())
    .describe(
      "The target's states (as dev-hub state names) the project's structure lacks: tickets in " +
        "them show in the board's Unknown column until the project adds them.",
    ),
  description: z
    .boolean()
    .describe("Whether the project's structure has a markdown field named description."),
  mappingSet: z
    .boolean()
    .describe(
      "Whether the project set its own connectors.mapping; false while the default applies.",
    ),
  undo: z
    .object({
      at: z.string().describe("When the mapping last changed (ISO 8601)."),
      fields: z.array(z.string()).describe("The fields that change made the source's."),
      labels: z.array(z.string()).describe("Those fields' labels, in the same order."),
      replaced: z
        .number()
        .int()
        .describe(
          "How many synced tickets had a dev-hub value there, which the source's replaced.",
        ),
    })
    .nullable()
    .describe("The last mapping change, which connectors.undoMapping can undo; null when none."),
  agentsWrite: z
    .boolean()
    .describe(
      "Whether agents (the lead, a ticket's sessions) may change synced tickets' source parts; " +
        "off by default, set by the user (connectors.link, connectors.configure).",
    ),
  unsent: z
    .number()
    .int()
    .describe("How many edits haven't gone to the source (connectors.unsent)."),
});
export type Link = z.infer<typeof Link>;

export const UNSENT_STATUSES = ["waiting", "refused", "conflict", "detached"] as const;

const Values = z.object({
  title: z.string(),
  state: z.string(),
  fields: z.record(z.string(), z.string().nullable()),
});

/** An edit of a synced ticket that didn't go to its source (linear.md, slice 2). */
export const Unsent = z.object({
  id: z.string().describe("The unsent edit's id, for connectors.send and connectors.drop."),
  projectId: z.string().describe("The project."),
  ticketId: z.string().describe("The ticket it changes."),
  key: z.string().describe("The ticket's key (ENG-123)."),
  parts: z
    .array(z.string())
    .describe("What it changes: title, state, field names, or comments for a comment."),
  change: z
    .object({
      title: z.string().optional(),
      state: z.string().optional(),
      fields: z.record(z.string(), z.string().nullable()).optional(),
      comment: z.string().optional(),
    })
    .describe("The values it would write (null clears a field), or the comment's text."),
  before: Values.describe(
    "What the ticket showed when the edit was made; for a conflict or an edit kept on " +
      "re-attach, the source's values it would replace (as read then).",
  ),
  author: z
    .object({ kind: z.string(), title: z.string().optional() })
    .describe("Who made it: person, lead, session (with its title) or agent."),
  status: z
    .enum(UNSENT_STATUSES)
    .describe(
      "waiting: the source couldn't be reached; it goes out with the next sync. refused: the " +
        "source refused it; the user sends it again or drops it. conflict: the source changed " +
        "the same part since; detached: it was edited here while the ticket was detached, and " +
        "the ticket took the source's value when it came back. The user sends either anyway " +
        "or drops it.",
    ),
  reason: z.string().describe("Why it didn't go out, in plain words."),
  at: z.string().describe("When the edit was made (ISO 8601)."),
  triedAt: z.string().nullable().describe("When it was last tried (ISO 8601)."),
});
export type Unsent = z.infer<typeof Unsent>;

/** A project's enrichment (docs/specs/enrichment.md): a command's values in some of its fields. */
export const Enrichment = z.object({
  id: z.string().describe("The enrichment's id."),
  projectId: z.string().describe("The project whose tickets it fills."),
  connectionId: z.string().describe("The Custom connection whose command works the values out."),
  label: z.string().describe("Its name: the connection's."),
  fields: z
    .array(
      z.object({
        name: z.string().describe("The value's name in the command's catalogue."),
        label: z.string().describe("The value's label."),
        field: z.string().nullable().describe("The project's field it goes into; null: unused."),
      }),
    )
    .describe("The command's values and where each goes."),
  intervalMinutes: z.number().describe("How often it asks about every open ticket."),
  checkedAt: z.string().nullable().describe("When its last round ended (ISO 8601)."),
  tickets: z.number().int().describe("How many tickets it has answered for."),
  failing: z.number().int().describe("How many of those failed the last time they were asked."),
  error: z
    .string()
    .nullable()
    .describe("Why it stopped asking (a changed or refused command); null while it asks."),
});
export type Enrichment = z.infer<typeof Enrichment>;

/** One enrichment's last answer for one ticket. */
export const EnrichedStatus = z.object({
  enrichmentId: z.string().describe("The enrichment."),
  label: z.string().describe("Its name."),
  checkedAt: z.string().nullable().describe("When it last answered for the ticket (ISO 8601)."),
  error: z.string().nullable().describe("Why that answer failed; null when it worked."),
});
export type EnrichedStatus = z.infer<typeof EnrichedStatus>;

export type ConnectorsEvent =
  | { type: "connectors.link"; link: Link }
  | { type: "connectors.unlinked"; projectId: string }
  | { type: "connectors.connection"; connection: Connection }
  | { type: "connectors.connectionRemoved"; id: string }
  /** A project's enrichments as they are now (empty once none is left). */
  | { type: "connectors.enrichments"; projectId: string; enrichments: Enrichment[] }
  /** One ticket's enrichment answers as they are now. */
  | { type: "connectors.enriched"; projectId: string; ticketId: string; statuses: EnrichedStatus[] }
  /** One ticket's unsent edits as they are now (empty once none is left). */
  | { type: "connectors.unsent"; projectId: string; ticketId: string; unsent: Unsent[] };
