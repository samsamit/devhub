// Checkouts (docs/specs/pr-session.md 2): a commit's files in a folder of their own inside the
// project folder, on no branch, for reading. The files are someone else's (a pull request
// under review), so nothing in them may act: what Claude Code would load by itself from a
// folder is left out, git runs no filter they pick, and their symlinks are plain files.

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { VerbFailure, type VerbContext } from "@dev-hub/core";
import type { CheckedCheckout, Checkout } from "./contract.ts";
import {
  emit,
  git,
  inside,
  isWorkTree,
  mustGit,
  oneAtATime,
  projectRoot,
  sessionsIn,
  storeOf,
  type SessionLite,
} from "./workspaces.ts";

const FOLDER = ".claude/worktrees";

/**
 * Left out of every checkout, at any depth: Claude Code picks these up from folders it reads
 * in. In any case, since macOS opens `.CLAUDE` as `.claude`, and with any `s` (it opens
 * `.mcp.j\u017fon` too). `git show <commit>:<path>` reads them.
 */
const anyCase = (name: string) => name.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`);
const LEFT_OUT = [".claude", ".mcp.j*on", "claude.md", "claude.local.md"];
const SPARSE = ["/*", ...LEFT_OUT.map((name) => `!${anyCase(name)}`), ""].join("\n");

/** Git settings as environment, which takes any name (`-c` splits at the first `=`). */
function settings(pairs: readonly (readonly [string, string])[]): Record<string, string> {
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(pairs.length) };
  pairs.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  return env;
}

/**
 * Nothing is fetched on the way for a missing object: that uses the repo's own remote settings.
 * A `refs/replace` doesn't put another commit's files in this one's place.
 */
const OFFLINE = {
  GIT_NO_LAZY_FETCH: "1",
  GIT_ALLOW_PROTOCOL: "",
  GIT_NO_REPLACE_OBJECTS: "1",
};

/**
 * The environment of every git call in a checkout. The commit's `.gitattributes` may name any
 * filter of the repo's or the person's config (Git LFS too), so each is off; symlinks are
 * written as text; and the files are in this folder, whatever `core.worktree` says.
 */
async function quiet(path: string, sparse = false): Promise<Record<string, string>> {
  const found = await git(path, ["config", "--null", "--name-only", "--get-regexp", "^filter\\."]);
  const drivers = new Set(
    (found.ok ? found.out.split("\0") : [])
      // A filter's name may be empty.
      .map((name) => /^filter\.(.*)\.[^.]+$/s.exec(name)?.[1])
      .filter((name) => name !== undefined),
  );
  return {
    ...OFFLINE,
    GIT_WORK_TREE: path,
    ...settings([
      ["core.symlinks", "false"],
      ["core.sparseCheckout", String(sparse)],
      ["core.sparseCheckoutCone", "false"],
      ...[...drivers].flatMap((name) => [
        [`filter.${name}.smudge`, ""] as const,
        [`filter.${name}.clean`, ""] as const,
        [`filter.${name}.process`, ""] as const,
        [`filter.${name}.required`, "false"] as const,
      ]),
    ]),
  };
}

/**
 * Files changed in a checkout, counting what git's status leaves out or can be told to hide:
 * untracked files, files that were left out and are there now, and a submodule's folder with
 * anything in it (never looked into: it is a repo with a config of its own).
 */
async function changesIn(path: string): Promise<number> {
  const env = await quiet(path);
  const status = await mustGit(
    path,
    ["status", "--porcelain", "--untracked-files=normal", "--ignore-submodules=all"],
    env,
  );
  const tracked = await mustGit(path, ["ls-files", "-z", "-t", "--stage"], env);
  const hidden = tracked.split("\0").filter((line) => {
    const [, tag, mode, file] = /^(\S) (\d+) [0-9a-f]+ \d\t(.*)$/s.exec(line) ?? [];
    if (file === undefined) return false;
    const at = join(path, file);
    if (mode === "160000") return existsSync(at) && readdirSync(at).length > 0;
    return tag === "S" && existsSync(at);
  });
  return (status === "" ? 0 : status.split("\n").length) + hidden.length;
}

/** The checkout of the project with this id; refused when there is none. */
export function checkoutOf(ctx: VerbContext, projectId: string, id: string): Checkout {
  const c = storeOf(ctx)
    .checkouts(projectId)
    .find((x) => x.id === id);
  if (!c) throw new VerbFailure(`there is no checkout "${id}" in project ${projectId}`);
  return c;
}

/** Makes or reuses the checkout of a commit the repo has. */
export async function checkOut(
  ctx: VerbContext,
  input: { projectId: string; name: string; label: string; commit: string },
): Promise<Checkout> {
  const { projectId, label, commit } = input;
  const root = await projectRoot(ctx, projectId);
  const path = join(root, FOLDER, `${input.name}-${commit.slice(0, 7)}`);
  return oneAtATime(projectId, path, async () => {
    if (!inside(root, path)) {
      throw new VerbFailure(`the checkout ${path} isn't inside the project's folder ${root}`);
    }
    const store = storeOf(ctx);
    const held = store.checkoutAt(projectId, path);
    if (existsSync(path)) {
      if (!held) throw new VerbFailure(`${path} is already there and dev-hub didn't make it`);
      if (held.ready) return reused(held.checkout, commit);
      // Stopped in the middle of making it: nobody has worked in it.
      await git(root, ["worktree", "remove", "--force", "--", path], OFFLINE);
    }
    const has = await git(root, ["cat-file", "-e", `${commit}^{commit}`], OFFLINE);
    if (!has.ok) throw new VerbFailure(`the repo doesn't have the commit ${commit}`);
    const c: Checkout = held?.checkout ?? {
      id: randomUUID(),
      projectId,
      label,
      path,
      commit,
      createdAt: new Date().toISOString(),
    };
    if (held) store.setCheckoutReady(c.id, false);
    else store.addCheckout(c);
    try {
      await fillIn(root, path, commit);
    } catch (error) {
      await git(root, ["worktree", "remove", "--force", "--", path], OFFLINE);
      store.removeCheckout(c.id);
      throw error;
    }
    store.setCheckoutReady(c.id, true);
    emit(ctx, { type: "workspaces.checkoutUpserted", checkout: c });
    return c;
  });
}

