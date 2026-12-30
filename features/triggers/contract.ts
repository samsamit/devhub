// What triggers' verbs, events and tables carry (docs/specs/triggers.md 1, 6,
// 8, 12, 13). Pure, so the Settings page of a later slice reads the types and
// constants too.

import { z } from "zod";

export const KINDS = ["ticket", "session", "pull", "workspace"] as const;
export type Kind = (typeof KINDS)[number];

export const STATES = ["off", "on", "paused"] as const;
export type State = (typeof STATES)[number];

/** 30 days, in minutes (spec 1). */
export const HELD_FOR_MAX = 43_200;
/** A trigger's hourly runs are capped here, whatever its own `maxPerHour` says (spec 8). */
export const RUNS_PER_HOUR = 20;
/** Every trigger's actions together in the rolling hour (spec 8). */
export const ACTIONS_PER_HOUR = 100;
export const ACTIONS_MAX = 8;
/** A script's time limit: 60 s unless set, at most 10 minutes (spec 6). */
export const SCRIPT_TIMEOUT_DEFAULT = 60;
export const SCRIPT_TIMEOUT_MAX = 600;
export const RUNS_KEPT = 200;
export const TEXT_MAX = 1_500;
/** What a startSession waiting for a job slot says it waits for; a freed slot wakes the rows ending in it. */
export const SLOTS_NOTE = "waiting for a free job slot";

/** Claude Code's permission modes, as sessions.setPermissionMode takes them (a feature keeps its own copy). */
export const PERMISSION_MODES = [
  "default",
  "plan",
  "acceptEdits",
  "auto",
  "dontAsk",
  "bypassPermissions",
] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];
/** A looser mode asks less than default or plan: the person's alone to choose (spec 6). */
export const isLoose = (mode: PermissionMode) => mode !== "default" && mode !== "plan";

const word = z.string().max(200);
export const ConditionSchema = z.union([
  z.object({ on: word, is: word }).strict(),
  z.object({ on: word, not: word }).strict(),
  z.object({ on: word, empty: z.boolean() }).strict(),
]);
export const ConditionsSchema = z
  .array(ConditionSchema)
  .max(50)
  .describe(
    "Core's rule language over the kind's subjects (triggers.catalogue lists them): a list " +
      'of { "on": subject, "is": value } | { "on", "not": value } | { "on", "empty": true|false }, ' +
      "all of which must hold. At least one.",
  );

const actionId = z
  .string()
  .min(1)
  .max(200)
  .optional()
  .describe("The action's stable id; left out, dev-hub makes one.");
const text = (what: string) => z.string().trim().min(1).max(TEXT_MAX).describe(what);

