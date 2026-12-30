// How sync runs git (docs/specs/branch-sync.md 4): the flags and environment every call has, what
// a project's folder is, and why a sync stops. Nothing here changes a branch or a file.

import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { CommandError, runPersonCommand } from "@dev-hub/core";
import type { Blocker, Status } from "./contract.ts";

const MINUTE = 60_000;
/** Timeouts a test may shorten. */
export const limits = { git: MINUTE, fetch: 5 * MINUTE, move: 15 * MINUTE, grace: 10_000 };
const BYTES = 64 * 1024 * 1024;
/** Files a blocker names; its count says how many there are. */
const FILES = 50;

/** No hook, fsmonitor or other program of the repo's, no housekeeping, submodules left alone. */
export const SAFE = [
  "core.fsmonitor=false",
  "core.hooksPath=/dev/null",
  "core.alternateRefsCommand=true",
  "submodule.recurse=false",
  "maintenance.auto=false",
  "gc.auto=0",
].flatMap((setting) => ["-c", setting]);

/** What reaching the person's remote needs besides core's cut environment. */
const REACH = [
  "SSH_AUTH_SOCK",
  "GIT_SSH",
  "GIT_SSH_COMMAND",
  "XDG_CONFIG_HOME",
  "GIT_CONFIG_GLOBAL",
  "USER",
  "LOGNAME",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GH_CONFIG_DIR",
  "HTTPS_PROXY",
  "https_proxy",
  "HTTP_PROXY",
  "http_proxy",
  "ALL_PROXY",
  "all_proxy",
  "NO_PROXY",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "DBUS_SESSION_BUS_ADDRESS",
] as const;

export const gitEnv = (): Record<string, string> => ({
  ...Object.fromEntries(
    REACH.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])),
  ),
  LC_ALL: "C",
  // Nobody is there to answer.
  GIT_TERMINAL_PROMPT: "0",
  GIT_ASKPASS: "",
  SSH_ASKPASS: "",
  SSH_ASKPASS_REQUIRE: "never",
  GCM_INTERACTIVE: "never",
  GIT_ALLOW_PROTOCOL: "file:git:http:https:ssh",
  // A refs/replace of the repo's would answer for a commit with another.
  GIT_NO_REPLACE_OBJECTS: "1",
});

/** Why a sync ends without having updated: thrown, and caught once where the result is kept. */
export class Stop extends Error {
  readonly state: Exclude<Status["state"], "never" | "ok">;
  readonly blocker: Omit<Blocker, "since"> | null;
  /** For `waiting`: the session at work. */
  readonly session: string | null;
  constructor(
    state: Stop["state"],
    message: string,
    more: { blocker?: Stop["blocker"]; session?: string } = {},
  ) {
    super(message);
    this.state = state;
    this.blocker = more.blocker ?? null;
    this.session = more.session ?? null;
  }
}

