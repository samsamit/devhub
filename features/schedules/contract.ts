// The shapes schedules' verbs and events carry (spec 1). Pure, and free of
// Node, so the browser reads its types and constants too.

import { z } from "zod";
import { Rule } from "./rule.ts";

/** Claude Code's permission modes, as the sessions feature takes them (sessions.setPermissionMode). */
export const PERMISSION_MODES = [
  "default",
  "plan",
  "acceptEdits",
  "auto",
  "dontAsk",
  "bypassPermissions",
] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

/** The modes sessions.start takes and an agent may choose; looser ones are the person's grant. */
export const ASKING_MODES: readonly PermissionMode[] = ["default", "plan"];
export const isLoose = (mode: PermissionMode) => !ASKING_MODES.includes(mode);
/** How much a mode lets sessions do without asking: plan, default, then the looser ones. */
export const modeRank = (mode: PermissionMode) =>
  mode === "plan" ? 0 : mode === "default" ? 1 : 1 + PERMISSION_MODES.indexOf(mode);

export const PermissionModeSchema = z
  .enum(PERMISSION_MODES)
  .describe(
    "The permission mode the schedule's sessions start in. default: a run stops at the first " +
      "edit or command that needs an OK and waits for the user. plan: only reads and plans. " +
      "Looser modes let a run work unattended and are the user's alone to choose: acceptEdits " +
      "(edits files without asking), auto (a classifier decides each tool call), dontAsk " +
      "(never asks; what isn't pre-allowed is refused), bypassPermissions (runs everything " +
      "without asking; risky).",
  );

export const OUTCOMES = ["started", "skipped", "missed", "waiting", "failed"] as const;
export type Outcome = (typeof OUTCOMES)[number];

export const Run = z.object({
  id: z.number().int().describe("The run's number, rising over time."),
  scheduleId: z.string().describe("The schedule it is a run of."),
  at: z.string().describe("When the schedule was due, or was run by hand (ISO 8601)."),
  outcome: z
    .enum(OUTCOMES)
    .describe(
      "started: a session was started (sessionId). skipped: it came due while its previous " +
        "run was still working. missed: it came due while dev-hub was stopped or the machine " +
        "slept; never replayed. waiting: Claude's usage limit held; it starts after the " +
        "reset. failed: the session couldn't start (note says why).",
    ),
  sessionId: z
    .string()
    .nullable()
    .describe(
      "started: the session the run started (read it with sessions.transcript). skipped: " +
        "the earlier run's session still at work, when one was. Else null.",
    ),
  note: z.string().describe("Why it was skipped, missed, held or failed; may be empty."),
});
export type Run = z.infer<typeof Run>;

export const Schedule = z.object({
  id: z.string().describe("The schedule's id."),
  projectId: z.string().describe("The project its sessions run in."),
  name: z.string().describe("What the user calls it."),
  prompt: z.string().describe("The first message of each run's session."),
  rule: Rule,
  permissionMode: PermissionModeSchema,
  on: z.boolean().describe("Whether dev-hub starts it when due; off keeps it and its runs."),
  nextAt: z.string().nullable().describe("When it is next due (ISO 8601); null while off."),
  lastRun: Run.nullable().describe("Its latest run, or null before the first."),
  createdAt: z.string().describe("When it was created (ISO 8601)."),
  updatedAt: z.string().describe("When it was last changed by a verb (ISO 8601)."),
});
export type Schedule = z.infer<typeof Schedule>;

export type SchedulesEvent =
  | { type: "schedules.upserted"; schedule: Schedule }
  | { type: "schedules.removed"; id: string; projectId: string };
