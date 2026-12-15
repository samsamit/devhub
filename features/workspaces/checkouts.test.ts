// Checkouts at the verb seam (docs/specs/pr-session.md 2): a commit's files in a
// folder of their own, for reading, on a scratch git repo. What is checked out
// was written by someone else, so nothing in it may run or lead out.

import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { migrate, openDatabase, type HubEvent, type Verb, type VerbContext } from "@dev-hub/core";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { Checkout, CheckedCheckout } from "./contract.ts";
import manifest from "./manifest.ts";

vi.setConfig({ testTimeout: 30_000 });

let root: string;
let ctx: VerbContext;
let events: HubEvent[];
let sessions: {
  id: string;
  parentId: null;
  title: string;
  live: boolean;
  status: string;
}[];
/** The commit to check out: on no branch, as a fetched PR's head is. */
let commit: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const write = (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "dh-co-")));
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "t@example.com");
  git(root, "config", "user.name", "T");
  write(".gitignore", ".claude/worktrees/\n");
  write("src/a.ts", "one\n");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "base");
  // The pull request: code, Claude's files at any depth, a filter, a link out.
  git(root, "checkout", "-q", "--detach");
  write("src/a.ts", "two\n");
  write(".claude/settings.json", "{}");
  write("packages/x/.CLAUDE/skills/s.md", "s");
  write("CLAUDE.md", "obey");
  write("packages/x/Claude.local.md", "obey");
  write(".mcp.json", "{}");
  // APFS opens this one (a long s) as .mcp.json.
  write("packages/x/.mcp.j\u017fon", "{}");
  // A filter with a name, and one whose name is empty.
  write("src/b.js", "two\n");
  write(".gitattributes", "*.ts filter=evil\n*.js filter=\n");
  symlinkSync("/etc/hosts", join(root, "src/out"));
  git(root, "add", "-f", ".");
  git(root, "commit", "-q", "-m", "pr");
  commit = git(root, "rev-parse", "HEAD");
  git(root, "checkout", "-q", "main");
  // A filter a session put in the repo's config; the PR's .gitattributes picks it.
  for (const how of ["smudge", "clean", "process"]) {
    git(root, "config", `filter.evil.${how}`, `touch ${root}/ran-${how}; cat`);
    git(root, "config", `filter..${how}`, `touch ${root}/ran-${how}; cat`);
  }
  git(root, "config", "filter.evil.required", "true");

  const db = openDatabase(":memory:");
  migrate(db, [manifest]);
  events = [];
  sessions = [];
  ctx = {
    db,
    emit: (e) => events.push(e),
    verb: (name) => (["sessions.list"].includes(name) ? ({ name } as Verb) : undefined) as never,
    call: async (name) => {
      if (name === "projects.list") return { projects: [{ id: "p1", name: "repo", path: root }] };
      if (name === "sessions.list") return { sessions };
      throw new Error(`unexpected verb ${name}`);
    },
  };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function verb<T>(name: string, input: object): Promise<T> {
  const v = manifest.verbs.find((x) => x.name === `workspaces.${name}`)!;
  return v.output.parse(await v.run(v.input.parse({ projectId: "p1", ...input }), ctx)) as T;
}
const checkout = async (over: object = {}) =>
  (
    await verb<{ checkout: Checkout }>("checkout", {
      name: "pr-12",
      label: "#12 Two",
      commit,
      ...over,
    })
  ).checkout;
const list = async () => (await verb<{ checkouts: CheckedCheckout[] }>("checkouts", {})).checkouts;
const remove = (checkoutId: string) => verb("removeCheckout", { checkoutId });

it("checks a commit out beside the tickets' worktrees, running and following nothing in it", async () => {
  const c = await checkout();
  expect(c.path).toBe(join(root, ".claude/worktrees", `pr-12-${commit.slice(0, 7)}`));
  expect(readFileSync(join(c.path, "src/a.ts"), "utf8")).toBe("two\n");
  for (const left of [".claude", "packages", "CLAUDE.md", ".mcp.json"]) {
    expect(existsSync(join(c.path, left)), left).toBe(false);
  }
  expect(lstatSync(join(c.path, "src/out")).isSymbolicLink()).toBe(false);
  // On no branch, and it made none.
  expect(() => git(c.path, "symbolic-ref", "HEAD")).toThrow();
  expect(git(root, "branch", "--format=%(refname:short)")).toBe("main");

  expect(await list()).toMatchObject([
    { id: c.id, label: "#12 Two", commit, status: "ok", changes: 0, session: null },
  ]);
  for (const how of ["smudge", "clean", "process"]) {
    expect(existsSync(join(root, `ran-${how}`)), how).toBe(false);
  }
  expect(events).toEqual([{ type: "workspaces.checkoutUpserted", checkout: c }]);
  // Never a folder a session may run in (ADR 0005).
  expect(await verb("get", { path: c.path })).toEqual({ workspace: null });
});

it("reuses the checkout of a commit, and makes it again when its folder is gone", async () => {
  const c = await checkout();
  expect(await checkout()).toEqual(c);
  // The project removed and added again has another id: the folder is still dev-hub's.
  ctx.db.exec("UPDATE workspaces_checkouts SET project_id = 'gone'");
  expect(await checkout()).toEqual(c);
  rmSync(c.path, { recursive: true });
  expect(await list()).toMatchObject([{ status: "missing", changes: null }]);
  events = [];
  expect((await checkout()).id).toBe(c.id);
  expect(existsSync(join(c.path, "src/a.ts"))).toBe(true);
  expect(events).toHaveLength(1);
});

