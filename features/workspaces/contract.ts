// What workspaces says about itself (docs/specs/workspaces.md): the setting,
// a workspace, and its events. Read by its verbs and its UI.

import { z } from "zod";

/** The ticket fields workspaces provides (fields.ts): a ticket's workspace folder and branch. */
export const PATH_FIELD = "workspaces.path";
export const BRANCH_FIELD = "workspaces.branch";

export const KINDS = ["none", "worktree", "custom"] as const;
export const Kind = z.enum(KINDS);
export type Kind = z.infer<typeof Kind>;

/** A command the person set: an absolute executable file and its arguments. */
export const Command = z.object({
  command: z.string().describe("The executable file, an absolute path."),
  args: z.array(z.string()).describe("Its fixed arguments, each passed as one argument."),
});
export type Command = z.infer<typeof Command>;

export const DEFAULT_WHERE = ".claude/worktrees/{key}";
export const DEFAULT_BRANCH = "{key}-{slug}";

export const Worktree = z.object({
  where: z
    .string()
    .describe("Where it goes, relative to the project folder; {key} and {slug} are filled in."),
  branch: z.string().describe("Its branch name, lowercased; {key} and {slug} are filled in."),
  base: z
    .string()
    .nullable()
    .describe("The branch a new one starts from; null for the repo's main branch."),
  setup: Command.nullable().describe("A command run once inside a new one; null for none."),
});
export type Worktree = z.infer<typeof Worktree>;

export const DEFAULT_WORKTREE: Worktree = {
  where: DEFAULT_WHERE,
  branch: DEFAULT_BRANCH,
  base: null,
  setup: null,
};

export const Setting = z.object({
  kind: Kind.describe(
    "none: sessions run in the project folder; worktree: a git worktree per ticket; " +
      "custom: the person's own command makes, checks and removes one.",
  ),
  worktree: Worktree.describe("The git worktree values (kept while another kind is chosen)."),
  custom: Command.nullable().describe("The custom command, run as `<command> <args…> <verb>`."),
  stopped: z
    .string()
    .nullable()
    .describe("Why the chosen kind can't run now (a pinned command changed), or null."),
});
export type Setting = z.infer<typeof Setting>;

export const Status = z.enum(["ok", "missing", "broken"]);
export type Status = z.infer<typeof Status>;

/** A workspace as stored: one ticket's folder and branch. */
export const Workspace = z.object({
  id: z.string().describe("The workspace's id."),
  projectId: z.string().describe("Its project."),
  ticketId: z.string().describe("The ticket it belongs to."),
  ticketKey: z.string().describe("That ticket's key when the workspace was made (T-12)."),
  kind: Kind.exclude(["none"]).describe("How it was made: worktree or custom."),
  path: z.string().describe("Its folder, absolute, inside the project folder."),
  branch: z.string().nullable().describe("Its branch, when known."),
  base: z.string().nullable().describe("The branch it started from (worktree)."),
  createdAt: z.string().describe("When it was made (ISO 8601)."),
});
export type Workspace = z.infer<typeof Workspace>;

/** A workspace with what its checks found, as workspaces.list gives it. */
export const CheckedWorkspace = Workspace.extend({
  status: Status.describe("ok, missing (the folder is gone) or broken (not a usable checkout)."),
  message: z.string().nullable().describe("What the check said, when it said something."),
  changes: z
    .number()
    .nullable()
    .describe("Files with uncommitted changes (untracked included); null when unknown."),
  commits: z
    .number()
    .nullable()
    .describe("Commits on its branch since the workspace was made; null when unknown (custom)."),
  merged: z
    .boolean()
    .nullable()
    .describe(
      "Whether its branch's commits are in the base; null when unknown (custom) or when it " +
        "has no commits of its own yet.",
    ),
  pull: z
    .enum(["merged", "closed", "open", "draft", "none"])
    .nullable()
    .describe(
      "The state of its ticket's pull request: the best of those whose head branch is the " +
        "workspace's branch (open, draft, merged, closed), none when no PR counts (a workspace " +
        "with no branch has none); null when the pulls feature is off or can't be read.",
    ),
  mergeOk: z
    .boolean()
    .describe(
      "What requireMerged accepts: no commits of its own, its branch merged into the base (by its " +
        "commits, or by the same changes under other hashes after a rebase), or its pull request " +
        "merged (a squash of several commits leaves them out of the base).",
    ),
  ticket: z
    .object({
      key: z.string(),
      title: z.string(),
      state: z.string(),
      category: z.enum(["open", "done"]),
    })
    .nullable()
    .describe("Its ticket as it reads now; null when the ticket is gone."),
  session: z
    .object({ id: z.string(), title: z.string() })
    .nullable()
    .describe("A live session running in its folder (or inside it), which stops its removal."),
  ready: z
    .boolean()
    .describe(
      "Ready to remove: the ticket is done (or gone), nothing uncommitted, and its branch " +
        "not known to be unmerged (merged, without commits of its own, not known for custom) or its pull request merged. dev-hub offers it; removing is the person's call.",
    ),
});
export type CheckedWorkspace = z.infer<typeof CheckedWorkspace>;