/** Text of git's or a path, for a person or a prompt: no control or format characters, not endless. */
export const plain = (text: string, max = 300): string => {
  const shown = text.replace(
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`,
  );
  return shown.length > max ? `${shown.slice(0, max - 1)}…` : shown;
};

/**
 * A URL in a text without the user and password in it. An `@` after the host has ended (`?`, `#`)
 * is no sign-in, and what stands before it is where git connects: that stays.
 */
export const withoutSignIn = (text: string): string =>
  text.replace(
    /([a-z][a-z0-9+.-]*:\/\/)([^/?#\\\s]*@)?(?:([^/?#\\\s]*[?#\\])[^/\s]*@)?/gi,
    (_all, scheme: string, _user, host?: string) => scheme + (host ? `${host}…@` : ""),
  );

export const blocked = (
  kind: Blocker["kind"],
  message: string,
  files: readonly string[] = [],
  reason: string | null = null,
): Stop =>
  new Stop("blocked", message, {
    blocker: {
      kind,
      message,
      files: files.slice(0, FILES).map((f) => plain(f)),
      count: files.length,
      reason,
    },
  });

export const busy = (why: string) => new Stop("busy", why);

const LOCKED = /\.lock'|cannot lock ref|unable to lock|index file open failed/i;

/** What a failed git call means when nothing more is known of it. */
export function failure(what: string, stderr: string): Stop {
  if (LOCKED.test(stderr)) return busy("Another git is at work in the repo; trying again soon");
  const line = /^(?:fatal|error): (.*)$/m.exec(stderr)?.[1] ?? stderr.trim().split("\n")[0] ?? "";
  return blocked(
    "failed",
    `git ${what} failed: ${plain(withoutSignIn(line)) || "no reason given"}`,
  );
}

export type GitResult = { ok: boolean; out: string; err: string };
export type GitOptions = { timeoutMs?: number; stdin?: string; env?: Record<string, string> };

/** Runs git with arguments (never a shell) in `cwd`; its answer as it came. */
export async function git(
  cwd: string,
  args: string[],
  options: GitOptions = {},
): Promise<GitResult> {
  try {
    const r = await runPersonCommand({
      command: "git",
      args: [...SAFE, ...args],
      cwd,
      env: { ...gitEnv(), ...options.env },
      ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
      timeoutMs: options.timeoutMs ?? limits.git,
      maxBytes: BYTES,
      // Killed outright, git leaves its lock files in the person's repo.
      graceMs: limits.grace,
      // No program of the project's own stands in for git.
      notUnder: [cwd],
    });
    return { ok: r.code === 0, out: r.stdout, err: r.stderr };
  } catch (error) {
    if (error instanceof CommandError)
      return { ok: false, out: "", err: `fatal: ${error.message}` };
    throw error;
  }
}

/** Like `git`, its answer trimmed; a Stop when it fails. */
export async function mustGit(cwd: string, args: string[], options?: GitOptions): Promise<string> {
  const r = await git(cwd, args, options);
  if (!r.ok) throw failure(args[0]!, r.err);
  return r.out.trim();
}

export const real = (path: string): string => {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
};

export type Repo = {
  /** The work tree's top folder, as it really is. */
  top: string;
  /** This work tree's git folder. */
  dir: string;
  /** The git folder its work trees share. */
  common: string;
};

/** The repo a folder is in, or null when it is in no work tree. */
export async function repoOf(folder: string): Promise<Repo | null> {
  if (!existsSync(folder)) return null;
  const r = await git(folder, [
    "rev-parse",
    "--path-format=absolute",
    "--show-toplevel",
    "--absolute-git-dir",
    "--git-common-dir",
  ]);
  const [top, dir, common] = r.out.split("\n");
  return r.ok && top && dir && common
    ? { top: real(top), dir: real(dir), common: real(common) }
    : null;
}

/** The commit a full ref name points at, or null. */
export async function commitOf(cwd: string, ref: string): Promise<string | null> {
  const r = await git(cwd, [
    "rev-parse",
    "--verify",
    "--quiet",
    "--end-of-options",
    `${ref}^{commit}`,
  ]);
  return r.ok ? r.out.trim() : null;
}

/** The branch a work tree is on (`refs/heads/…`), or null when its HEAD is detached. */
export async function headOf(cwd: string): Promise<string | null> {
  const r = await git(cwd, ["symbolic-ref", "--quiet", "HEAD"]);
  return r.ok ? r.out.trim() : null;
}

/** Whether git is at least this version; unknown reads as no. */
export async function gitAtLeast(cwd: string, major: number, minor: number): Promise<boolean> {
  const m = /(\d+)\.(\d+)/.exec((await git(cwd, ["version"])).out);
  return !!m && (Number(m[1]) > major || (Number(m[1]) === major && Number(m[2]) >= minor));
}

/** The other work trees that have the branch checked out, by their folder; gone ones don't count. */
export async function othersOn(repo: Repo, ref: string): Promise<string[]> {
  const list = ["worktree", "list", "--porcelain"];
  const r = await git(repo.top, [...list, "-z"]);
  // Before git 2.36 there is no -z.
  const [listed, end] = r.ok ? [r.out, "\0"] : [await mustGit(repo.top, list), "\n"];
  // The main work tree of a repo whose git folder is elsewhere is listed by that folder.
  const self = repo.dir === repo.common ? [repo.top, repo.common] : [repo.top];
  return listed
    .split(end + end)
    .map((entry) => entry.split(end))
    .filter((lines) => lines.includes(`branch ${ref}`))
    .map((lines) => lines.find((l) => l.startsWith("worktree "))!.slice("worktree ".length))
    .filter((path) => existsSync(path) && !self.includes(real(path)));
}

const read = (path: string) => {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return null;
  }
};

/** Whether some work tree rebases or bisects this branch: its HEAD is detached meanwhile. */
export function underWay(repo: Repo, ref: string): boolean {
  const linked = join(repo.common, "worktrees");
  const dirs = [
    repo.common,
    ...(existsSync(linked) ? readdirSync(linked) : []).map((d) => join(linked, d)),
  ];
  return dirs.some(
    (dir) =>
      read(join(dir, "rebase-merge", "head-name")) === ref ||
      read(join(dir, "rebase-apply", "head-name")) === ref ||
      `refs/heads/${read(join(dir, "BISECT_START"))}` === ref,
  );
}

const GOING = [
  ["rebase-merge", "rebase"],
  ["rebase-apply", "rebase"],
  ["MERGE_HEAD", "merge"],
  ["CHERRY_PICK_HEAD", "cherry-pick"],
  ["REVERT_HEAD", "revert"],
  ["sequencer", "cherry-pick or revert"],
  ["BISECT_LOG", "bisect"],
] as const;

/** What is in progress in the repo's work tree, in a word, or null. */
export const inProgress = (repo: Repo): string | null =>
  GOING.find(([name]) => existsSync(join(repo.dir, name)))?.[1] ?? null;
