// What a trigger can be made of (spec 2, 6, 7, 15), for the editor and for the
// lead: item kinds with their subjects, actions with their class, placeholders
// and presets.

import {
  ACTION_CLASS,
  ACTIONS_PER_HOUR,
  HELD_FOR_MAX,
  RUNS_PER_HOUR,
  type ActionClass,
  type ActionInput,
  type ActionType,
  type Kind,
} from "./contract.ts";
import { PLACEHOLDERS } from "./placeholders.ts";

export const ACTION_INFO: Record<
  ActionType,
  { label: string; description: string; options: string }
> = {
  notify: {
    label: "Tell me",
    description:
      "A card in Needs you with the trigger, the item and a Dismiss; notices from one trigger fold into one card.",
    options: "text: what the person is told (placeholders are filled in).",
  },
  reportToLead: {
    label: "Tell the lead",
    description:
      "A report in the lead's next wake, when the lead sees the project; wakes batch over 5 seconds and count toward the lead's 20 in a row.",
    options: "text: what the lead is told (placeholders are filled in).",
  },
  comment: {
    label: "Comment on the ticket",
    description:
      "A comment signed 'Trigger: <name>' in the ticket's thread, where its project has one.",
    options: "text: the comment, up to 1,500 characters (placeholders are filled in).",
  },
  stopSessions: {
    label: "Stop the sessions",
    description:
      "Stops the ticket's sessions, or the session itself (they resume later). A session mid-turn is tried again every 5 minutes, up to 12 times, so a turn is never cut off. The lead's and rooms' sessions are never stopped.",
    options:
      "includeWaiting: also stop sessions waiting for the person (default false: they are left alone).",
  },
  archiveSessions: {
    label: "Archive the sessions",
    description:
      "Archives the ticket's sessions, or the session itself, stopping a live one first (same rules as stopping). Never deleted; a new message brings one back.",
    options: "includeWaiting: also archive sessions waiting for the person (default false).",
  },
  startSession: {
    label: "Start a session",
    description:
      "Starts a session with the prompt in the item's project, in default mode unless the action names another (the user's start mode never loosens it). A looser mode is the user's alone to choose: that makes the action 'yours', and the session starts without the trigger's maker so no agent can steer it. As work on the item's ticket it may start a room instead, whose members start in the user's start mode: also 'yours', and at work while any member is. One live job per trigger and item, three per trigger; Claude's usage limit holds a run until the reset.",
    options:
      "prompt: the first message (placeholders are filled in; in a looser mode, those marked agentWritable in the catalogue let whoever writes that text steer the job, and the editor warns). permissionMode: default (default), plan, or a looser mode (the user's alone). model: optional. bindTicket: start it as work on the item's ticket; as: session or room, with bindTicket (left out: as the project's tickets start when the trigger is created).",
  },
  moveTicket: {
    label: "Move the ticket",
    description:
      "Moves the item's ticket to a state of the project, through tickets.update: a ticket kept in step with a live source such as Linear pushes the move there. Not for all-projects triggers.",
    options:
      "state: a state's name from the project's states. A move can start a loop when another trigger watches that state: runs that trigger each other stop at 3 steps deep and pause.",
  },
  removeWorkspace: {
    label: "Remove the workspace",
    description:
      "Removes the workspace's worktree through workspaces.remove, as the user (its folder is work; only the user switches on a trigger that does this, and in all projects only with the opt-in). The branch stays, but git deletes the folder's ignored files (.env, local config) with it. A running session, a detached HEAD with commits no branch has and a rebase or merge in progress always refuse. Uncommitted changes are never removed by the trigger: it asks the user in Needs you (Remove anyway or Keep) and skips, and what follows it is skipped. A refusal that can be told beforehand is a skip, one inside the lock a failure; the workspace stays either way.",
    options:
      "requireMerged (default true): only when its branch is merged into its base or has no commits of its own, or its ticket's pull request on that branch is merged (a squash merge counts then), checked under the workspaces lock. worktreeOnly (default true): a custom workspace (the user's own command) is left alone. The actions after it can use {workspace.report}.",
  },
  script: {
    label: "Run my script",
    description:
      "Runs your own command with the item as JSON on its standard input, in the project folder, with no shell. Only you set the command: it and its script files stay outside every project and are pinned, and a file that differs pauses the trigger until you confirm it. Imports aren't pinned. Exit 0 is done; anything else, a timeout or over 8 MB of output is a failure.",
    options:
      "timeoutSec: default 60, at most 600. The command is set with triggers.setCommand, by the user only. A script's own changes leave no cause rows, so the pacing limits bound a loop. Stdin is {protocol: 1, trigger, item: {kind, id, facts}, previous, project}; the environment is cut, plus DEV_HUB_TRIGGER.",
  },
};

