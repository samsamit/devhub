// How a ticket gets its own place (docs/specs/workspaces.md): making, reusing,
// checking and removing a ticket's workspace, by the project's setting. Git
// runs as `git` with arguments; the person's commands run through core's
// runner (pinned, a cut environment, time limits, no shell). Every path is
// kept inside the project folder.

import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  readlinkSync,
  realpathSync,
  statSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import {
  CommandError,
  fingerprintCommand,
  firstLine,
  runPersonCommand,
  VerbFailure,
  type VerbContext,
  takenCommits,
} from "@dev-hub/core";
import type { Ask, CheckedWorkspace, Command, Setting, Status, Workspace } from "./contract.ts";
import { appEra, dropApp, recordApp, recordAppFailure } from "./app.ts";
import {
  createWorkspacesStore,
  type StoredSetting,
  type StoredWorkspace,
  type WorkspacesStore,
} from "./store.ts";

export const GIT_TIMEOUT_MS = 60_000;
export const SETUP_TIMEOUT_MS = 10 * 60_000;
export const CREATE_TIMEOUT_MS = 10 * 60_000;
export const STATUS_TIMEOUT_MS = 30_000;
export const REMOVE_TIMEOUT_MS = 5 * 60_000;

/** Timeouts a test may shorten. */
export const limits = {
  /** The most changed files an ask is made about; more refuses (a test may lower it). */
  changes: 5000,
  git: GIT_TIMEOUT_MS,
  setup: SETUP_TIMEOUT_MS,
  create: CREATE_TIMEOUT_MS,
  status: STATUS_TIMEOUT_MS,
  remove: REMOVE_TIMEOUT_MS,
};

export const storeOf = (ctx: VerbContext): WorkspacesStore => createWorkspacesStore(ctx.db);

export async function call<T>(ctx: VerbContext, name: string, input: unknown): Promise<T> {
  if (!ctx.call) throw new Error("workspaces needs ctx.call");
  return (await ctx.call(name, input)) as T;
}

export const emit = (ctx: VerbContext, event: { type: string; [k: string]: unknown }) =>
  ctx.emit(event);

// ---- Names ------------------------------------------------------------------

/** A title as a branch's slug: lowercased, `-` between words, at most 40 characters. */
export function slugOf(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slug.length <= 40) return slug;
  const cut = slug.slice(0, 41);
  const at = cut.lastIndexOf("-");
  return (at > 10 ? cut.slice(0, at) : cut.slice(0, 40)).replace(/-+$/, "");
}

/** A ticket key as it may go in a path or a branch: letters, digits, `.`, `_` and `-`. */
function keyOf(key: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(key)) {
    throw new VerbFailure(`the ticket key ${key} can't name a folder or a branch`);
  }
  return key;
}

export const fill = (template: string, key: string, slug: string) =>
  template.replaceAll("{key}", keyOf(key)).replaceAll("{slug}", slug);

// ---- Folders ----------------------------------------------------------------

export const real = (path: string) => {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
};

/** Whether `path` is inside `root` (real paths where they exist), never `root` itself. */
export function inside(root: string, path: string): boolean {
  const r = real(root) ?? resolve(root);
  // A folder not made yet: its nearest existing parent's real path, then the rest.
  let probe = resolve(path);
  const rest: string[] = [];
  while (!existsSync(probe)) {
    const up = dirname(probe);
    if (up === probe) break;
    rest.unshift(basename(probe));
    probe = up;
  }
  return join(real(probe) ?? probe, ...rest).startsWith(r + sep);
}

export async function projectRoot(ctx: VerbContext, projectId: string): Promise<string> {
  const { projects } = await call<{ projects: { id: string; path: string }[] }>(
    ctx,
    "projects.list",
    { includeHidden: true },
  );
  const project = projects.find((p) => p.id === projectId);
  if (!project) throw new VerbFailure(`there is no project with id "${projectId}"`);
  return project.path;
}

export type TicketLite = {
  id: string;
  key: string;
  title: string;
  state: string;
  category: "open" | "done";
  roomIds?: string[];
};

export async function ticketOf(
  ctx: VerbContext,
  projectId: string,
  ticketId: string,
): Promise<TicketLite> {
  const { ticket } = await call<{ ticket: TicketLite }>(ctx, "tickets.get", {
    projectId,
    ticketId,
  });
  return ticket;
}

// ---- Git ----------------------------------------------------------------------

/**
 * What every git call starts with: no fsmonitor command and no hooks. A repo's own config (which a
 * session may edit) can still run a program, though: a `filter.<name>.clean` command runs under
 * `git status` and `git diff`. Emptying each filter would stop it, but Git LFS files would then
 * read as changed, so it is left (ADR 0018 lists it).
 * GIT_NO_LAZY_FETCH keeps a partial clone from fetching over the network for a read.
 */
const SAFE_GIT = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];

type GitOptions = {
  env?: Record<string, string>;
  maxBytes?: number;
  timeoutMs?: number;
  stdin?: string;
};
type GitAnswer = { ok: boolean; out: string; err: string; stderr: string; big: boolean };

/** Runs git with arguments (never a shell) in `cwd`; its answer as it came, or a refusal saying why. */
async function gitRaw(cwd: string, args: string[], o: GitOptions = {}): Promise<GitAnswer> {
  try {
    const r = await runPersonCommand({
      command: "git",
      args: [...SAFE_GIT, ...args],
      cwd,
      env: { GIT_NO_LAZY_FETCH: "1", LC_ALL: "C", ...o.env },
      ...(o.maxBytes ? { maxBytes: o.maxBytes } : {}),
      ...(o.stdin === undefined ? {} : { stdin: o.stdin }),
      timeoutMs: o.timeoutMs ?? limits.git,
    });
    // What went wrong, not a warning before it.
    const err = /^(?:fatal|error): .*$/m.exec(r.stderr)?.[0] ?? firstLine(r.stderr);
    return { ok: r.code === 0, out: r.stdout, err, stderr: r.stderr, big: false };
  } catch (error) {
    const message = (error as Error).message;
    if (/larger than/.test(message)) {
      return { ok: false, out: "", err: message, stderr: "", big: true };
    }
    throw new VerbFailure(`git ${args[0]} failed: ${message}`);
  }
}

/** Like gitRaw with its answer trimmed. */
export async function git(
  cwd: string,
  args: string[],
  env?: Record<string, string>,
): Promise<{ ok: boolean; out: string; err: string }> {
  const r = await gitRaw(cwd, args, env ? { env } : {});
  return { ok: r.ok, out: r.out.trim(), err: r.err };
}

export async function mustGit(
  cwd: string,
  args: string[],
  env?: Record<string, string>,
): Promise<string> {
  const r = await git(cwd, args, env);
  if (!r.ok) throw new VerbFailure(`git ${args[0]} failed${r.err ? `: ${r.err}` : ""}`);
  return r.out;
}

