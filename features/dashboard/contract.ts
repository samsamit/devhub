// What the dashboard's verbs answer and its events carry (T-116). Pure: the
// browser imports it too. Every number that depends on a project sits in that
// project's row, so a caller kept to some projects (scope `lists`) gets only
// theirs; no total across projects is ever computed here, the UI adds rows up.

import { z } from "zod";

/**
 * The optional features a dashboard row reads from. Sessions is always there
 * (the dashboard requires it); each of these may be switched off.
 */
export const SOURCES = ["tickets", "pulls", "hiring", "schedules", "triggers"] as const;
export type Source = (typeof SOURCES)[number];

export const SourceState = z
  .enum(["on", "off"])
  .describe("on: the feature runs, so its numbers are in the rows; off: it is switched off.");

export const Sources = z
  .object(
    Object.fromEntries(SOURCES.map((s) => [s, SourceState])) as Record<Source, typeof SourceState>,
  )
  .describe(
    "Which optional features run now; an off one's numbers are left out, never shown as 0.",
  );
export type Sources = z.infer<typeof Sources>;

/** A source that runs but couldn't answer for this project (gh signed out, an error). */
export const Unavailable = z.object({
  source: z.enum(SOURCES).describe("The feature that couldn't answer."),
  reason: z.string().describe("Why, as the feature said it."),
});

export const NowRow = z.object({
  id: z.string().describe("The project's id (projects.list)."),
  name: z.string().describe("The project's name."),
  sessions: z
    .object({
      running: z.number().int().describe("Top-level sessions working now (starting or running)."),
      subagents: z.number().int().describe("Subagents (subsessions) working now."),
      needsYou: z
        .number()
        .int()
        .describe(
          "Sessions waiting for the person (a permission or a question, counted once along a " +
            "subagent's chain). Unread and failed ones are counted apart.",
        ),
      unread: z
        .number()
        .int()
        .describe("Top-level sessions with a finished turn the person hasn't looked at yet."),
      failed: z
        .number()
        .int()
        .describe("Top-level sessions whose last turn failed (status error)."),
      open: z.number().int().describe("Top-level sessions not archived, in any status."),
    })
    .describe("The project's dev-hub sessions now; archived ones left out."),
  tickets: z
    .object({
      open: z.number().int().describe("Open tickets."),
      byState: z
        .array(z.object({ state: z.string(), count: z.number().int() }))
        .describe("Open tickets per state, in the project's own state names, most first."),
    })
    .nullable()
    .describe("Null while tickets is off or couldn't answer."),
  pulls: z
    .object({
      repo: z
        .string()
        .describe("The GitHub repo; two projects on one repo have the same PRs, so count it once."),
      open: z.number().int().describe("Open PRs, drafts included."),
      draft: z.number().int().describe("Of those, drafts."),
      failing: z.number().int().describe("Open PRs whose checks fail, of those read."),
      checksUnread: z
        .number()
        .int()
        .describe("Open PRs whose checks dev-hub hasn't read, so whether they fail isn't known."),
      toReview: z
        .number()
        .int()
        .nullable()
        .describe(
          "PRs that need the person (pulls.needsYou): a review asked, or theirs to act on; one in a " +
            "repo two projects share counts in one of them. Null when not known: a hidden project, " +
            "or it couldn't be read.",
        ),
      checkedAt: z
        .string()
        .nullable()
        .describe("When GitHub last answered for the project's repo (ISO 8601), or null."),
      current: z
        .boolean()
        .describe(
          "Whether pulls keeps the repo's PRs up to date now; false (not polled, or GitHub can't be " +
            "read): these numbers are as last read.",
        ),
    })
    .nullable()
    .describe("Null while pulls is off or couldn't answer, or the project has no GitHub repo."),
  hiring: z
    .object({ waiting: z.number().int().describe("Candidates waiting for the person's decision.") })
    .nullable()
    .describe("Null while hiring is off."),
  schedules: z
    .object({
      on: z.number().int().describe("Schedules switched on."),
      next: z
        .object({ name: z.string(), at: z.string().describe("ISO 8601.") })
        .nullable()
        .describe("The next schedule due, or null when none is on."),
    })
    .nullable()
    .describe("Null while schedules is off."),
  unavailable: z.array(Unavailable).describe("Sources that run but couldn't answer for it."),
});
export type NowRow = z.infer<typeof NowRow>;