/** The actions of this slice; the others join the union in later slices (spec 6). */
export const ActionInput = z.discriminatedUnion("type", [
  z
    .object({
      id: actionId,
      type: z.literal("notify"),
      text: text("What the person is told, in Needs you. Placeholders are filled in."),
    })
    .describe("Tell me: a card in Needs you."),
  z
    .object({
      id: actionId,
      type: z.literal("reportToLead"),
      text: text("What the lead is told in its next wake. Placeholders are filled in."),
    })
    .describe("Tell the lead, in its next wake."),
  z
    .object({
      id: actionId,
      type: z.literal("comment"),
      text: text("The comment, signed Trigger: <name>. Placeholders are filled in."),
    })
    .describe("Comment on the ticket."),
  z
    .object({
      id: actionId,
      type: z.literal("stopSessions"),
      includeWaiting: z
        .boolean()
        .optional()
        .describe(
          "true: also stop sessions waiting for the person. Default false: those are left alone.",
        ),
    })
    .describe("Stop the ticket's sessions (the session itself, on a session); they resume later."),
  z
    .object({
      id: actionId,
      type: z.literal("archiveSessions"),
      includeWaiting: z
        .boolean()
        .optional()
        .describe(
          "true: also archive sessions waiting for the person. Default false: those are left alone.",
        ),
    })
    .describe("Stop, then archive, the ticket's sessions (the session itself, on a session)."),
  z
    .object({
      id: actionId,
      type: z.literal("startSession"),
      prompt: text(
        "The new session's first message: what it is for. Placeholders are filled in; with a looser mode, " +
          "text an agent can write ({ticket.title}, fields, {session.title}) is a risk.",
      ),
      permissionMode: z
        .enum(PERMISSION_MODES)
        .optional()
        .describe(
          "default (the default), plan, or a looser mode (acceptEdits, auto, dontAsk, " +
            "bypassPermissions): looser modes are the user's alone to choose, and the session " +
            "then starts without the trigger's maker, so no agent may steer it.",
        ),
      model: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe("A model value from sessions.commands; omit for the user's default."),
      bindTicket: z
        .boolean()
        .optional()
        .describe(
          "true: start it as work on the item's ticket (tickets.start: the ticket block, the " +
            "ticket's tools, the workspace). Default false.",
        ),
      as: z
        .enum(["session", "room"])
        .optional()
        .describe(
          "With bindTicket: start the ticket in a session or in a room, whose own lead adds " +
            "members; they start in the user's start mode, so a room takes no model or " +
            "permissionMode and needs the all-projects opt-in as a looser mode does. Skipped while the ticket has a " +
            "room that isn't closed. Omit in triggers.create for what the project's tickets start as then " +
            "(a session in an all-projects trigger, or with a model or mode); it is " +
            "stored, so a later change of the project's setting changes no trigger. In triggers.update " +
            "an action without it stays what it was, a new one is a session.",
        ),
    })
    .describe(
      "Start a session with a prompt, or a room on the ticket: one live job per item, three per trigger.",
    ),
  z
    .object({
      id: actionId,
      type: z.literal("moveTicket"),
      state: z
        .string()
        .min(1)
        .max(200)
        .describe("A state's name from the project's states; not for all-projects triggers."),
    })
    .describe("Move the item's ticket to a state (a live source such as Linear gets the move)."),
  z
    .object({
      id: actionId,
      type: z.literal("removeWorkspace"),
      requireMerged: z
        .boolean()
        .optional()
        .describe("Default true: only when its branch is merged or has no commits of its own."),
      worktreeOnly: z
        .boolean()
        .optional()
        .describe("Default true: leave a custom workspace (the person's own command) alone."),
    })
    .describe(
      "Remove the workspace (a workspace item's): the user's own action. The branch stays; " +
        "uncommitted changes and a running session always refuse.",
    ),
  z
    .object({
      id: actionId,
      type: z.literal("script"),
      timeoutSec: z
        .number()
        .int()
        .min(1)
        .max(SCRIPT_TIMEOUT_MAX)
        .optional()
        .describe(
          `Seconds it may run; default ${SCRIPT_TIMEOUT_DEFAULT}, at most ${SCRIPT_TIMEOUT_MAX}.`,
        ),
    })
    .describe(
      "Run the user's own script (the user's alone): the command is set with " +
        "triggers.setCommand, by the user only, and pinned; the item comes as JSON on its standard input.",
    ),
]);
export type ActionInput = z.infer<typeof ActionInput>;

export type Action =
  | { id: string; type: "notify"; text: string }
  | { id: string; type: "reportToLead"; text: string }
  | { id: string; type: "comment"; text: string }
  | { id: string; type: "stopSessions"; includeWaiting: boolean }
  | { id: string; type: "archiveSessions"; includeWaiting: boolean }
  | {
      id: string;
      type: "startSession";
      prompt: string;
      permissionMode: PermissionMode;
      model?: string;
      bindTicket: boolean;
      /** Stored only for a room: absent is a session. */
      as?: "session" | "room";
    }
  | { id: string; type: "moveTicket"; state: string }
  | { id: string; type: "removeWorkspace"; requireMerged: boolean; worktreeOnly: boolean }
  | { id: string; type: "script"; timeoutSec: number };
export type ActionType = Action["type"];

/** A stored action as verbs and events carry it: the input's shape with every option filled in. */
export const ActionSchema = z
  .looseObject({
    id: z.string().describe("The action's stable id."),
    type: z.string().describe("What it does: an action type of triggers.catalogue."),
  })
  .describe(
    "The action as triggers.create takes it, with its defaults filled in (permissionMode " +
      "default, bindTicket false, includeWaiting false, requireMerged and worktreeOnly true).",
  );

/** Spec 6: safe tells someone, changes can be undone, yours only the person may switch on. */
export type ActionClass = "safe" | "changes" | "yours";
export const ACTION_CLASS: Record<ActionType, ActionClass> = {
  notify: "safe",
  reportToLead: "safe",
  comment: "safe",
  stopSessions: "changes",
  archiveSessions: "changes",
  startSession: "changes",
  moveTicket: "changes",
  removeWorkspace: "yours",
  script: "yours",
};
/** An action's class as it is set: a job in a looser mode is the person's own (spec 6). */
export const classOfAction = (a: Action | ActionInput): ActionClass =>
  a.type === "startSession" &&
  // A room's members start in the person's start mode, which may be a looser one.
  (a.as === "room" || (a.permissionMode && isLoose(a.permissionMode)))
    ? "yours"
    : ACTION_CLASS[a.type];

/** A script action's command as it was pinned (spec 6): the command line and the fingerprint of its files. */
export type Pin = {
  command: string;
  args: string[];
  fingerprint: string;
  /** Each pinned file (the executable first), as its real path and hash. */
  files: { path: string; sha: string }[];
};