/** The repo's main branch: origin/HEAD's, else main, else master, else the current one. */
export async function mainBranch(root: string): Promise<string> {
  const head = await git(root, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  if (head.ok && head.out.startsWith("origin/")) return head.out.slice("origin/".length);
  for (const name of ["main", "master"]) {
    if ((await git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`])).ok) {
      return name;
    }
  }
  return mustGit(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
}

async function checkBranch(root: string, branch: string): Promise<void> {
  if (branch.startsWith("-") || !(await git(root, ["check-ref-format", "--branch", branch])).ok) {
    throw new VerbFailure(`${branch} isn't a valid branch name`);
  }
}

/** Whether `path` is the top of a git work tree (not merely a folder inside the project's). */
export async function isWorkTree(path: string): Promise<boolean> {
  if (!existsSync(path) || !statSync(path).isDirectory()) return false;
  const top = await git(path, ["rev-parse", "--show-toplevel"]).catch(() => null);
  return !!top?.ok && real(top.out) === real(path);
}

/** The flags every status read shares, so the list's count and the ask's agree. */
const STATUS = [
  "status",
  "--porcelain=v1",
  "-z",
  "--untracked-files=all",
  "--no-renames",
  "--ignore-submodules=none",
];

/** Files with uncommitted changes in a work tree, untracked included; null when it isn't one. */
async function changesIn(path: string): Promise<number | null> {
  if (!(await isWorkTree(path))) return null;
  const r = await gitRaw(path, STATUS);
  if (!r.ok) return null;
  return r.out.split("\0").filter((e) => e.length >= 4).length;
}

export type Changes = {
  /** The changed files: git status's two letters and the path inside the workspace (at most 500 when `tooMany`). */
  files: { path: string; status: string }[];
  count: number;
  /** More changed files than an ask is made about (limits.changes): no fingerprint is taken. */
  tooMany: boolean;
  fingerprint: string;
};

const nowhere = (root: string, path: string) => {
  const full = resolve(root, path);
  return full.startsWith(resolve(root) + sep) ? full : null;
};

/**
 * The uncommitted changes of a work tree, untracked files included, and a fingerprint of them
 * (workspace-cleanup-ask.md 2.1): the raw status, the staged blobs' ids and each path's size,
 * times and inode, so an edit after the person looked changes it. Null when it isn't a work tree;
 * a work tree whose changes can't be read is refused, never taken for clean.
 */
export async function changesOf(path: string): Promise<Changes | null> {
  if (!(await isWorkTree(path))) return null;
  const unreadable = () =>
    new VerbFailure(`${path}: its changes can't be read; look at it by hand`);
  const status = await gitRaw(path, STATUS);
  if (!status.ok || /could not open directory|unable to (read|stat)/i.test(status.stderr)) {
    throw unreadable();
  }
  const files: Changes["files"] = [];
  for (const entry of status.out.split("\0")) {
    if (entry.length >= 4) files.push({ path: entry.slice(3), status: entry.slice(0, 2) });
  }
  if (files.length > limits.changes) {
    return { files: files.slice(0, 500), count: files.length, tooMany: true, fingerprint: "" };
  }
  // What is staged, by blob id: an index swapped under a working file that didn't change.
  const staged = await gitRaw(path, [
    "diff",
    "--cached",
    "--raw",
    "-z",
    "--no-abbrev",
    "--no-renames",
    "--ignore-submodules=none",
    "--no-ext-diff",
    "--no-textconv",
  ]);
  if (!staged.ok) throw unreadable();
  const hash = createHash("sha256").update(status.out).update("\0staged\0").update(staged.out);
  for (const f of files) {
    const full = nowhere(path, f.path);
    let seen = "gone";
    try {
      if (!full) throw new Error("outside");
      const st = lstatSync(full, { bigint: true });
      seen = `${st.size}:${st.mtimeNs}:${st.ctimeNs}:${st.ino}`;
    } catch {
      // A deleted file is gone; any other file git lists that can't be read isn't known.
      if (!f.status.includes("D")) throw unreadable();
    }
    hash.update(`\0${f.path}\0${seen}`);
  }
  return { files, count: files.length, tooMany: false, fingerprint: hash.digest("hex") };
}

/**
 * Work a removal would lose without git saying so: another worktree inside this folder (an ignored
 * folder hides it from status); and, with changes, which only a forced removal takes, another
 * repository or a submodule in it (`git worktree remove --force` deletes their history).
 */
async function nestedWork(
  ctx: VerbContext,
  w: StoredWorkspace,
  changes: Changes | null,
): Promise<void> {
  if (!existsSync(w.path)) return;
  const here = real(w.path) ?? resolve(w.path);
  const listed = await gitRaw(await projectRoot(ctx, w.projectId), [
    "worktree",
    "list",
    "--porcelain",
    "-z",
  ]);
  // A custom workspace's project may be no repository; a worktree's always is.
  if (!listed.ok && w.kind === "worktree") {
    throw new VerbFailure(`${w.path}: the project's git worktrees can't be read: ${listed.err}`);
  }
  for (const entry of listed.ok ? listed.out.split("\0") : []) {
    if (!entry.startsWith("worktree ")) continue;
    const other = entry.slice("worktree ".length);
    const at = real(other) ?? resolve(other);
    if (at !== here && at.startsWith(here + sep)) {
      throw new VerbFailure(`${w.path}: another git worktree is inside it: ${other}`);
    }
  }
  if (!changes?.count) return;
  // From here on the removal would be forced, which skips git's own refusals.
  for (const f of changes.files) {
    const full = nowhere(w.path, f.path);
    let dir = f.path.endsWith("/");
    try {
      dir ||= !!full && lstatSync(full).isDirectory();
    } catch {
      // gone
    }
    if (dir) {
      throw new VerbFailure(
        `${w.path}: it holds another git repository (${f.path}); look at it by hand, dev-hub ` +
          "won't ask about or discard it",
      );
    }
  }
  const dir = await git(w.path, ["rev-parse", "--absolute-git-dir"]);
  if (!dir.ok || existsSync(join(dir.out, "modules"))) {
    throw new VerbFailure(
      `${w.path}: it has initialised submodules, which removing it would delete with their ` +
        "own history; remove it by hand",
    );
  }
  // A repository added as it is keeps its history in its own folder, and status is silent on it.
  const index = await gitRaw(w.path, ["ls-files", "-s", "-z"], { maxBytes: 64 * 1024 * 1024 });
  if (!index.ok) throw new VerbFailure(`${w.path}: its files can't be read; look at it by hand`);
  for (const entry of index.out.split("\0")) {
    if (!entry.startsWith("160000 ")) continue;
    const path = entry.slice(entry.indexOf("\t") + 1);
    if (existsSync(join(w.path, path, ".git"))) {
      throw new VerbFailure(
        `${w.path}: it holds another git repository (${path}); look at it by hand, dev-hub ` +
          "won't ask about or discard it",
      );
    }
  }
}

/**
 * Refuses unless the folder is where it was made: its real path is its stored place below the
 * project's real root, so no link anywhere below the root has been put in its place (a swapped
 * folder would be another ticket's work). A folder that is gone passes (nothing to delete).
 */
async function checkPlace(ctx: VerbContext, w: StoredWorkspace): Promise<void> {
  if (!existsSync(w.path)) return;
  const root = await projectRoot(ctx, w.projectId);
  const given = resolve(root);
  const actual = real(root) ?? given;
  const stored = resolve(w.path);
  const rel = stored.startsWith(given + sep)
    ? relative(given, stored)
    : stored.startsWith(actual + sep)
      ? relative(actual, stored)
      : null;
  if (rel === null || real(w.path) !== join(actual, rel)) {
    throw new VerbFailure(
      `${w.path} isn't where it was made (a link leads elsewhere); look at it by hand`,
    );
  }
  // Or another ticket's worktree moved there: its branch is the one checked out.
  if (w.kind !== "worktree") return;
  const head = await git(w.path, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const owner = storeOf(ctx)
    .list(w.projectId)
    .find((o) => o.id !== w.id && head.ok && o.branch === head.out);
  if (owner) {
    throw new VerbFailure(
      `${w.path} has ${owner.ticketKey}'s branch ${head.out} checked out; look at it by hand`,
    );
  }
}

// ---- The person's commands ----------------------------------------------------

/** Refuses when a pinned command's file changed since the person set it (workspaces.md 3.3). */
async function checkPin(command: Command, pin: string | undefined, what: string): Promise<void> {
  let now: string;
  try {
    now = await fingerprintCommand(command.command, command.args);
  } catch (error) {
    throw new VerbFailure(`the ${what} ${(error as Error).message}`);
  }
  if (now !== pin) {
    throw new VerbFailure(
      `the ${what} changed since you set it; save the workspace setting again (Settings, ` +
        "Project settings, Workspaces)",
    );
  }
}

/** Why the setting can't run now, or null: a pinned command changed or can't be read. */
export async function stoppedOf(s: StoredSetting): Promise<string | null> {
  try {
    if (s.kind === "worktree" && s.worktree.setup) {
      await checkPin(s.worktree.setup, s.pins.setup, "setup command");
    }
    if (s.kind === "custom") {
      if (!s.custom) return "no custom command is set";
      await checkPin(s.custom, s.pins.custom, "custom command");
    }
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

export async function settingOf(ctx: VerbContext, projectId: string): Promise<Setting> {
  const s = storeOf(ctx).setting(projectId);
  return { kind: s.kind, worktree: s.worktree, custom: s.custom, stopped: await stoppedOf(s) };
}

const CreateAnswer = z.object({ path: z.string().min(1), branch: z.string().min(1).nullish() });
const StatusAnswer = z.object({
  status: z.enum(["ok", "missing", "broken"]),
  message: z.string().nullish(),
  removeForce: z.boolean().nullish(),
  /** The workspace's app (workspace-app.md 2), read by app.ts; a malformed one never fails status. */
  app: z.unknown().optional(),
});
const ErrorAnswer = z.object({ error: z.object({ message: z.string() }) });

type CustomInput = {
  project: { id: string; path: string };
  ticket: { id: string; key: string; title: string; slug: string };
  workspace?: { path: string; branch: string | null };
  /** `remove` only: discard uncommitted changes too (a command whose status says removeForce). */
  force?: boolean;
};

/** Runs the custom command's verb in the project folder; its JSON answer, or a refusal. */
async function runCustom(
  s: StoredSetting,
  verb: "create" | "status" | "remove",
  input: CustomInput,
  timeoutMs: number,
): Promise<unknown> {
  const custom = s.custom;
  if (!custom) throw new VerbFailure("no custom workspace command is set");
  await checkPin(custom, s.pins.custom, "custom command");
  let r;
  try {
    r = await runPersonCommand({
      command: custom.command,
      args: [...custom.args, verb],
      cwd: input.project.path,
      env: { DEV_HUB_PROJECT: input.project.id },
      stdin: JSON.stringify({ protocol: 1, ...input }),
      timeoutMs,
    });
  } catch (error) {
    throw new VerbFailure(`the workspace command's ${verb}: ${(error as CommandError).message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(r.stdout);
  } catch {
    parsed = undefined;
  }
  const said = ErrorAnswer.safeParse(parsed);
  if (said.success) {
    throw new VerbFailure(
      `the workspace command's ${verb}: ${said.data.error.message.slice(0, 200)}`,
    );
  }
  if (r.code !== 0) {
    const line = firstLine(r.stderr).slice(0, 200);
    throw new VerbFailure(
      `the workspace command's ${verb} failed (exit ${r.code})${line ? `: ${line}` : ""}`,
    );
  }
  if (parsed === undefined || typeof parsed !== "object" || parsed === null) {
    throw new VerbFailure(`the workspace command's answer to ${verb} isn't a JSON object`);
  }
  return parsed;
}

export const customInput = (
  root: string,
  projectId: string,
  ticket: { id: string; key: string; title: string },
  w?: Workspace,
): CustomInput => ({
  project: { id: projectId, path: root },
  ticket: { id: ticket.id, key: ticket.key, title: ticket.title, slug: slugOf(ticket.title) },
  ...(w ? { workspace: { path: w.path, branch: w.branch } } : {}),
});

// ---- Ensure -------------------------------------------------------------------

/**
 * Per ticket (by its id) or checkout (by its name), the work under way on its folder: an
 * ensure or a remove. Each waits for the one before, so two never race on one folder.
 */
const working = new Map<string, Promise<unknown>>();

export function oneAtATime<T>(
  projectId: string,
  ticketId: string,
  work: () => Promise<T>,
): Promise<T> {
  const key = `${projectId}\u0000${ticketId}`;
  const before = working.get(key) ?? Promise.resolve();
  const next = before.catch(() => undefined).then(work);
  const held = next.catch(() => undefined);
  working.set(key, held);
  void held.then(() => {
    if (working.get(key) === held) working.delete(key);
  });
  return next;
}

/**
 * Makes or reuses the ticket's workspace by the project's setting; null for
 * `none`. One at a time per ticket, whichever way it is named (key or id).
 */
export async function ensure(
  ctx: VerbContext,
  projectId: string,
  ticketRef: string,
): Promise<Workspace | null> {
  const ticket = await ticketOf(ctx, projectId, ticketRef);
  return oneAtATime(projectId, ticket.id, () => ensureNow(ctx, projectId, ticket));
}

async function ensureNow(
  ctx: VerbContext,
  projectId: string,
  ticket: TicketLite,
): Promise<Workspace | null> {
  const store = storeOf(ctx);
  const s = store.setting(projectId);
  if (s.kind === "none") return null;
  const root = await projectRoot(ctx, projectId);
  const held = store.forTicket(projectId, ticket.id);
  // A stored folder swapped since for a link elsewhere is never used (ADR 0005).
  if (held && existsSync(held.path) && !inside(root, held.path)) {
    throw new VerbFailure(
      `the workspace ${held.path} now leads outside the project's folder; remove it in ` +
        "Project settings, Workspaces",
    );
  }
  if (s.kind === "worktree") {
    if (s.worktree.setup) await checkPin(s.worktree.setup, s.pins.setup, "setup command");
    if (held && existsSync(held.path)) {
      if (!(await isWorkTree(held.path))) {
        throw new VerbFailure(
          `the workspace ${held.path} isn't a git work tree any more; fix or remove it in ` +
            "Project settings, Workspaces",
        );
      }
      if (!held.setupDone) await setup(ctx, s, held);
      return strip(held);
    }
    return makeWorktree(ctx, s, root, projectId, ticket, held);
  }
  // custom
  const input = customInput(root, projectId, ticket, held);
  if (held) {
    const status = await customStatus(s, input, { ctx, w: held });
    if (status.status === "ok") return strip(held);
    if (status.status === "broken") {
      throw new VerbFailure(
        `the workspace ${held.path} is broken${status.message ? ` (${status.message})` : ""}; ` +
          "fix or remove it in Project settings, Workspaces",
      );
    }
  }
  const answer = CreateAnswer.safeParse(
    await runCustom(s, "create", customInput(root, projectId, ticket), limits.create),
  );
  if (!answer.success) {
    throw new VerbFailure("the workspace command's answer to create needs a path (and a branch)");
  }
  const path = answer.data.path;
  if (!isAbsolute(path) || !existsSync(path) || !statSync(path).isDirectory()) {
    throw new VerbFailure(`the workspace command made no folder at ${path}`);
  }
  if (!inside(root, path)) {
    throw new VerbFailure(`the workspace ${path} isn't inside the project's folder ${root}`);
  }
  const w: Workspace = {
    id: held?.id ?? randomUUID(),
    projectId,
    ticketId: ticket.id,
    ticketKey: ticket.key,
    kind: "custom",
    path: real(path) ?? path,
    branch: answer.data.branch ?? null,
    base: null,
    createdAt: new Date().toISOString(),
  };
  withdrawn(ctx, store.put(w, true), projectId);
  emit(ctx, { type: "workspaces.upserted", workspace: w });
  return w;
}

function strip(w: Workspace & { setupDone?: boolean; startCommit?: string | null }): Workspace {
  const { setupDone, startCommit, ...rest } = w;
  void setupDone;
  void startCommit;
  return rest;
}

/**
 * The custom command's status. With the workspace (`of`), what it says of the workspace's app,
 * or its failure, is recorded too (app.ts).
 */
export async function customStatus(
  s: StoredSetting,
  input: CustomInput,
  of?: { ctx: VerbContext; w: { id: string; projectId: string; ticketId: string } },
) {
  const since = of && appEra(of.w.projectId);
  let data;
  try {
    const answer = StatusAnswer.safeParse(await runCustom(s, "status", input, limits.status));
    if (!answer.success) {
      throw new VerbFailure(
        "the workspace command's answer to status needs a status (ok, missing, broken)",
      );
    }
    data = answer.data;
  } catch (error) {
    if (of) recordAppFailure(of.ctx, of.w, since!, (error as Error).message);
    throw error;
  }
  // The app's bookkeeping never fails the status it rides on.
  if (of) {
    try {
      recordApp(of.ctx, of.w, since!, data.app);
    } catch (error) {
      console.error("dev-hub: workspaces couldn't record a workspace's app", error);
    }
  }
  return data;
}

async function makeWorktree(
  ctx: VerbContext,
  s: StoredSetting,
  root: string,
  projectId: string,
  ticket: TicketLite,
  held: StoredWorkspace | undefined,
): Promise<Workspace> {
  const slug = slugOf(ticket.title);
  const path = held?.path ?? resolve(root, fill(s.worktree.where, ticket.key, slug));
  if (!inside(root, path)) {
    throw new VerbFailure(`the workspace ${path} isn't inside the project's folder ${root}`);
  }
  const branch = held?.branch ?? fill(s.worktree.branch, ticket.key, slug).toLowerCase();
  await checkBranch(root, branch);
  const base = held?.base ?? s.worktree.base ?? (await mainBranch(root));
  // A folder removed by hand leaves git's record of it: pruned before it is made again.
  await git(root, ["worktree", "prune"]);
  const exists = (await git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).ok;
  await mustGit(
    root,
    exists
      ? ["worktree", "add", "--", path, branch]
      : ["worktree", "add", "-b", branch, "--", path, base],
  );
  const w: Workspace = {
    id: held?.id ?? randomUUID(),
    projectId,
    ticketId: ticket.id,
    ticketKey: ticket.key,
    kind: "worktree",
    path,
    branch,
    base,
    createdAt: new Date().toISOString(),
  };
  const start = held?.startCommit ?? (await git(path, ["rev-parse", "HEAD"])).out;
  withdrawn(ctx, storeOf(ctx).put(w, !s.worktree.setup, start || null), projectId);
  emit(ctx, { type: "workspaces.upserted", workspace: w });
  if (s.worktree.setup) await setup(ctx, s, { ...w, setupDone: false });
  return w;
}

/** Runs the setup command once inside a new worktree; a failure says why and runs again next time. */
async function setup(ctx: VerbContext, s: StoredSetting, w: Workspace & { setupDone: boolean }) {
  const command = s.worktree.setup;
  if (!command) return storeOf(ctx).setupDone(w.id);
  await checkPin(command, s.pins.setup, "setup command");
  let r;
  try {
    r = await runPersonCommand({
      command: command.command,
      args: command.args,
      cwd: w.path,
      env: { DEV_HUB_PROJECT: w.projectId },
      timeoutMs: limits.setup,
    });
  } catch (error) {
    throw new VerbFailure(`the workspace's setup: ${(error as Error).message}`);
  }
  if (r.code !== 0) {
    const line = firstLine(r.stderr).slice(0, 200);
    throw new VerbFailure(
      `the workspace's setup failed (exit ${r.code})${line ? `: ${line}` : ""}; the next start runs it again`,
    );
  }
  storeOf(ctx).setupDone(w.id);
}

// ---- List and remove ------------------------------------------------------------

// ---- Its ticket's pull request (workspace-cleanup-ask.md 1) ---------------------

/** The parts of a pull request the workspace reads (pulls' `PrSchema`). */
export type PrLite = { number: number; state: string; headBranch: string };
export type PullState = "merged" | "closed" | "open" | "draft" | "none";

/** Best first: a follow-up PR still open on the branch outweighs a merged one. */
const PULL_RANK = ["open", "draft", "merged", "closed"] as const;

/**
 * The state of a ticket's pull request for one workspace: the best state (open, draft, merged,
 * closed) among the PRs whose head branch is `branch`; "none" when none does (no branch: none). Ranks the states itself, so the
 * order the PRs come in doesn't matter.
 */
export function pullStateOf(prs: readonly PrLite[], branch: string | null | undefined): PullState {
  let best = -1;
  let found: PullState = "none";
  for (const pr of prs) {
    if (!branch || pr.headBranch !== branch) continue;
    const rank = PULL_RANK.indexOf(pr.state as (typeof PULL_RANK)[number]);
    if (rank < 0) continue;
    if (best < 0 || rank < best) {
      best = rank;
      found = PULL_RANK[rank]!;
    }
  }
  return found;
}

/** What the project's PRs say per ticket (by id); null when pulls is off or can't be read. */
export type TicketPulls = Map<string, PrLite[]>;

/** One `pulls.forProject` for the whole list; no repo (not GitHub, not read yet) is no answer. */
export async function pullsIn(ctx: VerbContext, projectId: string): Promise<TicketPulls | null> {
  if (!ctx.verb?.("pulls.forProject")) return null;
  try {
    const out = await call<{
      status?: { repo?: string | null };
      prs: PrLite[];
      matched: PrLite[];
      matches: { on: string; id: string; prs: number[] }[];
    }>(ctx, "pulls.forProject", { projectId, open: false });
    if (!out?.status?.repo) return null;
    const all = new Map<number, PrLite>();
    for (const pr of [...out.prs, ...out.matched]) all.set(pr.number, pr);
    const byTicket: TicketPulls = new Map();
    for (const m of out.matches) {
      if (m.on !== "ticket") continue;
      byTicket.set(
        m.id,
        m.prs.flatMap((n) => all.get(n) ?? []),
      );
    }
    return byTicket;
  } catch {
    return null;
  }
}

/** One ticket's PRs under the lock (`pulls.forTicket`); null when pulls is off or can't be read. */
async function pullsOfTicket(
  ctx: VerbContext,
  projectId: string,
  ticketId: string,
): Promise<PrLite[] | null> {
  if (!ctx.verb?.("pulls.forTicket")) return null;
  try {
    return (await call<{ prs: PrLite[] }>(ctx, "pulls.forTicket", { projectId, ticket: ticketId }))
      .prs;
  } catch {
    return null;
  }
}

/**
 * The verdict `requireMerged` uses, for the list and for the removal alike: the branch has no
 * commits of its own, or all are in its base (git's `merged`), or its pull request is merged
 * (a squash merge leaves the commits out of the base).
 */
export const mergeOkOf = (v: {
  commits: number | null;
  merged: boolean | null;
  pull: PullState | null;
}): boolean => v.commits === 0 || v.merged === true || v.pull === "merged";

/** A workspace with its checks: status, changes, merged, its ticket and whether it is ready to remove. */
export async function checked(
  ctx: VerbContext,
  w: StoredWorkspace,
  tickets: Map<string, TicketLite>,
  sessions: readonly SessionLite[] = [],
  pulls: TicketPulls | null = null,
): Promise<CheckedWorkspace> {
  const store = storeOf(ctx);
  const s = store.setting(w.projectId);
  const ticket = tickets.get(w.ticketId) ?? null;
  let status: Status = "ok";
  let message: string | null = null;
  if (!existsSync(w.path)) status = "missing";
  else if (w.kind === "worktree") {
    if (!(await isWorkTree(w.path))) status = "broken";
  } else if (s.kind !== "custom" || !s.custom) {
    message = "not checked: the project's workspaces aren't custom any more";
  } else {
    try {
      const root = await projectRoot(ctx, w.projectId);
      const said = await customStatus(
        s,
        customInput(
          root,
          w.projectId,
          ticket ?? { id: w.ticketId, key: w.ticketKey, title: "" },
          w,
        ),
        { ctx, w },
      );
      status = said.status;
      message = said.message ?? null;
    } catch (error) {
      status = "broken";
      message = (error as Error).message;
    }
  }
  const changes = status === "missing" ? null : await changesIn(w.path);
  const { commits, merged } = await mergeState(ctx, w);
  const pull = pulls ? pullStateOf(pulls.get(w.ticketId) ?? [], w.branch) : null;
  const mergeOk = mergeOkOf({ commits, merged, pull });
  const done = !ticket || ticket.category === "done";
  // Unknown changes (a custom folder that isn't a git checkout, a missing one) don't hold it back,
  // and neither does an unknown `merged` (null): only a branch known to be unmerged does, unless
  // its PR is merged.
  const ready =
    done && status !== "broken" && (changes ?? 0) === 0 && (merged !== false || pull === "merged");
  const holder = sessionHolding(sessions, w.path);
  return {
    ...strip(w),
    session: holder ? { id: holder.id, title: holder.title } : null,
    status,
    message,
    changes,
    commits,
    merged,
    pull,
    mergeOk,
    ticket: ticket && {
      key: ticket.key,
      title: ticket.title,
      state: ticket.state,
      category: ticket.category,
    },
    ready,
  };
}

/**
 * Whether the base has every commit of the branch's own as the same change under another hash: a
 * branch merged into local main, which was then rebased on its remote (ADR 0020). A merge of the
 * branch's own can hold work no patch shows, so it counts as not there; with git older than 2.40
 * so does all.
 */
async function inByPatch(root: string, branch: string, base: string, start: string) {
  const at = await git(root, ["rev-parse", "--verify", "--quiet", "--end-of-options", base]);
  if (!at.ok) return false;
  const range = ["--count", "--min-parents=2", `${start}..${branch}`, `^${at.out}`];
  const merges = await git(root, ["rev-list", ...range]);
  if (!merges.ok || merges.out !== "0") return false;
  const own = await takenCommits((args, stdin) => gitRaw(root, args, { stdin }), {
    theirs: at.out,
    own: branch,
    not: start,
  });
  return !!own && own.commits.length > 0 && own.commits.every((c) => own.taken.has(c));
}

/** Commits of its own on a worktree's branch and whether they are in its base; null where unknown. */
async function mergeState(ctx: VerbContext, w: StoredWorkspace) {
  let merged: boolean | null = null;
  let commits: number | null = null;
  if (w.kind === "worktree" && w.branch && w.base && w.startCommit) {
    const root = await projectRoot(ctx, w.projectId);
    const branch = `refs/heads/${w.branch}`;
    const count = await git(root, [
      "rev-list",
      "--count",
      "--end-of-options",
      `${w.startCommit}..${branch}`,
    ]);
    commits = count.ok ? Number(count.out) : null;
    if (commits) {
      merged =
        (await git(root, ["merge-base", "--is-ancestor", "--end-of-options", branch, w.base])).ok ||
        (await inByPatch(root, branch, w.base, w.startCommit));
    }
  }
  return { commits, merged };
}

export async function ticketsIn(
  ctx: VerbContext,
  projectId: string,
): Promise<Map<string, TicketLite>> {
  if (!ctx.verb?.("tickets.list")) return new Map();
  const { tickets } = await call<{ tickets: TicketLite[] }>(ctx, "tickets.list", {
    projectId,
    category: "all",
  });
  return new Map(tickets.map((t) => [t.id, t]));
}

/** Tells the browser an open ask is gone because its workspace was forgotten another way. */
function withdrawn(ctx: VerbContext, workspaceId: string | null, projectId: string) {
  if (workspaceId)
    emit(ctx, { type: "workspaces.askGone", projectId, workspaceId, how: "withdrawn" });
}

export type RemoveOptions = { requireMerged?: boolean; ask?: boolean; askedBy?: string };
export type RemoveOutcome = { removed: boolean; asked: boolean; report: string };

/**
 * Removes a workspace, the person's call (or a trigger the person approved, ADR 0015):
 * refused with uncommitted changes or a live session in it, and with `requireMerged` unless
 * its branch is merged or has no commits of its own, or its pull request is merged. A worktree goes with `git worktree remove` (never
 * forced; its branch stays); custom runs its remove. Then it is forgotten. With `ask`, changes
 * as the only blocker become an ask for the person (workspace-cleanup-ask.md 2.2).
 */
export async function remove(
  ctx: VerbContext,
  projectId: string,
  workspaceId: string,
  options: RemoveOptions = {},
): Promise<RemoveOutcome> {
  const w = storeOf(ctx).get(workspaceId);
  if (!w || w.projectId !== projectId) {
    throw new VerbFailure(`there is no workspace "${workspaceId}" in project ${projectId}`);
  }
  return oneAtATime(projectId, w.ticketId, () => removeNow(ctx, projectId, workspaceId, options));
}

export type SessionLite = {
  id: string;
  parentId: string | null;
  title: string;
  directory?: string | null;
  live?: boolean;
  status: string;
};

/** The project's sessions, or none when the sessions feature is off. */
export async function sessionsIn(ctx: VerbContext, projectId: string): Promise<SessionLite[]> {
  if (!ctx.verb?.("sessions.list")) return [];
  return (await call<{ sessions: SessionLite[] }>(ctx, "sessions.list", { projectId })).sessions;
}

/** A live session running in `path` or a folder inside it: a subsession runs in its top session's folder. */
export function sessionHolding(sessions: readonly SessionLite[], path: string) {
  const byId = new Map(sessions.map((x) => [x.id, x]));
  const folderOf = (x: SessionLite) => {
    let top = x;
    for (let parent = top.parentId; parent && byId.has(parent); parent = top.parentId) {
      top = byId.get(parent)!;
    }
    return top.directory ? (real(top.directory) ?? top.directory) : null;
  };
  const at = real(path) ?? path;
  return sessions.find((x) => {
    const folder = (x.live || ["starting", "running", "waiting"].includes(x.status)) && folderOf(x);
    return !!folder && (folder === at || folder.startsWith(at + sep));
  });
}

/**
 * What a worktree removal would lose without git saying so: commits only a detached HEAD
 * holds (not within its branch), and a rebase, merge or the like under way. Returns the reason or null.
 */
async function unsafeWorktree(w: StoredWorkspace): Promise<string | null> {
  if (!existsSync(w.path)) return null;
  // A custom folder that is a git checkout counts the same; one that isn't is its command's.
  if (w.kind !== "worktree" && !(await isWorkTree(w.path))) return null;
  const dir = await git(w.path, ["rev-parse", "--absolute-git-dir"]);
  if (!dir.ok) return "its git state can't be read";
  const going = ["rebase-merge", "rebase-apply", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"];
  if ([...going, "sequencer", "BISECT_LOG"].some((n) => existsSync(join(dir.out, n)))) {
    return "a rebase, merge, cherry-pick, revert or bisect is in progress in it; finish or abort it first";
  }
  // On any local branch, nothing is lost; detached, only commits no branch has are.
  const head = await git(w.path, ["symbolic-ref", "--quiet", "HEAD"]);
  if (head.ok && head.out.startsWith("refs/heads/")) return null;
  const lost = await git(w.path, ["rev-list", "--count", "HEAD", "--not", "--branches"]);
  if (!lost.ok) return "its git state can't be read";
  const n = Number(lost.out);
  return n > 0
    ? `its HEAD is detached with ${n} commit${n === 1 ? "" : "s"} no branch has; put ` +
        `${n === 1 ? "it" : "them"} on a branch (\`git branch <name>\`) or merge ` +
        `${n === 1 ? "it" : "them"} into ${w.branch ?? "a branch"}, then remove it`
    : null;
}

/** The checks that hold whatever the changes are: a live session. */
async function busyCheck(ctx: VerbContext, w: StoredWorkspace) {
  const busy = sessionHolding(await sessionsIn(ctx, w.projectId), w.path);
  if (busy) throw new VerbFailure(`the session "${busy.title}" runs in it; stop it first`);
}

async function mergedCheck(ctx: VerbContext, w: StoredWorkspace, requireMerged: boolean) {
  const unsafe = await unsafeWorktree(w);
  if (unsafe) throw new VerbFailure(`${w.path}: ${unsafe}`);
  if (requireMerged) {
    // Under the lock with the other checks (ADR 0015, 0018): the same verdict as the list's mergeOk.
    const { commits, merged } = await mergeState(ctx, w);
    const prs = await pullsOfTicket(ctx, w.projectId, w.ticketId);
    const pull = prs ? pullStateOf(prs, w.branch) : null;
    if (!mergeOkOf({ commits, merged, pull })) {
      throw new VerbFailure(
        `its branch isn't merged into ${w.base ?? "its base"} (or can't be told) and its pull ` +
          "request isn't merged; it stays",
      );
    }
  }
}

const changesNow = (w: StoredWorkspace) => (existsSync(w.path) ? changesOf(w.path) : null);

type Asking = { askedBy: string; requireMerged: boolean; forceSupported: boolean };

const askOf = (
  w: StoredWorkspace,
  ch: Changes,
  how: Asking,
  askedAt = new Date().toISOString(),
): Ask => ({
  workspaceId: w.id,
  projectId: w.projectId,
  ticketId: w.ticketId,
  ticketKey: w.ticketKey,
  path: w.path,
  branch: w.branch,
  kind: w.kind,
  files: ch.files.slice(0, 50),
  count: ch.count,
  fingerprint: ch.fingerprint,
  ...how,
  askedAt,
});

/** What a custom workspace's command says of it now. */
async function customStatusOf(ctx: VerbContext, w: StoredWorkspace) {
  const root = await projectRoot(ctx, w.projectId);
  const ticket = (await ticketsIn(ctx, w.projectId)).get(w.ticketId);
  return customStatus(
    storeOf(ctx).setting(w.projectId),
    customInput(root, w.projectId, ticket ?? { id: w.ticketId, key: w.ticketKey, title: "" }, w),
    { ctx, w },
  );
}

/** Takes the workspace away: git's own removal, or the custom command's; `force` discards changes. */
async function takeAway(ctx: VerbContext, w: StoredWorkspace, force: boolean) {
  const root = await projectRoot(ctx, w.projectId);
  if (w.kind === "worktree") {
    if (existsSync(w.path)) {
      const args = ["worktree", "remove", ...(force ? ["--force"] : []), "--", w.path];
      const r = await gitRaw(root, args, { timeoutMs: limits.remove });
      if (!r.ok) throw new VerbFailure(`git worktree failed${r.err ? `: ${r.err}` : ""}`);
    } else await git(root, ["worktree", "prune"]);
    return;
  }
  const s = storeOf(ctx).setting(w.projectId);
  if (s.kind !== "custom" || !s.custom) {
    throw new VerbFailure("the project's workspaces aren't custom any more; remove it by hand");
  }
  const ticket = (await ticketsIn(ctx, w.projectId)).get(w.ticketId);
  const input = customInput(
    root,
    w.projectId,
    ticket ?? { id: w.ticketId, key: w.ticketKey, title: "" },
    w,
  );
  await runCustom(s, "remove", force ? { ...input, force: true } : input, limits.remove);
}

/** Forgets the workspace (and its ask) once it is gone. */
function forget(ctx: VerbContext, w: StoredWorkspace, how: "withdrawn" | "removed") {
  const open = storeOf(ctx).remove(w.id);
  dropApp(w.id);
  emit(ctx, {
    type: "workspaces.removed",
    projectId: w.projectId,
    workspaceId: w.id,
    ticketId: w.ticketId,
  });
  if (how === "removed") {
    emit(ctx, {
      type: "workspaces.askGone",
      projectId: w.projectId,
      workspaceId: w.id,
      how: "answered",
      answer: "removed",
    });
  } else if (open) withdrawn(ctx, w.id, w.projectId);
  return `removed ${w.kind === "worktree" ? "worktree" : "workspace"} ${w.path}${w.branch ? ` (branch ${w.branch} stays)` : ""}`;
}

const KEPT_REPORT = "you chose to keep its changes; it stays until they differ";

async function removeNow(
  ctx: VerbContext,
  projectId: string,
  workspaceId: string,
  options: RemoveOptions,
): Promise<RemoveOutcome> {
  const store = storeOf(ctx);
  const w = store.get(workspaceId);
  if (!w) throw new VerbFailure("the workspace was removed meanwhile");
  await checkPlace(ctx, w);
  await busyCheck(ctx, w);
  const changes = await changesNow(w);
  if (changes?.count && !options.ask) {
    const n = changes.count;
    throw new VerbFailure(
      `${w.path} has uncommitted changes in ${n} file${n === 1 ? "" : "s"}; ` +
        "commit or discard them first",
    );
  }
  await mergedCheck(ctx, w, options.requireMerged ?? false);
  await nestedWork(ctx, w, changes);
  if (changes?.count) {
    if (changes.tooMany) {
      throw new VerbFailure(
        `${w.path} has ${changes.count} files with changes: too many to ask about; commit or ` +
          "discard them first",
      );
    }
    // Changes are the only thing in the way: the person is asked (ADR 0018).
    const kept = () => store.ask(w.id)?.kept === changes.fingerprint;
    if (kept()) return { removed: false, asked: false, report: KEPT_REPORT };
    let forceSupported = w.kind === "worktree";
    if (w.kind === "custom") {
      try {
        forceSupported = (await customStatusOf(ctx, w)).removeForce === true;
      } catch {
        forceSupported = false;
      }
    }
    // A Keep may have come in while the command ran: it is not overwritten.
    if (kept()) return { removed: false, asked: false, report: KEPT_REPORT };
    const prior = store.ask(w.id);
    const ask = askOf(
      w,
      changes,
      {
        askedBy: options.askedBy ?? "someone",
        requireMerged: options.requireMerged ?? false,
        forceSupported,
      },
      prior && prior.kept === null ? prior.askedAt : undefined,
    );
    store.putAsk(ask);
    emit(ctx, { type: "workspaces.ask", ask });
    return {
      removed: false,
      asked: true,
      report: `asked you in Needs you: ${changes.count} file${changes.count === 1 ? "" : "s"} with uncommitted changes`,
    };
  }
  await takeAway(ctx, w, false);
  return { removed: true, asked: false, report: forget(ctx, w, "withdrawn") };
}

/**
 * The person's answer "Remove anyway" to an ask (ADR 0018): every other check again, the
 * workspace where it was made, and the changes as the person saw them (the fingerprint), then a
 * forced removal.
 */
export async function removeAnyway(
  ctx: VerbContext,
  projectId: string,
  workspaceId: string,
  fingerprint: string,
): Promise<string> {
  const first = storeOf(ctx).get(workspaceId);
  if (!first || first.projectId !== projectId) {
    throw new VerbFailure(`there is no workspace "${workspaceId}" in project ${projectId}`);
  }
  return oneAtATime(projectId, first.ticketId, async () => {
    const store = storeOf(ctx);
    const w = store.get(workspaceId);
    if (!w) throw new VerbFailure("the workspace was removed meanwhile");
    const ask = store.ask(w.id);
    if (!ask || ask.kept !== null || ask.projectId !== projectId) {
      throw new VerbFailure("there is no open ask for that workspace");
    }
    await checkPlace(ctx, w);
    await busyCheck(ctx, w);
    await mergedCheck(ctx, w, ask.requireMerged);
    let changes = await changesNow(w);
    // Read again: the card must not offer a click the command would now refuse, or the reverse.
    // The command may take its time, so the changes are read after it.
    let can = ask.forceSupported;
    if (w.kind === "custom" && changes?.count) {
      can = (await customStatusOf(ctx, w)).removeForce === true;
      changes = await changesNow(w);
    }
    // The ask as it stands, with other changes or another answer from the command: shown again.
    const refresh = (c: Changes, forceSupported: boolean) => {
      const fresh = askOf(
        w,
        c,
        { askedBy: ask.askedBy, requireMerged: ask.requireMerged, forceSupported },
        ask.askedAt,
      );
      store.putAsk(fresh);
      emit(ctx, { type: "workspaces.ask", ask: fresh });
    };
    let force = false;
    await nestedWork(ctx, w, changes);
    if (changes?.count) {
      if (changes.tooMany) {
        throw new VerbFailure(`${w.path} has ${changes.count} files with changes: too many`);
      }
      if (changes.fingerprint !== fingerprint) {
        refresh(changes, can);
        throw new VerbFailure("the changes differ from what you saw; look again");
      }
      if (w.kind === "custom") {
        if (can !== ask.forceSupported) {
          refresh(changes, can);
          throw new VerbFailure(
            "what your workspace command can do with changes differs from what you saw; look again",
          );
        }
        if (!can) {
          throw new VerbFailure(
            "your workspace command can't remove a workspace with changes (its status doesn't " +
              "answer removeForce)",
          );
        }
      }
      force = true;
    }
    await checkPlace(ctx, w);
    await busyCheck(ctx, w);
    await takeAway(ctx, w, force);
    return forget(ctx, w, "removed");
  });
}

/** The person keeps the workspace: the ask stays with the fingerprint, and no ask comes until it differs. */
export async function keepAsk(ctx: VerbContext, projectId: string, workspaceId: string) {
  const first = storeOf(ctx).get(workspaceId);
  if (!first || first.projectId !== projectId) {
    throw new VerbFailure(`there is no workspace "${workspaceId}" in project ${projectId}`);
  }
  await oneAtATime(projectId, first.ticketId, async () => {
    const store = storeOf(ctx);
    const ask = store.get(workspaceId) && store.ask(workspaceId);
    if (!ask || ask.kept !== null) throw new VerbFailure("there is no open ask for that workspace");
    store.keepAsk(workspaceId, ask.fingerprint);
  });
  emit(ctx, {
    type: "workspaces.askGone",
    projectId,
    workspaceId,
    how: "answered",
    answer: "kept",
  });
}

const DIFF_CAP = 256 * 1024;
const DIFF_FILES = 500;
const SHOWN_MAX = 64 * 1024;
const STAGED_NOTE = "Its staged version differs and goes too";

export type FileDiff = { path: string; status: string; patch: string | null; note?: string };

/** An untracked file as an all-added patch, as git would show it. */
function addedPatch(path: string, text: string): string {
  const lines = text === "" ? [] : text.split("\n");
  const endsClean = text.endsWith("\n");
  if (endsClean) lines.pop();
  const head = `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n`;
  if (lines.length === 0) return head;
  return (
    head +
    `@@ -0,0 +1,${lines.length} @@\n` +
    lines.map((l) => `+${l}\n`).join("") +
    (endsClean ? "" : "\\ No newline at end of file\n")
  );
}

/** What an untracked path shows: its text, a link's target as text only (never followed), or nothing. */
function untrackedDiff(root: string, f: { path: string; status: string }): FileDiff {
  const none = (note: string): FileDiff => ({ ...f, patch: null, note });
  const full = nowhere(root, f.path);
  if (!full) return none("Can't be shown");
  try {
    if (lstatSync(full).isSymbolicLink()) return none(`Symlink to ${readlinkSync(full)}`);
    const at = real(full);
    const top = real(root);
    if (!at || !top || !at.startsWith(top + sep)) return none("Can't be shown");
    // Opened without following a link swapped in since, and judged by the descriptor.
    const fd = openSync(
      full,
      fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
    );
    try {
      const st = fstatSync(fd);
      if (!st.isFile()) return none("Can't be shown");
      if (st.size >= SHOWN_MAX) return none("Too large to show");
      const bytes = Buffer.alloc(st.size);
      readSync(fd, bytes, 0, st.size, 0);
      if (bytes.includes(0)) return none("A binary file");
      return { ...f, patch: addedPatch(f.path, bytes.toString("utf8")) };
    } finally {
      closeSync(fd);
    }
  } catch {
    return none("Can't be shown");
  }
}

/** The uncommitted changes of one workspace, per file, with the patch where it may be shown. */
export async function diffOf(
  ctx: VerbContext,
  projectId: string,
  workspaceId: string,
): Promise<{ files: FileDiff[]; truncated: boolean; fingerprint: string; count: number }> {
  const w = storeOf(ctx).get(workspaceId);
  if (!w || w.projectId !== projectId) {
    throw new VerbFailure(`there is no workspace "${workspaceId}" in project ${projectId}`);
  }
  await checkPlace(ctx, w);
  const changes = await changesNow(w);
  if (!changes) return { files: [], truncated: false, fingerprint: "", count: 0 };
  const listed = changes.files.slice(0, DIFF_FILES);
  let truncated = changes.count > DIFF_FILES;
  const tracked = listed.some((f) => f.status !== "??");
  const unborn = !(await git(w.path, ["rev-parse", "--verify", "--quiet", "HEAD"])).ok;
  // The same flags for the path list and the patches, so the nth chunk is the nth path's: no
  // reading of a header's text, and no config (prefixes, renames, external diff) changes either.
  const flags = [
    "-c",
    "core.quotePath=false",
    ...(unborn ? ["diff", "--cached"] : ["diff", "HEAD"]),
    "--no-renames",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "--ignore-submodules=none",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
  ];
  const patches = new Map<string, string>();
  let whole: string | null = null;
  if (tracked) {
    const raw = await gitRaw(w.path, [...flags, "--raw", "-z", "--no-abbrev", "--"]);
    const text = await gitRaw(w.path, [...flags, "--"], { maxBytes: 4 * 1024 * 1024 });
    if (text.big) {
      whole = "Too large to show";
      truncated = true;
    } else if (!raw.ok || !text.ok) {
      throw new VerbFailure(`git diff failed${raw.ok ? text.err : raw.err ? `: ${raw.err}` : ""}`);
    } else {
      const entries = raw.out.split("\0").filter((e) => e !== "");
      const chunks = text.out.split(/(?<=\n)(?=diff --git )/).filter((c) => c !== "");
      let at = 0;
      // Pairs of a `:… <letter>` entry and its path; a changed type (T) is a removal and an addition.
      for (let k = 0; k + 1 < entries.length; k += 2) {
        const take = entries[k]!.endsWith("T") ? 2 : 1;
        patches.set(entries[k + 1]!, chunks.slice(at, at + take).join(""));
        at += take;
      }
      if (at !== chunks.length) {
        patches.clear();
        whole = "Can't be shown";
      }
    }
  }
  let used = 0;
  const files: FileDiff[] = listed.map((f) => {
    if (f.status === "??") {
      if (used >= DIFF_CAP) {
        truncated = true;
        return { ...f, patch: null, note: "Too large to show" };
      }
      const one = untrackedDiff(w.path, f);
      used += one.patch?.length ?? 0;
      return one;
    }
    const staged = /[MA]/.test(f.status[0]!) && /[MD]/.test(f.status[1]!) ? STAGED_NOTE : undefined;
    const chunk = patches.get(f.path);
    if (chunk === undefined) {
      return { ...f, patch: null, note: whole ?? staged ?? "Can't be shown" };
    }
    if (/(?<=\n)Binary files [^\n]* differ\n/.test(chunk))
      return { ...f, patch: null, note: "A binary file" };
    if (used + chunk.length > DIFF_CAP) {
      truncated = true;
      return { ...f, patch: null, note: "Too large to show" };
    }
    used += chunk.length;
    return { ...f, patch: chunk, ...(staged ? { note: staged } : {}) };
  });
  return { files, truncated, fingerprint: changes.fingerprint, count: changes.count };
}

export { strip };
