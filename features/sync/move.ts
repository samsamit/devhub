// The one step that changes the person's branch or files (docs/specs/branch-sync.md 4.4, ADR
// 0020): a prepared ref transaction around git's own two-way merge of the work tree. While it is
// prepared nobody else can commit to the branch or switch the folder's, and the folder is checked
// then; whatever is wrong, the transaction is dropped and the branch stays.

import { spawn } from "node:child_process";
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { cutEnv } from "@dev-hub/core";
import {
  blocked,
  busy,
  commitOf,
  failure,
  git,
  gitAtLeast,
  gitEnv,
  headOf,
  inProgress,
  limits,
  othersOn,
  plain,
  SAFE,
  underWay,
  type Repo,
} from "./git.ts";

export type Plan = {
  /** The branch's full ref name. */
  ref: string;
  from: string;
  to: string;
  /** For the reflog. */
  message: string;
  /** Where the old tip is kept, for a replay: a full ref name. */
  keep?: string;
};

/** Throws a Stop for anything that blocks the move now; whether the branch is checked out here. */
export async function checkFolder(
  repo: Repo,
  plan: Pick<Plan, "ref" | "from" | "to">,
  /** Throws a Stop when a session is at work in the work tree. */
  sessions: () => Promise<void>,
): Promise<{ here: boolean }> {
  const branch = plain(plan.ref.slice("refs/heads/".length));
  const [other] = await othersOn(repo, plan.ref);
  if (other) {
    throw blocked("elsewhere", `${branch} is checked out in another work tree: ${plain(other)}`);
  }
  if (underWay(repo, plan.ref)) {
    throw blocked("inProgress", `A rebase or bisect of ${branch} is in progress`);
  }
  if ((await headOf(repo.top)) !== plan.ref) return { here: false };
  const going = inProgress(repo);
  if (going) throw blocked("inProgress", `A ${going} is in progress in the project folder`);
  await sessions();
  const changed = await changedFiles(repo.top);
  if (changed.length > 0) {
    const n = changed.length;
    throw blocked(
      "dirty",
      `The project folder has uncommitted changes in ${n} file${n === 1 ? "" : "s"}`,
      changed,
    );
  }
  const way = await inTheWay(repo.top, plan.from, plan.to);
  if (way.length > 0) throw filesInTheWay(way);
  return { here: true };
}

const filesInTheWay = (files: readonly string[]) =>
  blocked(
    "inTheWay",
    `The update would overwrite ${files.length === 1 ? "a file" : `${files.length} files`} git doesn't track or whose changes it doesn't show`,
    files,
  );

/** Tracked files with uncommitted changes; a submodule's own state doesn't count. */
async function changedFiles(top: string): Promise<string[]> {
  const r = await git(top, [
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=no",
    "--no-renames",
    "--ignore-submodules=all",
  ]);
  if (!r.ok) throw failure("status", r.err);
  return r.out
    .split("\0")
    .filter((e) => e.length >= 4)
    .map((e) => e.slice(3));
}

const kindAt = (path: string): "none" | "folder" | "file" => {
  try {
    return lstatSync(path).isDirectory() ? "folder" : "file";
  } catch {
    return "none";
  }
};

function sameFile(a: string, b: string): boolean {
  try {
    const [x, y] = [lstatSync(a, { bigint: true }), lstatSync(b, { bigint: true })];
    return x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
}

/**
 * What stands where the update writes and git doesn't track: git keeps an untracked file, but it
 * overwrites an ignored one (a `.env` the remote started to track) without a word. Looks at each
 * path the update adds, at its parents (a file where a folder comes) and inside a folder a file
 * replaces.
 */
async function inTheWay(top: string, from: string, to: string): Promise<string[]> {
  const out = await git(top, ["diff-tree", "-r", "-z", "--no-renames", "--raw", from, to]);
  if (!out.ok) throw failure("diff-tree", out.err);
  const added: string[] = [];
  const gone = new Set<string>();
  /** Submodules a file or a folder replaces: what is in them is theirs. */
  const modules: string[] = [];
  const parts = out.out.split("\0");
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [oldMode, , , , status] = parts[i]!.split(" ");
    const path = parts[i + 1]!;
    if (status === "A") added.push(path);
    else if (status === "D") gone.add(path);
    if (oldMode === ":160000" && status === "T") modules.push(path);
  }
  // A disk that ignores case finds the old name of a file that only changes case; on another disk
  // that name is another file.
  const goneAnyCase = Map.groupBy(gone, (p) => p.toLowerCase());
  const tracked = (path: string) =>
    gone.has(path) ||
    !!goneAnyCase.get(path.toLowerCase())?.some((p) => sameFile(join(top, p), join(top, path)));
  const way = new Set<string>();
  const parents = new Set<string>();
  for (const path of added) {
    // A name git gave that isn't valid text can't be looked up: not known to be free.
    if (path.includes("�")) way.add(path);
    for (let cut = path.lastIndexOf("/"); cut > 0; cut = path.lastIndexOf("/", cut - 1)) {
      const parent = path.slice(0, cut);
      if (parents.has(parent)) break;
      parents.add(parent);
      if (kindAt(join(top, parent)) === "file" && !tracked(parent)) way.add(parent);
    }
    const kind = kindAt(join(top, path));
    if (kind === "file" && !tracked(path)) way.add(path);
    if (kind === "folder") {
      const inside = await git(top, [
        "--literal-pathspecs",
        "ls-files",
        "--others",
        "-z",
        "--",
        path,
      ]);
      if (!inside.ok) throw failure("ls-files", inside.err);
      for (const file of inside.out.split("\0").filter(Boolean)) way.add(file);
    }
  }
  for (const path of modules) {
    if (kindAt(join(top, path)) === "folder" && readdirSync(join(top, path)).length > 0)
      way.add(path);
  }
  return [...way].toSorted();
}

