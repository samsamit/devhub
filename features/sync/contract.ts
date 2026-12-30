// What sync says about itself (docs/specs/branch-sync.md): a project's setting, how its last
// sync went, and its events. Read by its verbs and its UI.

import { z } from "zod";

export const EVERY_DEFAULT = 30;
export const EVERY_MIN = 5;
export const EVERY_MAX = 1440;

export const ON_PROBLEM = ["ask", "agent"] as const;
export const OnProblem = z.enum(ON_PROBLEM);

/** One value of the repo's own git config that sync's setting pins (spec 3). */
export const ConnectionLine = z.object({
  key: z.string().describe("The git config key, e.g. remote.origin.url."),
  value: z.string().describe("Its value as shown: a URL without its user and password."),
  hidden: z.boolean().describe("Whether a part of it is left out: a sign-in, a header, its end."),
});
export type ConnectionLine = z.infer<typeof ConnectionLine>;

export const Setting = z.object({
  on: z.boolean().describe("Whether dev-hub syncs the branch by itself."),
  remote: z.string().nullable().describe("The remote it follows; null until it was first set."),
  branch: z.string().nullable().describe("The branch it keeps; null until it was first set."),
  everyMinutes: z.number().int().describe("Minutes between syncs."),
  rebase: z
    .boolean()
    .describe(
      "With new commits on both sides: replay the local ones on the remote's when that is " +
        "clean (true), or leave it to the person (false).",
    ),
  onProblem: OnProblem.describe(
    "What happens when it can't sync: ask (the person, in Needs you) or agent (a session " +
      "looks into it first).",
  ),
  connection: z
    .array(ConnectionLine)
    .describe(
      "The repo's own git config that says where git connects and what it runs, as pinned.",
    ),
});
export type Setting = z.infer<typeof Setting>;

export const DEFAULT_SETTING: Setting = {
  on: false,
  remote: null,
  branch: null,
  everyMinutes: EVERY_DEFAULT,
  rebase: true,
  onProblem: "ask",
  connection: [],
};

export const BLOCKERS = [
  "dirty",
  "inProgress",
  "inTheWay",
  "elsewhere",
  "conflict",
  "diverged",
  "rewritten",
  "missing",
  "connection",
  "signIn",
  "unreachable",
  "failed",
] as const;

/** What keeps a needed update from happening (spec 4.2). */
export const Blocker = z.object({
  kind: z
    .enum(BLOCKERS)
    .describe(
      "dirty: uncommitted changes; inProgress: a merge, rebase or the like under way; inTheWay: " +
        "files the update would overwrite; elsewhere: another work tree has the branch; conflict: " +
        "the local commits don't apply; diverged: both sides have commits and dev-hub may not " +
        "replay them; rewritten: the remote dropped commits; missing: no such repo, remote or " +
        "branch; connection: the repo's connection settings changed; signIn: git can't sign in; " +
        "unreachable: for a day; failed: another git error.",
    ),
  message: z.string().describe("What is wrong, in a sentence."),
  files: z.array(z.string()).describe("The files it is about, at most 50."),
  count: z.number().describe("How many files in all."),
  reason: z
    .string()
    .nullable()
    .describe("For diverged, why the local commits weren't replayed, in a word; else null."),
  since: z.string().describe("When a sync first found this kind of blocker (ISO 8601)."),
});
export type Blocker = z.infer<typeof Blocker>;

export const Problem = z.object({
  projectId: z.string().describe("Its project; one problem each at most."),
  key: z.string().describe("What blocks it; sync.skip and sync.investigate name it."),
  kind: Blocker.shape.kind,
  message: z.string().describe("What is wrong, in a sentence."),
  files: z.array(z.string()).describe("The files it is about, at most 50."),
  count: z.number().describe("How many files in all."),
  since: z.string().describe("When it was opened (ISO 8601)."),
  state: z
    .enum(["asking", "looking", "skipped"])
    .describe(
      "asking: it waits for the person, in Needs you; looking: a session looks into it; " +
        "skipped: the person skipped it, until something else blocks the sync.",
    ),
  session: z.string().nullable().describe("The session that looks, or looked, into it."),
  skipped: z
    .array(z.string())
    .describe("The keys the person skipped since a sync last went through: none asks again."),
  note: z.string().nullable().describe("Why no session looks into it although one should."),
});
export type Problem = z.infer<typeof Problem>;

export const Move = z.object({
  at: z.string().describe("When (ISO 8601)."),
  how: z.enum(["fastForward", "rebase"]).describe("How the branch moved."),
  commits: z.number().describe("How many of the remote's commits it took in."),
  from: z.string().describe("The commit the branch was at."),
  to: z.string().describe("The commit it moved to."),
});
export type Move = z.infer<typeof Move>;

export const Status = z.object({
  state: z
    .enum(["never", "ok", "waiting", "busy", "unreachable", "blocked"])
    .describe(
      "never: no sync yet; ok: nothing to take in; waiting: a session is at work in the folder; " +
        "busy: another git had a lock, tried again in a minute; unreachable: the remote didn't " +
        "answer; blocked: see blocker.",
    ),
  note: z.string().describe("The result in a sentence, for people."),
  ahead: z.number().nullable().describe("Local commits the remote doesn't have; null: not known."),
  behind: z
    .number()
    .nullable()
    .describe("The remote's commits local doesn't have; null: not known."),
  checkedAt: z.string().nullable().describe("When the last sync ended (ISO 8601)."),
  nextAt: z.string().nullable().describe("When the next one is due (ISO 8601); null when off."),
  running: z.boolean().describe("Whether one runs now."),
  lastMove: Move.nullable().describe("The last time it moved the branch."),
  blocker: Blocker.nullable().describe("What blocks it, when state is blocked."),
  unreachableSince: z
    .string()
    .nullable()
    .describe("Since when the remote hasn't answered (ISO 8601)."),
});
export type Status = z.infer<typeof Status>;

export const NEVER: Status = {
  state: "never",
  note: "Not synced yet",
  ahead: null,
  behind: null,
  checkedAt: null,
  nextAt: null,
  running: false,
  lastMove: null,
  blocker: null,
  unreachableSince: null,
};

/** A project as sync.status lists it and `sync.status` events carry it. */
export const SyncProject = z.object({
  id: z.string().describe("The project's id."),
  name: z.string().describe("The project's name."),
  setting: Setting.describe("Its sync setting."),
  status: Status.describe("How the last sync went."),
  problem: Problem.nullable().describe("Its open or skipped problem."),
});
export type SyncProject = z.infer<typeof SyncProject>;

export type SyncEvent =
  | { type: "sync.status"; project: SyncProject }
  | ({ type: "sync.moved"; projectId: string; remote: string; branch: string } & Move);