export const CommandState = z.object({
  actionId: z.string().describe("The script action."),
  command: z.string().nullable().describe("The pinned executable, or null when none is set."),
  args: z.array(z.string()).describe("Its arguments."),
  state: z
    .enum(["pinned", "changed", "notSet"])
    .describe(
      "pinned: the files are as pinned; changed: a file differs or a path now leads into a " +
        "project (the trigger pauses until the user confirms); notSet: no command yet.",
    ),
  fingerprint: z.string().optional().describe("The pinned fingerprint."),
  reason: z.string().optional().describe("For changed: which file differs."),
});
export type CommandState = z.infer<typeof CommandState>;

export const ACTION_OUTCOMES = ["done", "pending", "skipped", "failed"] as const;
export const RUN_OUTCOMES = [
  "done",
  "partial",
  "pending",
  "limited",
  "skipped",
  "waiting",
  "failed",
  "changed",
  "looped",
] as const;
export type RunOutcome = (typeof RUN_OUTCOMES)[number];

export const ActionResult = z.object({
  type: z.string().describe("The action's type."),
  outcome: z
    .enum(ACTION_OUTCOMES)
    .describe("done, pending (waits for a retry), skipped or failed."),
  note: z.string().describe("What happened, or why not."),
  sessionId: z
    .string()
    .optional()
    .describe("The session it acted on, or for startSession the one it started."),
  sessionIds: z
    .array(z.string())
    .optional()
    .describe("For stopSessions and archiveSessions: the sessions it stopped or archived."),
  heldUntil: z
    .string()
    .optional()
    .describe(
      "For a pending action that is held (Claude's usage limit, or a full set of jobs): when it " +
        "looks again (ISO 8601). Holding uses up no tries.",
    ),
});
export type ActionResult = z.infer<typeof ActionResult>;

export const Run = z.object({
  id: z.string().describe("The run's id."),
  triggerId: z.string().describe("The trigger that ran."),
  projectId: z.string().describe("The project the item is in."),
  at: z.string().describe("When it ran (ISO 8601)."),
  itemKind: z.string().describe("The item's kind."),
  itemId: z.string().describe("The item's id."),
  itemLabel: z.string().describe("What people call the item (a ticket's key and title)."),
  depth: z.number().int().describe("How many triggers' actions led to it; 3 loops."),
  outcome: z
    .enum(RUN_OUTCOMES)
    .describe(
      "done, partial (some actions did not run), pending (an action waits for a retry), " +
        "limited (over a pacing limit, runs in the next window), skipped (the item no longer " +
        "matched), waiting, failed, changed (the approval no longer matched) or looped.",
    ),
  actions: z.array(ActionResult).describe("Each action's result, in order."),
  note: z.string().describe("Why, for an outcome that needs it."),
});
export type Run = z.infer<typeof Run>;

export const Trigger = z.object({
  id: z.string().describe("The trigger's id."),
  projectId: z.string().nullable().describe("Its project, or null for all projects."),
  name: z.string().describe("What the person calls it; comments carry it."),
  kind: z.enum(KINDS).describe("The item kind it watches."),
  conditions: ConditionsSchema,
  heldForMin: z
    .number()
    .int()
    .describe("Minutes the conditions must keep holding before it acts; 0 acts at once."),
  actions: z.array(ActionSchema).describe("What it does, in order."),
  state: z.enum(STATES).describe("off, on, or paused (on but not running: see pausedReason)."),
  pausedReason: z.string().nullable().describe("Why it is paused, when it is."),
  definitionHash: z
    .string()
    .describe("What it is now: pass it to triggers.setOn to approve exactly this."),
  approved: z.boolean().describe("Whether the person approved this very definition."),
  approvedAt: z.string().nullable().describe("When the person last approved it (ISO 8601)."),
  maxPerHour: z.number().int().describe("Its runs per rolling hour, at most 20."),
  allowYoursAll: z
    .boolean()
    .describe("The person's opt-in to run the person's own actions in every project."),
  updatedBy: z.enum(["person", "agent"]).describe("Who changed it last."),
  createdAt: z.string().describe("ISO 8601."),
  updatedAt: z.string().describe("ISO 8601."),
  lastRun: Run.nullable().describe("Its latest run."),
});
export type Trigger = Omit<z.infer<typeof Trigger>, "actions"> & { actions: Action[] };

export const Notice = z.object({
  id: z.string().describe("The notice's id."),
  triggerId: z.string().describe("The trigger that tells."),
  triggerName: z.string().describe("Its name."),
  projectId: z.string().describe("The project the item is in."),
  runId: z.string().describe("The run it came from."),
  text: z.string().describe("What the person is told."),
  at: z.string().describe("ISO 8601."),
  dismissed: z.boolean().describe("Whether the person dismissed it."),
});
export type Notice = z.infer<typeof Notice>;

export type TriggersEvent =
  | { type: "triggers.upserted"; trigger: Trigger }
  | { type: "triggers.removed"; id: string; projectId: string | null }
  | { type: "triggers.notice"; notice: Notice };