/** A checkout that is there, as long as it still holds the commit's files and no others. */
async function reused(c: Checkout, commit: string): Promise<Checkout> {
  if (!(await isWorkTree(c.path))) {
    throw new VerbFailure(
      `the checkout ${c.path} isn't a git work tree any more; delete the folder`,
    );
  }
  if ((await mustGit(c.path, ["rev-parse", "HEAD"], OFFLINE)) !== commit) {
    throw new VerbFailure(
      `the checkout ${c.path} is on another commit now; remove it in Project settings, Workspaces`,
    );
  }
  const changes = await changesIn(c.path);
  if (changes > 0) {
    throw new VerbFailure(
      `the checkout ${c.path} has ${changes} changed files, so it isn't the commit's code any ` +
        "more; discard them, or remove it in Project settings, Workspaces",
    );
  }
  return c;
}

/** The worktree, then its files: nothing is written before what is left out is known. */
async function fillIn(root: string, path: string, commit: string): Promise<void> {
  // A folder removed by hand leaves git's record of it: pruned before it is made again.
  await git(root, ["worktree", "prune"], OFFLINE);
  await mustGit(
    root,
    ["worktree", "add", "--detach", "--no-checkout", "--", path, commit],
    OFFLINE,
  );
  if (!(await isWorkTree(path))) {
    throw new VerbFailure("the repo's git config names another work tree (core.worktree)");
  }
  const dir = await mustGit(path, ["rev-parse", "--absolute-git-dir"], OFFLINE);
  mkdirSync(join(dir, "info"), { recursive: true });
  writeFileSync(join(dir, "info/sparse-checkout"), SPARSE);
  // Sparse for this one call: what is left out is marked in the index, so the checkout reads
  // as clean after, and the repo's config stays as it was.
  const r = await git(path, ["read-tree", "-m", "-u", "HEAD"], await quiet(path, true));
  if (r.ok) return;
  const partial = await git(root, ["config", "--get-regexp", "^remote\\..*\\.promisor$"]);
  throw new VerbFailure(
    partial.ok
      ? "the repo is a partial clone (--filter) that lacks some of the commit's files"
      : `git read-tree failed${r.err ? `: ${r.err}` : ""}`,
  );
}

/** A live session among those that read the checkout. */
function reader(ctx: VerbContext, c: Checkout, sessions: readonly SessionLite[]) {
  const ids = new Set(storeOf(ctx).holders(c.id));
  return sessions.find(
    (s) => ids.has(s.id) && (s.live || ["starting", "running", "waiting"].includes(s.status)),
  );
}

export async function checkedCheckout(
  ctx: VerbContext,
  c: Checkout,
  sessions: readonly SessionLite[],
): Promise<CheckedCheckout> {
  const there = existsSync(c.path);
  const ok = there && (await isWorkTree(c.path));
  const session = reader(ctx, c, sessions);
  return {
    ...c,
    status: ok ? "ok" : there ? "broken" : "missing",
    changes: ok ? await changesIn(c.path) : null,
    session: session ? { id: session.id, title: session.title } : null,
  };
}

/**
 * Removes a checkout, the person's call: refused while a live session reads it, and with
 * anything in it that would be lost (changes, or commits no branch has beyond the one checked out).
 */
export async function removeCheckout(
  ctx: VerbContext,
  projectId: string,
  checkoutId: string,
): Promise<void> {
  const { path } = checkoutOf(ctx, projectId, checkoutId);
  return oneAtATime(projectId, path, async () => {
    const c = checkoutOf(ctx, projectId, checkoutId);
    const busy = reader(ctx, c, await sessionsIn(ctx, projectId));
    if (busy) throw new VerbFailure(`the session "${busy.title}" reads it; stop it first`);
    const root = await projectRoot(ctx, projectId);
    if (existsSync(path)) {
      if (!(await isWorkTree(path))) {
        throw new VerbFailure(`${path} isn't a git work tree any more; delete the folder`);
      }
      const changes = await changesIn(path);
      if (changes > 0) {
        throw new VerbFailure(
          `${path} has uncommitted changes in ${changes} file${changes === 1 ? "" : "s"}; ` +
            "commit or discard them first",
        );
      }
      const own = await mustGit(
        path,
        ["rev-list", "--count", "HEAD", "--not", c.commit, "--branches"],
        OFFLINE,
      );
      if (own !== "0") {
        throw new VerbFailure(
          `${path} has ${own} commit${own === "1" ? "" : "s"} no branch has; put them on a ` +
            "branch (`git branch <name>`), then remove it",
        );
      }
      // Checked above, better than git does; git's own check refuses every repo with submodules.
      await mustGit(root, ["worktree", "remove", "--force", "--", path], OFFLINE);
    } else await git(root, ["worktree", "prune"], OFFLINE);
    storeOf(ctx).removeCheckout(c.id);
    emit(ctx, { type: "workspaces.checkoutRemoved", projectId, checkoutId: c.id });
  });
}