export const AccountWindow = z.object({
  label: z.string().describe("Which window: 5-hour, Weekly, or a scoped one such as Weekly Opus."),
  utilization: z.number().nullable().describe("Percent used, 0-100, when known."),
  resetsAt: z.string().nullable().describe("When it resets (ISO 8601), when known."),
});

export const Account = z.object({
  id: z.string().describe("The provider's id."),
  name: z.string().describe("The provider's name, as the person named it."),
  default: z.boolean().describe("True for the provider new sessions start on."),
  windows: z.array(AccountWindow).describe("Its usage windows as last reported."),
});
export type Account = z.infer<typeof Account>;

export const Span = z.object({
  sessionId: z.string(),
  parentId: z
    .string()
    .nullable()
    .describe("Its parent for a subagent; null for a top-level session."),
  title: z.string().nullable().describe("The session's title now; null when it was deleted."),
  status: z.string().describe("running, waiting, error, idle, stopped or starting."),
  from: z.string().describe("When the status began (ISO 8601)."),
  to: z.string().nullable().describe("When it ended (ISO 8601); null while it lasts."),
});
export type Span = z.infer<typeof Span>;

export const Mark = z.object({
  kind: z
    .enum(["pr", "ticket", "failed", "run"])
    .describe(
      "pr: a PR merged; ticket: a ticket done; failed: a session failed; run: a schedule or trigger ran.",
    ),
  at: z.string().describe("When (ISO 8601)."),
  label: z
    .string()
    .describe("What to call it: `#48 Fix login`, `T-31 Add search`, a session's title."),
  ok: z.boolean().describe("False for a failed run or session."),
  ref: z
    .object({
      kind: z.enum(["session", "ticket", "pr", "schedule", "trigger"]),
      id: z.string().describe("The item's id; for a PR its URL."),
    })
    .nullable()
    .describe("What it opens, or null."),
});
export type Mark = z.infer<typeof Mark>;

export const SeriesRow = z.object({
  id: z.string().describe("The project's id."),
  name: z.string().describe("The project's name."),
  spans: z
    .array(Span)
    .describe("Session status spans overlapping the range, from sessions.activity."),
  sessionsSince: z
    .string()
    .describe(
      "Since when spans and cost are recorded (ISO 8601); before it their absence means not recorded.",
    ),
  cost: z
    .array(
      z.object({
        bucket: z.string().describe("Start of the 15-minute UTC bucket (ISO 8601)."),
        provider: z.string().nullable(),
        usd: z.number().describe("Estimated cost in US dollars spent in that bucket."),
      }),
    )
    .describe(
      "Estimated cost per 15 minutes in the range, added when a turn ends; an estimate, not a bill.",
    ),
  sessionsStarted: z
    .array(z.string())
    .describe("When each top-level session in the range started; deleted ones aren't known."),
  ticketsOpened: z
    .array(z.string())
    .nullable()
    .describe(
      "When each ticket in the range was added to dev-hub: made here, or first brought in from " +
        "a tracker (not when it was opened there); null while tickets is off.",
    ),
  ticketsDone: z
    .array(z.string())
    .nullable()
    .describe(
      "When each ticket done in the range last moved into a done state: once per ticket, not one " +
        "reopened since in the range, nor one made or adopted already done; null while tickets is off.",
    ),
  ticketsSince: z
    .string()
    .nullable()
    .describe("Since when done tickets are recorded (ISO 8601); null while tickets is off."),
  prsMerged: z
    .array(z.object({ key: z.string().describe("repo#number"), at: z.string() }))
    .nullable()
    .describe(
      "PRs merged in the range, by GitHub's merge time; null while pulls is off or hasn't read " +
        "the repo, or the project has no GitHub repo.",
    ),
  prsReadTo: z
    .string()
    .nullable()
    .describe(
      "Set when pulls doesn't keep the repo up to date now: merges after this time (ISO 8601) may be missing.",
    ),
  marks: z.array(Mark).describe("What happened, for the timeline, oldest first."),
  runsSince: z
    .string()
    .nullable()
    .describe(
      "Set when more schedule or trigger runs happened than are read: those before this time (ISO 8601) may be missing from the marks.",
    ),
  unavailable: z.array(Unavailable),
});
export type SeriesRow = z.infer<typeof SeriesRow>;

/** The events this feature emits; each carries the changed item (D13). */
export type DashboardEvent =
  | { type: "dashboard.changed"; row: NowRow }
  | { type: "dashboard.removed"; id: string }
  | { type: "dashboard.accounts"; accounts: Account[] }
  | { type: "dashboard.sources"; sources: Sources };