export const APP_STATES = ["stopped", "starting", "running", "failed"] as const;

/** What a workspace serves for the person to open (workspace-app.md 2): its state and URLs. */
export const WorkspaceApp = z.object({
  state: z.enum(APP_STATES).describe("stopped, starting, running or failed."),
  detail: z.string().nullable().describe("One line the command said about it, or null."),
  urls: z
    .array(z.object({ url: z.string(), label: z.string().nullable() }))
    .describe("Its http(s) URLs, at most 5; the first is the one a click opens."),
});
export type WorkspaceApp = z.infer<typeof WorkspaceApp>;

/** A workspace's app as workspaces.app and its event give it. */
export const AppReading = z.object({
  projectId: z.string().describe("The project."),
  workspaceId: z.string().describe("The workspace."),
  ticketId: z.string().describe("Its ticket."),
  app: WorkspaceApp.nullable().describe("Its app; null when the command reports none (yet)."),
  checkedAt: z.string().nullable().describe("When the command was last asked (ISO 8601)."),
  current: z
    .boolean()
    .describe("False when the last ask failed: app is the last state known, error says why."),
  error: z.string().nullable().describe("Why the last answer gave no current app, or null."),
});
export type AppReading = z.infer<typeof AppReading>;

/** A commit's files in a folder of their own, on no branch, for reading (pr-session.md 2). */
export const Checkout = z.object({
  id: z.string().describe("The checkout's id."),
  projectId: z.string().describe("Its project."),
  label: z.string().describe("What it is, as its maker called it (#12 Fix the total)."),
  path: z.string().describe("Its folder, absolute, inside the project folder."),
  commit: z.string().describe("The commit checked out (40 hex)."),
  createdAt: z.string().describe("When it was made (ISO 8601)."),
});
export type Checkout = z.infer<typeof Checkout>;

export const CheckedCheckout = Checkout.extend({
  status: Status.describe("ok, missing (the folder is gone) or broken (not a usable checkout)."),
  changes: z
    .number()
    .nullable()
    .describe("Files with uncommitted changes (untracked included); null when unknown."),
  session: z
    .object({ id: z.string(), title: z.string() })
    .nullable()
    .describe("A live session that reads it, which stops its removal."),
});
export type CheckedCheckout = z.infer<typeof CheckedCheckout>;

/** A removal waiting for the person: uncommitted changes are the only thing in its way. */
export const Ask = z.object({
  workspaceId: z.string().describe("The workspace."),
  projectId: z.string().describe("Its project."),
  ticketId: z.string().describe("Its ticket."),
  ticketKey: z.string().describe("Its ticket's key (T-12)."),
  path: z.string().describe("Its folder."),
  branch: z.string().nullable().describe("Its branch, when known."),
  kind: Kind.exclude(["none"]).describe("worktree or custom."),
  files: z
    .array(
      z.object({
        path: z.string().describe("Relative to the workspace."),
        status: z.string().describe("git status's two letters (` M`, `??`, `A `, `R `…)."),
      }),
    )
    .describe("The changed files, at most 50."),
  count: z.number().describe("How many files have uncommitted changes (files may hold fewer)."),
  fingerprint: z
    .string()
    .describe("Pins the changes as they were; the person's Remove anyway passes it back."),
  askedBy: z.string().describe("Who asked: the trigger's name."),
  requireMerged: z.boolean().describe("The removal's requireMerged, re-checked on an answer."),
  forceSupported: z
    .boolean()
    .describe("Whether the workspace can be removed with its changes (custom: removeForce)."),
  askedAt: z.string().describe("When it was asked or last refreshed (ISO 8601)."),
});
export type Ask = z.infer<typeof Ask>;

export type WorkspacesEvent =
  | { type: "workspaces.ask"; ask: Ask }
  | {
      type: "workspaces.askGone";
      projectId: string;
      workspaceId: string;
      how: "answered" | "withdrawn";
      answer?: "removed" | "kept";
    }
  | { type: "workspaces.upserted"; workspace: Workspace }
  | { type: "workspaces.removed"; projectId: string; workspaceId: string; ticketId: string }
  | { type: "workspaces.checkoutUpserted"; checkout: Checkout }
  | { type: "workspaces.checkoutRemoved"; projectId: string; checkoutId: string }
  | { type: "workspaces.setting"; projectId: string; setting: Setting }
  | ({ type: "workspaces.app" } & AppReading);