export const KIND_INFO: Record<Kind, { label: string; description: string }> = {
  ticket: {
    label: "Ticket",
    description:
      "A ticket. Re-evaluated when it changes, when one of its sessions (or its rooms' members) changes, and when its project's ticket customisations change.",
  },
  session: {
    label: "Session",
    description:
      "A top-level session, never a subagent; re-evaluated when it or its ticket changes.",
  },
  pull: {
    label: "Pull request",
    description:
      "A pull request of the project as the pulls feature shows it (its newest 50 and those a ticket shows). Re-evaluated when pulls reports a change. Its ticket is the one ticket that shows it; with none or several, ticket.* conditions fail and ticket actions are skipped.",
  },
  workspace: {
    label: "Workspace",
    description:
      "A ticket's workspace with its checks (status, changes, merged, its ticket's pull request, ready). Re-evaluated when workspaces or its ticket change, and every 10 minutes while a trigger watches workspaces (no event says a branch or its PR got merged).",
  },
};

export type Preset = {
  id: string;
  name: string;
  description: string;
  kind: Kind;
  conditions: { on: string; is: string }[];
  heldForMin: number;
  actions: ActionInput[];
};

/** Presets fill in the form and leave the trigger off (spec 15). */
export const PRESETS: Preset[] = [
  {
    id: "done-stop-sessions",
    name: "When a ticket is done, stop its sessions",
    description:
      "A ticket in a done state for 30 minutes: stop its sessions (leaving those waiting for the person) and tell me once.",
    kind: "ticket",
    conditions: [{ on: "category", is: "done" }],
    heldForMin: 30,
    actions: [
      { type: "stopSessions", includeWaiting: false },
      { type: "notify", text: "{ticket.key} {ticket.title} is done: its sessions were stopped." },
    ],
  },
  {
    id: "idle-stop-sessions",
    name: "Stop sessions that sit idle",
    description: "A project session idle for 4 hours: stop it (it resumes when you write to it).",
    kind: "session",
    conditions: [
      { on: "status", is: "idle" },
      { on: "who", is: "project session" },
    ],
    heldForMin: 240,
    actions: [{ type: "stopSessions", includeWaiting: false }],
  },
  {
    id: "done-archive-sessions",
    name: "Archive the sessions of done tickets",
    description: "A ticket in a done state for 7 days: archive its sessions (stopping them first).",
    kind: "ticket",
    conditions: [{ on: "category", is: "done" }],
    heldForMin: 7 * 24 * 60,
    actions: [{ type: "archiveSessions", includeWaiting: false }],
  },
  {
    id: "merged-remove-workspace",
    name: "Remove a ticket's workspace once it's merged",
    description:
      "A workspace that is ready to remove (ticket done, nothing uncommitted, branch merged) with no session in it, for 10 minutes: remove its worktree, never an unmerged one, and comment what was removed.",
    kind: "workspace",
    conditions: [
      { on: "ready", is: "yes" },
      { on: "session", is: "none" },
    ],
    heldForMin: 10,
    actions: [
      { type: "removeWorkspace", requireMerged: true, worktreeOnly: true },
      { type: "comment", text: "Workspace removed: {workspace.report}" },
    ],
  },
  {
    id: "pr-merged-remove-workspace",
    name: "Remove a ticket's workspace once its PR is merged",
    description:
      "A workspace whose ticket is done and whose pull request is merged, with no session in it, for 10 minutes: remove it (a worktree or a custom workspace; uncommitted changes still refuse) and comment what was removed.",
    kind: "workspace",
    conditions: [
      { on: "pull", is: "merged" },
      { on: "ticket.category", is: "done" },
      { on: "session", is: "none" },
    ],
    heldForMin: 10,
    actions: [
      { type: "removeWorkspace", requireMerged: true, worktreeOnly: false },
      { type: "comment", text: "Workspace removed: {workspace.report}" },
    ],
  },
];

export const LIMITS = {
  maxHeldForMin: HELD_FOR_MAX,
  runsPerHour: RUNS_PER_HOUR,
  actionsPerHour: ACTIONS_PER_HOUR,
};

export const classOf = (type: ActionType): ActionClass => ACTION_CLASS[type];
export { PLACEHOLDERS };
