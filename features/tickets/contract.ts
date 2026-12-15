// What the tickets feature hands out: the ticket item (spec 7.1), shared by
// tickets.list, tickets.get and tickets.upserted, and its events. Link keys
// never appear here. Browser-safe: the UI imports these types.

import { z } from "zod";

/** One display-only fact a source gives about a ticket (an assignee, a priority). */
export const SourceDetail = z.object({
  label: z.string().describe("What the value is, e.g. Assignee."),
  value: z.string().describe("The value, as text."),
});

/**
 * Where a ticket comes from (docs/specs/linear.md 1): another feature that
 * keeps it in step with a tracker. Title and state are always the source's
 * while it is live; `owns` names what else is.
 */
export const Source = z.object({
  feature: z.string().describe("The feature that owns the ticket, by name."),
  label: z.string().describe("What people call the source, e.g. Linear."),
  key: z.string().describe("The handle the ticket shows, e.g. ENG-123."),
  url: z
    .string()
    .optional()
    .describe("Where the ticket opens in the source; absent for a source without web pages."),
  live: z
    .boolean()
    .describe(
      "True while the source keeps the ticket in step. False once detached: it keeps its key " +
        "and URL and is edited locally from then on.",
    ),
  note: z.string().nullable().describe("One line saying why it is detached; null while live."),
  details: z
    .array(SourceDetail)
    .describe("Up to 8 facts from the source to show, never edited here."),
  owns: z
    .object({
      fields: z.array(z.string()).describe("The project's fields whose values are the source's."),
      comments: z.boolean().describe("Whether the comment thread is the source's."),
    })
    .describe("What, besides title and state, is the source's while it is live."),
  writes: z
    .array(z.string())
    .describe(
      "The source's parts dev-hub may change while it is live, each made in the source " +
        "first: title, state, field names, and comments for the thread. Others are read-only.",
    ),
  agents: z
    .boolean()
    .describe("Whether agents (the lead, a ticket's sessions) may change those parts too."),
});
export type Source = z.infer<typeof Source>;

/**
 * Fields an enrichment fills on a ticket (docs/specs/enrichment.md 5): a
 * command the person set works their values out; nobody else changes them.
 */
export const Enriched = z.object({
  feature: z.string().describe("The feature that fills them, by name."),
  owner: z.string().describe("That feature's own id for the enrichment."),
  label: z.string().describe("What people call it, e.g. Review pages."),
  fields: z.array(z.string()).describe("The fields it fills, by name."),
});
export type Enriched = z.infer<typeof Enriched>;

export const Ticket = z.object({
  id: z.string().describe("The ticket's id (a UUID); links and verbs point to it."),
  projectId: z.string().describe("The project the ticket belongs to."),
  number: z.number().int().describe("Its place in the project's counter; never reused."),
  key: z
    .string()
    .describe(
      "Its handle in the project: T- and the number (T-12), or its source's key (ENG-123) " +
        "when it has a source.",
    ),
  title: z.string().describe("Short text naming the work."),
  state: z.string().describe("Its state's name, from the project's ordered states."),
  category: z
    .enum(["open", "done"])
    .describe("How dev-hub reads the state: open, or done (closed)."),
  stateKnown: z
    .boolean()
    .describe("False when the stored state is no longer one of the project's states."),
  createdAt: z.string().describe("When it was created (ISO 8601)."),
  updatedAt: z.string().describe("When it last changed (ISO 8601)."),
  sessionIds: z
    .array(z.string())
    .describe("The top-level dev-hub sessions linked to it, oldest link first."),
  roomIds: z
    .array(z.string())
    .describe(
      "The rooms linked to it, oldest link first; their members (rooms.list) count as its " +
        "sessions too. Kept while the rooms feature is off.",
    ),
  fields: z
    .record(z.string(), z.string())
    .describe(
      "The values of the project's fields, keyed by field name; a field without a value " +
        "is left out. A link value is a URL, a path relative to the project, or an " +
        "absolute path in Claude Code's plans folder. Values of fields the structure no " +
        "longer has, or that no longer fit their type, are kept stored but left out.",
    ),
  commentCount: z
    .number()
    .int()
    .describe("How many comments its thread holds; 0 when the project has no thread."),
  source: Source.nullable().describe(
    "Where it comes from when another feature keeps it in step with a tracker (its title, " +
      "state and the fields `owns` names are then the source's, changed there); null for a " +
      "ticket that lives only in dev-hub.",
  ),
  enriched: z
    .array(Enriched)
    .optional()
    .describe(
      "The enrichments that fill some of its fields from a command the user set; those " +
        "fields are read-only to everyone else. Absent when none does.",
    ),
});
export type Ticket = z.infer<typeof Ticket>;

/** How a link field's value resolves now: the ticket page shows "not found" from this. */
export const LinkInfo = z.object({
  kind: z
    .enum(["url", "project", "plan"])
    .describe("url, a file in the project, or a plan file in Claude Code's plans folder."),
  path: z.string().nullable().describe("The file's absolute path; null for a URL."),
  found: z.boolean().describe("Whether the file exists now; always true for a URL."),
});
export type LinkInfo = z.infer<typeof LinkInfo>;

/** Who wrote a comment: set by dev-hub from the call, never by the caller (spec 3.1). */
export const Author = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("person") }),
    z.object({ kind: z.literal("lead") }),
    z.object({ kind: z.literal("session"), sessionId: z.string(), title: z.string() }),
    z.object({ kind: z.literal("agent") }),
    z.object({ kind: z.literal("external"), name: z.string() }),
    z.object({ kind: z.literal("trigger"), name: z.string() }),
  ])
  .describe(
    "person (the user), lead (the lead agent), session (another dev-hub session, with its " +
      "id and its title when it posted), agent (one outside dev-hub's sessions), external " +
      "(someone in the ticket's source, by name) or trigger (a trigger's action, by its name).",
  );
export type Author = z.infer<typeof Author>;

/** A comment's longest text (spec 3.1); the server checks it, the page's box keeps to it. */
export const COMMENT_MAX = 4_000;

export const Comment = z.object({
  seq: z.number().int().describe("Its place in the thread; later comments have higher ones."),
  at: z.string().describe("When it was posted (ISO 8601)."),
  author: Author,
  text: z.string().describe("Markdown."),
});
export type Comment = z.infer<typeof Comment>;

export type TicketsEvent =
  | { type: "tickets.upserted"; ticket: Ticket }
  | { type: "tickets.removed"; id: string; projectId: string }
  /** A structure change altered more tickets than are worth sending one by one: reload the project's. */
  | { type: "tickets.restructured"; projectId: string }
  | { type: "tickets.commented"; ticketId: string; projectId: string; comment: Comment };