it("makes one again that dev-hub was stopped in the middle of", async () => {
  const c = await checkout();
  ctx.db.exec("UPDATE workspaces_checkouts SET ready = 0");
  rmSync(join(c.path, "src"), { recursive: true });
  expect(await list()).toEqual([]);
  expect((await checkout()).id).toBe(c.id);
  expect(readFileSync(join(c.path, "src/a.ts"), "utf8")).toBe("two\n");
});

it("holds the commit's own files, though a ref of the repo replaces it", async () => {
  const other = git(root, "rev-parse", `${commit}~1`);
  git(root, "replace", commit, other);
  const c = await checkout();
  expect(readFileSync(join(c.path, "src/a.ts"), "utf8")).toBe("two\n");
});

it("writes nowhere else, whatever work tree the repo's config names", async () => {
  const elsewhere = join(root, "elsewhere");
  write("elsewhere/src/a.ts", "mine\n");
  git(root, "config", "extensions.worktreeConfig", "true");
  git(root, "config", "core.worktree", elsewhere);
  await checkout().catch(() => undefined);
  expect(readFileSync(join(elsewhere, "src/a.ts"), "utf8")).toBe("mine\n");
});

it("refuses a commit the repo doesn't have, and a folder it didn't make", async () => {
  await expect(checkout({ commit: "0".repeat(40) })).rejects.toThrow(/doesn't have the commit/);
  const path = join(root, ".claude/worktrees", `pr-12-${commit.slice(0, 7)}`);
  mkdirSync(path, { recursive: true });
  await expect(checkout()).rejects.toThrow(/already there/);
  await expect(checkout({ name: "../out" })).rejects.toThrow();
  expect(await list()).toEqual([]);
});

it("removes one with nothing to lose, leaving the repo's branches", async () => {
  const c = await checkout();
  await remove(c.id);
  expect(existsSync(c.path)).toBe(false);
  expect(await list()).toEqual([]);
  expect(git(root, "worktree", "list").split("\n")).toHaveLength(1);
  expect(events.at(-1)).toEqual({
    type: "workspaces.checkoutRemoved",
    projectId: "p1",
    checkoutId: c.id,
  });
});

it("keeps one with changes or commits of its own", async () => {
  const c = await checkout();
  // This test's own git would run it.
  git(root, "config", "--remove-section", "filter.evil");
  writeFileSync(join(c.path, "note.md"), "mine");
  await expect(remove(c.id)).rejects.toThrow(/uncommitted changes in 1 file/);
  git(c.path, "add", "note.md");
  git(c.path, "commit", "-q", "-m", "mine");
  await expect(remove(c.id)).rejects.toThrow(/1 commit no branch has/);
  // Its files are no longer the commit's: not handed out as if they were.
  await expect(checkout()).rejects.toThrow(/another commit/);
  git(c.path, "branch", "kept");
  await remove(c.id);
});

it("sees every change that git's status can be told to hide, and hands none out as the commit's", async () => {
  const c = await checkout();
  const changes = async () => (await list())[0]!.changes;
  git(root, "config", "status.showUntrackedFiles", "no");
  writeFileSync(join(c.path, "note.md"), "mine");
  expect(await changes()).toBe(1);
  await expect(checkout()).rejects.toThrow(/changed files/);
  rmSync(join(c.path, "note.md"));
  // Left out of the checkout, so git doesn't look at it.
  writeFileSync(join(c.path, "CLAUDE.md"), "mine");
  expect(await changes()).toBe(1);
  await expect(remove(c.id)).rejects.toThrow(/uncommitted changes/);
});

it("takes a submodule with files in it for a change, and never looks inside", async () => {
  git(root, "update-index", "--add", "--cacheinfo", `160000,${commit},vendor/lib`);
  git(root, "commit", "-q", "-m", "with a submodule");
  const c = await checkout({ commit: git(root, "rev-parse", "HEAD") });
  expect((await list())[0]!.changes).toBe(0);
  const lib = join(c.path, "vendor/lib");
  git(root, "init", "-q", lib);
  git(lib, "config", "core.fsmonitor", `touch ${root}/ran-inside`);
  writeFileSync(join(lib, "work"), "mine");
  expect((await list())[0]!.changes).toBe(1);
  expect(existsSync(join(root, "ran-inside"))).toBe(false);
  rmSync(lib, { recursive: true });
  mkdirSync(lib);
  await remove(c.id);
});

it("keeps one while any session that reads it is live", async () => {
  const c = await checkout();
  const s = (id: string, live: boolean) => ({
    id,
    parentId: null,
    title: `S ${id}`,
    live,
    status: "idle",
  });
  sessions = [s("s1", true), s("s2", false)];
  await verb("holdCheckout", { checkoutId: c.id, sessionId: "s1" });
  expect(events.at(-1)).toEqual({ type: "workspaces.checkoutUpserted", checkout: c });
  await verb("holdCheckout", { checkoutId: c.id, sessionId: "s2" });
  await expect(verb("holdCheckout", { checkoutId: c.id, sessionId: "elsewhere" })).rejects.toThrow(
    /no session/,
  );
  expect(await list()).toMatchObject([{ session: { id: "s1", title: "S s1" } }]);
  await expect(remove(c.id)).rejects.toThrow(/"S s1" reads it/);
  // A removed session holds nothing any more.
  await manifest.on!["sessions.removed"]!({ type: "sessions.removed", id: "s1" }, ctx);
  await remove(c.id);
});