/** `git update-ref --stdin` kept open between prepare and commit: what holds the branch. */
function openTransaction(repo: Repo, message: string) {
  const child = spawn("git", [...SAFE, "update-ref", "-m", message, "--stdin"], {
    cwd: repo.top,
    env: cutEnv(gitEnv(), { notUnder: [repo.top] }),
    // Its own group: a Ctrl+C in dev-hub's terminal doesn't end it between two steps.
    detached: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let out = "";
  let err = "";
  let ended = false;
  let wake = () => {};
  child.stdout.on("data", (c: Buffer) => {
    out += c.toString("utf8");
    wake();
  });
  child.stderr.on("data", (c: Buffer) => {
    if (err.length < 4_000) err += c.toString("utf8");
  });
  child.stdin.on("error", () => {
    // It ended first; its exit says why.
  });
  const end = new Promise<void>((done) => {
    const over = (why?: string) => {
      ended = true;
      err ||= why ?? "";
      wake();
      done();
    };
    child.once("error", (e) => over(`fatal: git can't be run: ${e.message}`));
    child.once("close", () => over());
  });
  /** Ends it when it takes too long: SIGTERM, on which git removes its lock files, then SIGKILL. */
  const limit = () => {
    let last: ReturnType<typeof setTimeout> | undefined;
    const late = setTimeout(() => {
      child.kill("SIGTERM");
      last = setTimeout(() => child.kill("SIGKILL"), limits.grace);
    }, limits.git);
    return () => {
      clearTimeout(late);
      clearTimeout(last);
    };
  };
  return {
    /** Sends the lines and waits for `<word>: ok`; false when git ended instead, or took too long. */
    async say(lines: readonly string[], word: string): Promise<boolean> {
      if (ended) return false;
      child.stdin.write(`${lines.join("\n")}\n`);
      const ok = () => out.split("\n").includes(`${word}: ok`);
      const inTime = limit();
      while (!ok() && !ended) await new Promise<void>((done) => (wake = done));
      inTime();
      return ok();
    },
    /** Ends it: closed without a commit, git drops the transaction and its locks. */
    async close(): Promise<void> {
      if (!ended) child.stdin.end();
      const inTime = limit();
      await end;
      inTime();
    },
    why: () => err,
  };
}

/** What holds HEAD where it is while a branch moves; moving the branch checked out does by itself. */
async function holdHead(repo: Repo, head: string | null): Promise<string[]> {
  if (head) {
    return (await gitAtLeast(repo.top, 2, 46))
      ? ["option no-deref", `symref-verify HEAD ${head}`]
      : [];
  }
  const at = await commitOf(repo.top, "HEAD");
  return at ? ["option no-deref", `verify HEAD ${at}`] : [];
}

/** Moves the branch, and the folder's files when it is checked out there; a Stop when it can't. */
export async function move(
  repo: Repo,
  plan: Plan,
  sessions: () => Promise<void>,
  /** Throws once the sync isn't wanted any more. */
  alive: () => void,
): Promise<void> {
  const head = await headOf(repo.top);
  const held = head === plan.ref ? [] : await holdHead(repo, head);
  const tx = openTransaction(repo, plan.message);
  try {
    const lines = [
      "start",
      `update ${plan.ref} ${plan.to} ${plan.from}`,
      ...(plan.keep ? [`update ${plan.keep} ${plan.from}`] : []),
      ...held,
      "prepare",
    ];
    if (!(await tx.say(lines, "prepare"))) {
      if (/but expected|unable to resolve/.test(tx.why())) throw changedMeanwhile();
      throw failure("update-ref", tx.why());
    }
    const { here } = await checkFolder(repo, plan, sessions);
    // Switched before the lock was held: HEAD isn't held where it is now.
    if (here !== (head === plan.ref)) throw changedMeanwhile();
    alive();
    if (here) await takeFiles(repo, plan.from, plan.to);
    if (!(await tx.say(["commit"], "commit"))) {
      const why = tx.why();
      if (here) await takeFiles(repo, plan.to, plan.from).catch(() => undefined);
      throw failure("update-ref", why);
    }
  } finally {
    await tx.close();
  }
}

const changedMeanwhile = () =>
  busy("The branch or the folder changed meanwhile; trying again soon");

/** Git's two-way merge of the index and the files from one commit to another. */
async function takeFiles(repo: Repo, from: string, to: string): Promise<void> {
  const r = await git(repo.top, ["read-tree", "-m", "-u", from, to], { timeoutMs: limits.move });
  if (r.ok) return;
  const files = [
    ...r.err.matchAll(/(?:Entry|file|Updating) '(.+?)' (?:not uptodate|would be|would lose)/g),
  ].map((m) => m[1]!);
  if (files.length > 0) throw filesInTheWay(files);
  const stop = failure("read-tree", r.err);
  throw stop.state === "busy"
    ? stop
    : blocked(
        "failed",
        `${stop.message}. The branch didn't move; files already written may show as changes`,
      );
}
