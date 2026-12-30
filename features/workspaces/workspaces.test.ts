// Workspaces at the verb seam (docs/specs/workspaces.md 7), on a scratch git
// repo in the temp folder: never a real project.

import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  migrate,
  openDatabase,
  type DatabaseSync,
  type HubEvent,
  type Verb,
  type VerbContext,
} from "@dev-hub/core";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { Ask, CheckedWorkspace, Setting, Workspace } from "./contract.ts";
import manifest from "./manifest.ts";
import { limits, pullStateOf, slugOf } from "./workspaces.ts";

let root: string;
let db: DatabaseSync;
let events: HubEvent[];
let ctx: VerbContext;
let tickets: {
  id: string;
  key: string;
  title: string;
  state: string;
  category: "open" | "done";
  roomIds: string[];
}[];
/** The sessions from the second read on, when a test sets them. */
let sessionsLater: typeof sessions | null = null;
let sessionReads = 0;
let sessions: {
  id: string;
  parentId: string | null;
  title: string;
  directory: string | null;
  live: boolean;
  status: string;
}[];
let provided: unknown[];
/** T-1's pull requests as pulls answers (in its order); null: the pulls feature is off. */
let pulls: { number: number; state: string; headBranch: string }[] | null;
/** What the fake pulls says about the repo (null: none), where it puts the PRs, and whether it throws. */
let pullsRepo: string | null;
let pullsIn: "matched" | "prs";
let pullsFail: boolean;
let opened: unknown[];

// Real git, several processes: slow when the whole suite runs.
vi.setConfig({ testTimeout: 30_000 });
afterEach(() => rmSync(root, { recursive: true, force: true }));

const sh = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "dh-ws-")));
  sh(root, "init", "-q", "-b", "main");
  sh(root, "config", "user.email", "t@example.com");
  sh(root, "config", "user.name", "T");
  writeFileSync(join(root, ".gitignore"), ".claude/worktrees/\nnode_modules/\n");
  writeFileSync(join(root, "README.md"), "hi\n");
  sh(root, "add", ".");
  sh(root, "commit", "-q", "-m", "first");
  db = openDatabase(":memory:");
  migrate(db, [manifest]);
  events = [];
  provided = [];
  pulls = null;
  pullsRepo = "o/r";
  pullsIn = "matched";
  pullsFail = false;
  opened = [];
  sessions = [];
  tickets = [
    {
      id: "t1",
      key: "T-1",
      title: "Fix the login: it fails!",
      state: "doing",
      category: "open",
      roomIds: ["r1"],
    },
    { id: "t2", key: "T-2", title: "Other", state: "todo", category: "open", roomIds: [] },
  ];
  limits.setup = 10_000;
  limits.create = 10_000;
  limits.changes = 5000;
  const verbs = new Map<string, Verb>(manifest.verbs.map((v) => [v.name, v]));
  ctx = {
    db,
    emit: (e) => events.push(e),
    verb: (name) =>
      (verbs.get(name) ??
        ([
          "tickets.list",
          "tickets.get",
          "tickets.provide",
          "sessions.list",
          "projects.list",
          ...(pulls ? ["pulls.forTicket", "pulls.forProject"] : []),
          "projects.openInEditor",
          "projects.reveal",
        ].includes(name)
          ? ({ name } as Verb)
          : undefined)) as never,
    call: async (name, input) => {
      const i = input as Record<string, string>;
      if (name === "projects.list") {
        return { projects: [{ id: "p1", name: "repo", path: root }] };
      }
      if (name === "tickets.get") {
        const t = tickets.find((x) => x.id === i.ticketId || x.key === i.ticketId);
        if (!t) throw new Error("no ticket");
        return { ticket: t };
      }
      if (name === "tickets.list") return { tickets };
      if (name === "sessions.list") {
        if (sessionsLater) return { sessions: sessionReads++ ? sessionsLater : sessions };
        return { sessions };
      }
      if (name.startsWith("pulls.") && pullsFail) throw new Error("GitHub is down");
      if (name === "pulls.forTicket") {
        return { ticket: { id: "t1", key: "T-1" }, prs: i.ticket === "t1" ? pulls : [] };
      }
      if (name === "pulls.forProject") {
        return {
          status: { repo: pullsRepo },
          prs: pullsIn === "prs" ? pulls : [],
          matched: pullsIn === "matched" ? pulls : [],
          matches: [{ on: "ticket", id: "t1", prs: pulls!.map((p) => p.number) }],
        };
      }
      if (name === "tickets.provide") return void provided.push(input);
      // Never the person's real editor: what would open is recorded.
      if (name === "projects.openInEditor") return opened.push(input) && { editor: "VS Code" };
      if (name === "projects.reveal") return opened.push(input) && {};
      const v = verbs.get(name);
      if (!v) throw new Error(`unexpected verb ${name}`);
      return v.run(v.input.parse(input), ctx);
    },
  };
});

async function verb<T>(name: string, input: unknown): Promise<T> {
  const v = manifest.verbs.find((x) => x.name === `workspaces.${name}`)!;
  return v.output.parse(await v.run(v.input.parse(input), ctx)) as T;
}
const refusal = (p: Promise<unknown>) =>
  p.then(
    () => "",
    (e: Error) => e.message,
  );
const ensure = (ticketId = "t1") =>
  verb<{ workspace: Workspace | null }>("ensure", { projectId: "p1", ticketId });
const open = () => verb<{ editor: string }>("openInEditor", { projectId: "p1", ticketId: "t1" });
const list = () =>
  verb<{ workspaces: CheckedWorkspace[] }>("list", { projectId: "p1" }).then((r) => r.workspaces);

/** An executable script in its own folder, outside the project. */
function script(body: string): string {
  const dir = mkdtempSync(join(tmpdir(), "dh-ws-cmd-"));
  const path = join(dir, "run.sh");
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

it("makes nothing for none, the default", async () => {
  const { setting } = await verb<{ setting: Setting }>("setting", { projectId: "p1" });
  expect(setting.kind).toBe("none");
  expect(setting.worktree.where).toBe(".claude/worktrees/{key}");
  expect((await ensure()).workspace).toBeNull();
});

it("makes a worktree at the default place on the default branch, then reuses it", async () => {
  await verb("setSetting", { projectId: "p1", kind: "worktree" });
  const { workspace } = await ensure();
  expect(workspace).toMatchObject({
    path: join(root, ".claude", "worktrees", "T-1"),
    branch: "t-1-fix-the-login-it-fails",
    base: "main",
    ticketKey: "T-1",
  });
  expect(sh(workspace!.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe(
    "t-1-fix-the-login-it-fails",
  );
  expect(events.filter((e) => e.type === "workspaces.upserted")).toHaveLength(1);
  // A later session on the ticket gets the same one.
  expect((await ensure("T-1")).workspace?.id).toBe(workspace!.id);
  expect(events.filter((e) => e.type === "workspaces.upserted")).toHaveLength(1);
  expect(
    (await verb<{ workspace: Workspace | null }>("get", { projectId: "p1", path: workspace!.path }))
      .workspace?.id,
  ).toBe(workspace!.id);
  expect(
    (await verb<{ workspace: Workspace | null }>("get", { projectId: "p1", path: root })).workspace,
  ).toBeNull();
});

it("makes a missing one again, on its branch", async () => {
  await verb("setSetting", { projectId: "p1", kind: "worktree" });
  const { workspace } = await ensure();
  writeFileSync(join(workspace!.path, "work.txt"), "kept\n");
  sh(workspace!.path, "add", ".");
  sh(workspace!.path, "commit", "-q", "-m", "work");
  execFileSync("rm", ["-rf", workspace!.path]);
  expect((await list())[0]!.status).toBe("missing");
  const again = (await ensure()).workspace!;
  expect(again.path).toBe(workspace!.path);
  expect(readFileSync(join(again.path, "work.txt"), "utf8")).toBe("kept\n");
});

it("checks out a branch that exists, and refuses a broken folder", async () => {
  sh(root, "branch", "t-1-fix-the-login-it-fails");
  await verb("setSetting", { projectId: "p1", kind: "worktree", worktree: { base: "main" } });
  const { workspace } = await ensure();
  expect(workspace!.branch).toBe("t-1-fix-the-login-it-fails");
  execFileSync("rm", ["-rf", workspace!.path]);
  execFileSync("mkdir", ["-p", workspace!.path]);
  expect(await refusal(ensure())).toMatch(/isn't a git work tree/);
  expect((await list())[0]!.status).toBe("broken");
});

it("runs the setup command once, inside, with a cut environment", async () => {
  process.env.DEV_HUB_SECRET_TEST = "nope";
  const setup = script(
    'echo "$PWD|$DEV_HUB_PROJECT|${DEV_HUB_SECRET_TEST:-cut}|$1" >> "$HOME_LOG"; env > /dev/null',
  );
  // HOME_LOG isn't passed on: the script writes beside itself instead.
  const log = join(root, "..", `setup-${Date.now()}.log`);
  writeFileSync(
    setup,
    `#!/bin/sh\necho "$PWD|$DEV_HUB_PROJECT|\${DEV_HUB_SECRET_TEST:-cut}|$1" >> ${log}\n`,
  );
  await verb("setSetting", {
    projectId: "p1",
    kind: "worktree",
    worktree: { setup: [setup, "--frozen-lockfile"] },
  });
  const { workspace } = await ensure();
  await ensure();
  expect(readFileSync(log, "utf8")).toBe(`${workspace!.path}|p1|cut|--frozen-lockfile\n`);
  delete process.env.DEV_HUB_SECRET_TEST;
});

it("stops a changed setup command until the person confirms it; another save doesn't", async () => {
  const setup = script("exit 0");
  await verb("setSetting", { projectId: "p1", kind: "worktree", worktree: { setup: [setup] } });
  writeFileSync(setup, "#!/bin/sh\necho changed\n");
  expect(await refusal(ensure())).toMatch(/changed since you set it/);
  const { setting } = await verb<{ setting: Setting }>("setting", { projectId: "p1" });
  expect(setting.stopped).toMatch(/changed since you set it/);
  // Saving another value leaves the changed file stopped: only a Confirm takes it.
  await verb("setSetting", { projectId: "p1", kind: "worktree", worktree: { branch: "{key}" } });
  expect(await refusal(ensure())).toMatch(/changed since you set it/);
  await verb("setSetting", { projectId: "p1", kind: "worktree", confirm: true });
  expect((await ensure()).workspace).not.toBeNull();
});

it("stops a changed custom command, for ensure and remove alike", async () => {
  const cmd = script(
    'for verb; do :; done; mkdir -p "$PWD/w"; [ "$verb" = create ] && printf \'{"path":"%s"}\' "$PWD/w" || echo \'{"status":"ok"}\'',
  );
  await verb("setSetting", { projectId: "p1", kind: "custom", custom: [cmd] });
  const { workspace } = await ensure();
  writeFileSync(cmd, "#!/bin/sh\necho '{}'\n");
  expect(await refusal(ensure())).toMatch(/custom command changed since you set it/);
  expect(await refusal(verb("remove", { projectId: "p1", workspaceId: workspace!.id }))).toMatch(
    /custom command changed/,
  );
  expect((await list())[0]).toMatchObject({ status: "broken" });
});

it("gives the custom command only the cut environment and the project's id", async () => {
  process.env.DEV_HUB_SECRET_TEST = "nope";
  process.env.DEV_HUB_SESSION_ID = "s-1";
  const log = join(root, "..", `env-${Date.now()}.log`);
  const cmd = script(`env | sort > ${log}; mkdir -p "$PWD/w"; printf '{"path":"%s"}' "$PWD/w"`);
  await verb("setSetting", { projectId: "p1", kind: "custom", custom: [cmd] });
  await ensure();
  const names = readFileSync(log, "utf8")
    .split("\n")
    .map((l) => l.split("=")[0])
    .filter((n) => n && !["PWD", "SHLVL", "_", "OLDPWD"].includes(n));
  expect(names.sort()).toEqual(
    ["DEV_HUB_PROJECT", "HOME", "LANG", "PATH", "TMPDIR"].filter(
      (n) => n === "DEV_HUB_PROJECT" || process.env[n] !== undefined,
    ),
  );
  delete process.env.DEV_HUB_SECRET_TEST;
  delete process.env.DEV_HUB_SESSION_ID;
});

it("makes one workspace when two ensures race, by key and by id", async () => {
  await verb("setSetting", { projectId: "p1", kind: "worktree" });
  const [a, b] = await Promise.all([ensure("T-1"), ensure("t1")]);
  expect(a.workspace?.id).toBe(b.workspace?.id);
  expect(await list()).toHaveLength(1);
});

it("runs no fsmonitor or hook of the repo's own config", async () => {
  await verb("setSetting", { projectId: "p1", kind: "worktree" });
  const marker = join(root, "..", `pwned-${Date.now()}`);
  const hook = script(`touch ${marker}`);
  sh(root, "config", "core.fsmonitor", hook);
  sh(root, "config", "core.hooksPath", join(hook, ".."));
  writeFileSync(join(hook, "..", "post-checkout"), `#!/bin/sh\ntouch ${marker}\n`);
  chmodSync(join(hook, "..", "post-checkout"), 0o755);
  await ensure();
  await list();
  expect(existsSync(marker)).toBe(false);
});

it("refuses a stored workspace swapped for a link outside the project", async () => {
  await verb("setSetting", { projectId: "p1", kind: "worktree" });
  const { workspace } = await ensure();
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "dh-ws-out-")));
  sh(outside, "init", "-q");
  execFileSync("rm", ["-rf", workspace!.path]);
  symlinkSync(outside, workspace!.path);
  expect(await refusal(ensure())).toMatch(/leads outside the project's folder/);
  expect(await refusal(open())).toMatch(/leads outside the project's folder/);
  expect(opened).toEqual([]);
});

it("says why a setup fails, and runs it again next time", async () => {
  const flag = join(root, "..", `flag-${Date.now()}`);
  const setup = script(`[ -f ${flag} ] || { echo "no lockfile" >&2; exit 3; }`);
  await verb("setSetting", { projectId: "p1", kind: "worktree", worktree: { setup: [setup] } });
  expect(await refusal(ensure())).toMatch(/setup failed \(exit 3\): no lockfile/);
  writeFileSync(flag, "");
  expect((await ensure()).workspace).not.toBeNull();
});

it("refuses a where outside the project, and a bad branch", async () => {
  for (const where of ["../elsewhere/{key}", "/tmp/{key}", "."]) {
    expect(
      await refusal(verb("setSetting", { projectId: "p1", kind: "worktree", worktree: { where } })),
    ).toMatch(/inside the project/);
  }
  expect(
    await refusal(
      verb("setSetting", { projectId: "p1", kind: "worktree", worktree: { branch: "a..b" } }),
    ),
  ).toMatch(/valid branch/);
  expect(await refusal(verb("setSetting", { projectId: "p1", kind: "custom" }))).toMatch(
    /needs a command/,
  );
});

it("is the person's to set; removing is an approve verb", () => {
  const byName = new Map(manifest.verbs.map((v) => [v.name, v]));
  expect(byName.get("workspaces.setSetting")!.agents).toBe(false);
  expect(byName.get("workspaces.remove")!.risk).toBe("approve");
  expect(byName.get("workspaces.removeCheckout")!.risk).toBe("approve");
  expect(byName.get("workspaces.ensure")!.agents).not.toBe(false);
  expect(byName.get("workspaces.openInEditor")!.agents).toBe(false);
  expect(byName.get("workspaces.reveal")!.agents).toBe(false);
});

it("opens the ticket's stored workspace in the editor and file browser, and says why it can't", async () => {
  expect(await refusal(open())).toMatch(/T-1 has no workspace/);
  await verb("setSetting", { projectId: "p1", kind: "worktree" });
  const { workspace } = await ensure();
  expect(await open()).toEqual({ editor: "VS Code" });
  await verb("reveal", { projectId: "p1", ticketId: "T-1" });
  // The folder as T-78's editor verb takes it: relative to the project, kept inside it there.
  expect(opened).toEqual([
    { id: "p1", path: join(".claude", "worktrees", "T-1") },
    { path: workspace!.path },
  ]);
  execFileSync("rm", ["-rf", workspace!.path]);
  execFileSync("mkdir", ["-p", workspace!.path]);
  expect(await refusal(open())).toMatch(/isn't a usable checkout/);
  execFileSync("rm", ["-rf", workspace!.path]);
  expect(await refusal(open())).toMatch(/folder is gone/);
  expect(opened).toHaveLength(2);
});

it("removes a clean worktree and keeps its branch; refuses one with changes or a live session", async () => {
  await verb("setSetting", { projectId: "p1", kind: "worktree" });
  const { workspace } = await ensure();
  const remove = () => verb("remove", { projectId: "p1", workspaceId: workspace!.id });
  writeFileSync(join(workspace!.path, "new.txt"), "x");
  expect(await refusal(remove())).toMatch(/uncommitted changes in 1 file/);
  execFileSync("rm", [join(workspace!.path, "new.txt")]);
  // A forked subagent runs its own query in its top session's folder, idle as that one is.
  sessions = [
    {
      id: "s1",
      parentId: null,
      title: "T-1 · Fix",
      directory: workspace!.path,
      live: false,
      status: "idle",
    },
    { id: "s2", parentId: "s1", title: "Explore", directory: null, live: true, status: "running" },
  ];
  expect(await refusal(remove())).toMatch(/"Explore" runs in it; stop it first/);
  sessions = [];
  await remove();
  expect(existsSync(workspace!.path)).toBe(false);
  expect(sh(root, "branch", "--list", workspace!.branch!)).toContain(workspace!.branch!);
  expect(await list()).toEqual([]);
  expect(events.at(-1)).toMatchObject({ type: "workspaces.removed", ticketId: "t1" });
});

const remove2 = (workspaceId: string) =>
  verb<{ removed: boolean; report: string }>("remove", {
    projectId: "p1",
    workspaceId,
    requireMerged: true,
  });

it("requireMerged is checked inside the removal: merged or no commits pass, unknown refuses", async () => {
  await verb("setSetting", { projectId: "p1", kind: "worktree" });
  const { workspace } = await ensure();
  const remove = (requireMerged = true) =>
    verb<{ removed: boolean; report: string }>("remove", {
      projectId: "p1",
      workspaceId: workspace!.id,
      requireMerged,
    });
  writeFileSync(join(workspace!.path, "a.txt"), "a");
  sh(workspace!.path, "add", ".");
  sh(workspace!.path, "commit", "-q", "-m", "a");
  expect(await refusal(remove())).toMatch(/isn't merged/);
  expect(existsSync(workspace!.path)).toBe(true);
  sh(root, "merge", "-q", "--ff-only", workspace!.branch!);
  const done = await remove();
  expect(done.report).toMatch(/removed/);
  expect(existsSync(workspace!.path)).toBe(false);
  // A branch with no commits of its own has nothing to lose.
  const again = await ensure();
  expect((await remove2(again.workspace!.id)).removed).toBe(true);
});

it("requireMerged refuses an unknown merge state and still refuses uncommitted changes", async () => {
  await verb("setSetting", { projectId: "p1", kind: "worktree" });
  const { workspace } = await ensure();
  writeFileSync(join(workspace!.path, "new.txt"), "x");
  expect(await refusal(remove2(workspace!.id))).toMatch(/uncommitted changes/);
  execFileSync("rm", [join(workspace!.path, "new.txt")]);
  writeFileSync(join(workspace!.path, "a.txt"), "a");
  sh(workspace!.path, "add", ".");
  sh(workspace!.path, "commit", "-q", "-m", "a");
  // The base is gone: whether it is merged can't be told.
  sh(root, "branch", "-m", "main", "trunk");
  expect(await refusal(remove2(workspace!.id))).toMatch(/isn't merged|can't tell/);
  expect(existsSync(workspace!.path)).toBe(true);
});

it("never removes commits only a detached HEAD holds, nor a rebase or merge in progress", async () => {
  await verb("setSetting", { projectId: "p1", kind: "worktree" });
  const { workspace } = await ensure();
  const remove = () => verb("remove", { projectId: "p1", workspaceId: workspace!.id });
  // Detached at the branch's own tip: nothing is lost.
  sh(workspace!.path, "checkout", "-q", "--detach");
  // A commit on the detached HEAD is reachable from no branch.
  writeFileSync(join(workspace!.path, "lost.txt"), "x");
  sh(workspace!.path, "add", ".");
  sh(workspace!.path, "commit", "-q", "-m", "lost");
  expect(await refusal(remove())).toMatch(/detached with 1 commit no branch has.*git branch/);
  expect(existsSync(workspace!.path)).toBe(true);
  // Kept on a branch, the commit is safe and the worktree can go.
  sh(workspace!.path, "branch", "keep", "HEAD");
  sh(workspace!.path, "checkout", "-q", workspace!.branch!);
  // A rebase or merge under way holds work git can lose track of.
  const gitDir = sh(workspace!.path, "rev-parse", "--absolute-git-dir");
  writeFileSync(join(gitDir, "MERGE_HEAD"), sh(workspace!.path, "rev-parse", "HEAD") + "\n");
  expect(await refusal(remove())).toMatch(/merge|rebase/i);
  execFileSync("rm", [join(gitDir, "MERGE_HEAD")]);
  await remove();
  expect(existsSync(workspace!.path)).toBe(false);
});

it("lets HEAD on another branch, or detached on a commit a branch has, go", async () => {
  await verb("setSetting", { projectId: "p1", kind: "worktree" });
  const { workspace } = await ensure();
  const remove = () => verb("remove", { projectId: "p1", workspaceId: workspace!.id });
  sh(workspace!.path, "checkout", "-q", "-b", "other");
  writeFileSync(join(workspace!.path, "o.txt"), "o");
  sh(workspace!.path, "add", ".");
  sh(workspace!.path, "commit", "-q", "-m", "o");
  await remove();
  expect(existsSync(workspace!.path)).toBe(false);
  const again = await ensure();
  // Detached on main's commit: another branch has it.
  sh(again.workspace!.path, "checkout", "-q", "--detach", "main");
  await verb("remove", { projectId: "p1", workspaceId: again.workspace!.id });
  expect(existsSync(again.workspace!.path)).toBe(false);
});

it("lets a detached HEAD that is within its branch go", async () => {
  await verb("setSetting", { projectId: "p1", kind: "worktree" });
  const { workspace } = await ensure();
  sh(workspace!.path, "checkout", "-q", "--detach");
  await verb("remove", { projectId: "p1", workspaceId: workspace!.id });
  expect(existsSync(workspace!.path)).toBe(false);
});

it("counts a session in a subfolder of the workspace, and lists the session that holds it", async () => {
  await verb("setSetting", { projectId: "p1", kind: "worktree" });
  const { workspace } = await ensure();
  sessions = [
    {
      id: "s1",
      parentId: null,
      title: "In a subfolder",
      directory: join(workspace!.path, "src"),
      live: true,
      status: "running",
    },
  ];
  expect((await list())[0]!.session).toEqual({ id: "s1", title: "In a subfolder" });
  expect(await refusal(verb("remove", { projectId: "p1", workspaceId: workspace!.id }))).toMatch(
    /runs in it/,
  );
  sessions = [];
  expect((await list())[0]!.session).toBeNull();
});

it("lists changes, merged and ready", async () => {
  await verb("setSetting", { projectId: "p1", kind: "worktree" });
  const { workspace } = await ensure();
  // No commits of its own yet: not "merged", and nothing to lose once the ticket is done.
  expect((await list())[0]).toMatchObject({ commits: 0, merged: null, ready: false });
  writeFileSync(join(workspace!.path, "a.txt"), "a");
  sh(workspace!.path, "add", ".");
  sh(workspace!.path, "commit", "-q", "-m", "a");
  let [w] = await list();
  expect(w).toMatchObject({ status: "ok", changes: 0, commits: 1, merged: false, ready: false });
  expect(w!.ticket).toMatchObject({ key: "T-1", category: "open" });
  sh(root, "merge", "-q", "--ff-only", workspace!.branch!);
  tickets[0]!.category = "done";
  [w] = await list();
  expect(w).toMatchObject({ merged: true, ready: true });
  writeFileSync(join(workspace!.path, "b.txt"), "b");
  [w] = await list();
  expect(w).toMatchObject({ changes: 1, ready: false });
});

it("still reads a merged branch as merged once local main was rebased on its remote (ADR 0020)", async () => {
  await verb("setSetting", { projectId: "p1", kind: "worktree" });
  const { workspace } = await ensure();
  for (const name of ["a", "b"]) {
    writeFileSync(join(workspace!.path, name), name);
    sh(workspace!.path, "add", ".");
    sh(workspace!.path, "commit", "-q", "-m", name);
  }
  // A merge main has is none of the branch's own.
  sh(root, "switch", "-q", "-c", "pr");
  sh(root, "commit", "-q", "--allow-empty", "-m", "pr");
  sh(root, "switch", "-q", "main");
  sh(root, "merge", "-q", "--no-ff", "-m", "Merge the PR", "pr");
  sh(workspace!.path, "rebase", "-q", "main");
  // Main has the first commit only, under another hash.
  writeFileSync(join(root, "theirs"), "theirs");
  sh(root, "add", "theirs");
  sh(root, "commit", "-q", "-m", "theirs");
  sh(root, "cherry-pick", `${workspace!.branch}~1`);
  expect((await list())[0]).toMatchObject({ merged: false });
  sh(root, "cherry-pick", workspace!.branch!);
  expect((await list())[0]).toMatchObject({ merged: true, mergeOk: true });
  // What only a merge of its own holds shows in no patch: never called merged.
  sh(workspace!.path, "merge", "-q", "--no-ff", "--no-commit", "main");
  writeFileSync(join(workspace!.path, "only-here"), "work");
  sh(workspace!.path, "add", ".");
  sh(workspace!.path, "commit", "-q", "-m", "merge");
  expect((await list())[0]).toMatchObject({ merged: false, mergeOk: false });
});

it("uses a custom command's create, status and remove, inside the project only", async () => {
  const log = join(root, "..", `custom-${Date.now()}.log`);
  const cmd = script(
    [
      // The verb comes last, after the fixed arguments.
      `for verb; do :; done; read input; echo "$verb $input" >> ${log}`,
      `case "$verb" in`,
      `  create) mkdir -p "$PWD/.worktrees/ws"; printf '{"path":"%s","branch":"t-1"}' "$PWD/.worktrees/ws" ;;`,
      `  status) echo '{"status":"ok"}' ;;`,
      `  remove) rm -rf "$PWD/.worktrees/ws"; echo '{}' ;;`,
      `esac`,
    ].join("\n"),
  );
  await verb("setSetting", { projectId: "p1", kind: "custom", custom: [cmd, "--json"] });
  const { workspace } = await ensure();
  expect(workspace).toMatchObject({
    kind: "custom",
    path: join(root, ".worktrees", "ws"),
    branch: "t-1",
  });
  expect((await ensure()).workspace?.id).toBe(workspace!.id);
  const lines = readFileSync(log, "utf8").trim().split("\n");
  expect(lines[0]).toMatch(/^create /);
  expect(JSON.parse(lines[0]!.slice("create ".length))).toMatchObject({
    protocol: 1,
    project: { id: "p1", path: root },
    ticket: { key: "T-1", slug: slugOf("Fix the login: it fails!") },
  });
  expect(lines[1]).toMatch(/^status /);
  tickets[0]!.category = "done";
  expect((await list())[0]).toMatchObject({ status: "ok", merged: null, ready: true });
  await verb("remove", { projectId: "p1", workspaceId: workspace!.id });
  expect(existsSync(workspace!.path)).toBe(false);
});

it("refuses a custom workspace outside the project, and an answer that doesn't fit", async () => {
  const outside = mkdtempSync(join(tmpdir(), "dh-ws-out-"));
  const cmd = script(`printf '{"path":"%s"}' "${outside}"`);
  await verb("setSetting", { projectId: "p1", kind: "custom", custom: [cmd] });
  expect(await refusal(ensure())).toMatch(/isn't inside the project's folder/);
  const bad = script(`echo '{"error":{"message":"no capacity"}}'`);
  await verb("setSetting", { projectId: "p1", kind: "custom", custom: [bad] });
  expect(await refusal(ensure())).toMatch(/create: no capacity/);
  const slow = script("sleep 5");
  await verb("setSetting", { projectId: "p1", kind: "custom", custom: [slow] });
  limits.create = 200;
  expect(await refusal(ensure())).toMatch(/took longer than 0.2 seconds/);
});

it("finds the ticket of a room linked to one", async () => {
  await verb("setSetting", { projectId: "p1", kind: "worktree" });
  const { workspace } = await verb<{ workspace: Workspace | null }>("ensure", {
    projectId: "p1",
    roomId: "r1",
  });
  expect(workspace?.ticketId).toBe("t1");
  expect(
    (await verb<{ workspace: Workspace | null }>("ensure", { projectId: "p1", roomId: "r9" }))
      .workspace,
  ).toBeNull();
});

it("writes the ticket's provided fields from its own handlers", async () => {
  await verb("setSetting", { projectId: "p1", kind: "worktree" });
  const { workspace } = await ensure();
  const upserted = events.find((e) => e.type === "workspaces.upserted")!;
  await manifest.on!["workspaces.upserted"]!(upserted, ctx);
  expect(provided.at(-1)).toEqual({
    projectId: "p1",
    tickets: [
      {
        ticketId: "t1",
        values: { "workspaces.path": workspace!.path, "workspaces.branch": workspace!.branch },
      },
    ],
  });
  await manifest.on!["workspaces.removed"]!(
    { type: "workspaces.removed", projectId: "p1", workspaceId: workspace!.id, ticketId: "t1" },
    ctx,
  );
  expect(provided.at(-1)).toMatchObject({
    tickets: [{ values: { "workspaces.path": null, "workspaces.branch": null } }],
  });
});

it("slugs titles for branches", () => {
  expect(slugOf("Fix the login: it fails!")).toBe("fix-the-login-it-fails");
  expect(slugOf("Ölä ünïcode")).toBe("ola-unicode");
  expect(slugOf("a".repeat(30) + " " + "b".repeat(30)).length).toBeLessThanOrEqual(40);
});

it("pullStateOf counts only the PRs of the branch, the best state first", () => {
  const pr = (state: string, headBranch: string) => ({ number: 1, state, headBranch });
  const prs = [pr("closed", "a"), pr("merged", "a"), pr("draft", "b"), pr("open", "b")];
  expect(pullStateOf(prs, "a")).toBe("merged");
  expect(pullStateOf(prs, "b")).toBe("open");
  expect(pullStateOf(prs, "c")).toBe("none");
  expect(pullStateOf(prs, null)).toBe("none");
});

/** A worktree whose branch has a commit that is not in main (as after a squash merge). */
async function squashed() {
  await verb("setSetting", { projectId: "p1", kind: "worktree" });
  const { workspace } = await ensure();
  writeFileSync(join(workspace!.path, "a.txt"), "a");
  sh(workspace!.path, "add", ".");
  sh(workspace!.path, "commit", "-q", "-m", "a");
  return workspace!;
}

it("lists pull as null with pulls off, and a merged PR makes mergeOk and ready", async () => {
  const w = await squashed();
  tickets[0]!.category = "done";
  expect((await list())[0]).toMatchObject({
    pull: null,
    merged: false,
    mergeOk: false,
    ready: false,
  });
  pulls = [{ number: 5, state: "merged", headBranch: w.branch! }];
  expect((await list())[0]).toMatchObject({
    pull: "merged",
    merged: false,
    mergeOk: true,
    ready: true,
  });
  // Unreadable: no repo, or the call throws; the list still works.
  pulls = [{ number: 5, state: "merged", headBranch: w.branch! }];
  pullsRepo = null;
  expect((await list())[0]).toMatchObject({ pull: null, mergeOk: false });
  pullsRepo = "o/r";
  pullsIn = "prs";
  expect((await list())[0]).toMatchObject({ pull: "merged", mergeOk: true });
  pullsFail = true;
  expect((await list())[0]).toMatchObject({ pull: null, mergeOk: false });
});

it("requireMerged passes for a squash-merged PR, and refuses an open or another branch's", async () => {
  const w = await squashed();
  pulls = [
    { number: 6, state: "open", headBranch: w.branch! },
    { number: 5, state: "merged", headBranch: w.branch! },
  ];
  expect(await refusal(remove2(w.id))).toMatch(/isn't merged/);
  pulls = [{ number: 5, state: "merged", headBranch: "other" }];
  expect(await refusal(remove2(w.id))).toMatch(/isn't merged/);
  // pulls can't be read under the lock: git's verdict alone, which refuses.
  pullsFail = true;
  expect(await refusal(remove2(w.id))).toMatch(/isn't merged/);
  pullsFail = false;
  pulls = [{ number: 5, state: "merged", headBranch: w.branch! }];
  expect((await remove2(w.id)).removed).toBe(true);
  expect(existsSync(w.path)).toBe(false);
});

it("a custom workspace whose PR is merged passes requireMerged", async () => {
  const folder = join(root, "custom-ws");
  sh(root, "init", "-q", "-b", "main", folder);
  const cmd = script(`case "$1" in remove) echo '{}' ;; esac`);
  const stored = (await import("./store.ts")).createWorkspacesStore(db);
  await verb("setSetting", {
    projectId: "p1",
    kind: "custom",
    custom: [cmd],
  });
  const w: Workspace = {
    id: "wc",
    projectId: "p1",
    ticketId: "t1",
    ticketKey: "T-1",
    kind: "custom",
    path: folder,
    branch: "feature",
    base: null,
    createdAt: new Date().toISOString(),
  };
  stored.put(w, true);
  expect(await refusal(remove2(w.id))).toMatch(/isn't merged/);
  pulls = [{ number: 5, state: "merged", headBranch: "feature" }];
  expect((await remove2(w.id)).removed).toBe(true);
});

// ---- Asks (workspace-cleanup-ask.md 2) ---------------------------------------------

type AskOut = { removed: boolean; asked: boolean; report: string };
const askRemove = (workspaceId: string, extra: Record<string, unknown> = {}) =>
  verb<AskOut>("remove", { projectId: "p1", workspaceId, ask: true, askedBy: "Tidy up", ...extra });
const openAsks = () =>
  verb<{ projects: { id: string; name: string; asks: Ask[] }[] }>("asks", {}).then(
    (r) => r.projects,
  );
const removeAnyway = (workspaceId: string, fingerprint: string) =>
  verb<{ report: string }>("removeAnyway", { projectId: "p1", workspaceId, fingerprint });
type DiffOut = {
  files: { path: string; status: string; patch: string | null; note?: string }[];
  truncated: boolean;
  fingerprint: string;
  count: number;
};
const diff = (workspaceId: string) => verb<DiffOut>("diff", { projectId: "p1", workspaceId });
const keep = (workspaceId: string) => verb("keep", { projectId: "p1", workspaceId });
const eventTypes = (type: string) => events.filter((e) => e.type === type);

async function dirtyWorktree(): Promise<Workspace> {
  await verb("setSetting", { projectId: "p1", kind: "worktree" });
  const { workspace } = await ensure();
  writeFileSync(join(workspace!.path, "README.md"), "changed\n");
  writeFileSync(join(workspace!.path, "new.txt"), "new\n");
  return workspace!;
}

it("only the person answers an ask: removeAnyway and keep refuse agents, and removeAnyway can't be proposed", () => {
  const byName = new Map(manifest.verbs.map((v) => [v.name, v]));
  for (const name of ["workspaces.removeAnyway", "workspaces.keep"]) {
    expect(byName.get(name)!.agents).toBe(false);
  }
  expect(byName.get("workspaces.removeAnyway")!.risk).toBe("approve");
  expect(byName.get("workspaces.removeAnyway")!.proposable).toBeUndefined();
  expect(byName.get("workspaces.keep")!.risk).toBe("write");
});

it("remove with ask stores an ask when only changes block it, and asks again once the changes differ", async () => {
  const w = await dirtyWorktree();
  const said = await askRemove(w.id);
  expect(said).toMatchObject({ removed: false, asked: true });
  expect(said.report).toBe("asked you in Needs you: 2 files with uncommitted changes");
  expect(existsSync(w.path)).toBe(true);
  const [project] = await openAsks();
  expect(project).toMatchObject({ id: "p1", name: "repo" });
  expect(project!.asks).toHaveLength(1);
  const [ask] = project!.asks;
  expect(ask).toMatchObject({
    workspaceId: w.id,
    ticketKey: "T-1",
    kind: "worktree",
    askedBy: "Tidy up",
    count: 2,
    requireMerged: false,
    forceSupported: true,
  });
  expect(ask!.files.map((f) => `${f.status}|${f.path}`).sort()).toEqual([
    " M|README.md",
    "??|new.txt",
  ]);
  expect(eventTypes("workspaces.ask")).toMatchObject([{ ask: { fingerprint: ask!.fingerprint } }]);
  // The same changes again: the ask is refreshed, not doubled, and keeps its place (asked first).
  await new Promise((r) => setTimeout(r, 15));
  await askRemove(w.id);
  expect((await openAsks())[0]!.asks).toHaveLength(1);
  expect((await openAsks())[0]!.asks[0]!.askedAt).toBe(ask!.askedAt);
  // Edited since, to the same length: another fingerprint.
  writeFileSync(join(w.path, "new.txt"), "NEW\n");
  await askRemove(w.id);
  expect((await openAsks())[0]!.asks[0]!.fingerprint).not.toBe(ask!.fingerprint);
});

it("remove with ask still refuses when anything else is in the way, and posts no ask", async () => {
  const w = await dirtyWorktree();
  sessions = [
    { id: "s1", parentId: null, title: "Busy", directory: w.path, live: true, status: "running" },
  ];
  expect(await refusal(askRemove(w.id))).toMatch(/"Busy" runs in it/);
  sessions = [];
  // A commit of its own that isn't in the base: not mergeable, whatever the changes.
  writeFileSync(join(w.path, "c.txt"), "c");
  sh(w.path, "add", "c.txt");
  sh(w.path, "commit", "-q", "-m", "own commit");
  expect(await refusal(askRemove(w.id, { requireMerged: true }))).toMatch(/isn't merged/);
  expect(await openAsks()).toEqual([]);
  expect(eventTypes("workspaces.ask")).toEqual([]);
});

it("a kept ask isn't asked again until the changes differ, and keep leaves the open list", async () => {
  const w = await dirtyWorktree();
  await askRemove(w.id);
  const seen = (await openAsks())[0]!.asks[0]!;
  await keep(w.id);
  expect(eventTypes("workspaces.askGone")).toMatchObject([
    { workspaceId: w.id, how: "answered", answer: "kept" },
  ]);
  // A kept ask can't be answered with a click made on a stale card.
  expect(await refusal(removeAnyway(w.id, seen.fingerprint))).toMatch(/no open ask/);
  expect(existsSync(w.path)).toBe(true);
  expect(await openAsks()).toEqual([]);
  expect(await askRemove(w.id)).toEqual({
    removed: false,
    asked: false,
    report: "you chose to keep its changes; it stays until they differ",
  });
  expect(eventTypes("workspaces.ask")).toHaveLength(1);
  writeFileSync(join(w.path, "another.txt"), "x");
  expect(await askRemove(w.id)).toMatchObject({ asked: true });
  expect(await openAsks()).toHaveLength(1);
  // Nothing open to answer: keep refuses a second time.
  await keep(w.id);
  expect(await refusal(keep(w.id))).toMatch(/no open ask/);
});

it("removeAnyway needs an open ask, and one pinned to the changes the person saw", async () => {
  const w = await dirtyWorktree();
  expect(await refusal(removeAnyway(w.id, "x"))).toMatch(/no open ask/);
  await askRemove(w.id);
  const seen = (await openAsks())[0]!.asks[0]!;
  writeFileSync(join(w.path, "new.txt"), "edited after you looked\n");
  expect(await refusal(removeAnyway(w.id, seen.fingerprint))).toMatch(
    /changes differ from what you saw; look again/,
  );
  expect(existsSync(w.path)).toBe(true);
  const now = (await openAsks())[0]!.asks[0]!;
  expect(now.fingerprint).not.toBe(seen.fingerprint);
  expect(eventTypes("workspaces.ask")).toHaveLength(2);
  const done = await removeAnyway(w.id, now.fingerprint);
  expect(done.report).toMatch(/removed worktree/);
  expect(existsSync(w.path)).toBe(false);
  expect(sh(root, "branch", "--list", w.branch!)).toContain(w.branch!);
  expect(await list()).toEqual([]);
  expect(await openAsks()).toEqual([]);
  expect(eventTypes("workspaces.removed")).toHaveLength(1);
  expect(eventTypes("workspaces.askGone").at(-1)).toMatchObject({
    how: "answered",
    answer: "removed",
  });
});

it("removeAnyway re-runs the hard checks, and removes plainly when the changes are gone", async () => {
  const w = await dirtyWorktree();
  await askRemove(w.id);
  const ask = (await openAsks())[0]!.asks[0]!;
  sessions = [
    { id: "s1", parentId: null, title: "Busy", directory: w.path, live: true, status: "running" },
  ];
  expect(await refusal(removeAnyway(w.id, ask.fingerprint))).toMatch(/"Busy" runs in it/);
  expect(existsSync(w.path)).toBe(true);
  expect(await openAsks()).toHaveLength(1);
  // One that starts while the other checks run is seen right before the folder goes.
  sessionsLater = sessions;
  sessionReads = 0;
  sessions = [];
  expect(await refusal(removeAnyway(w.id, ask.fingerprint))).toMatch(/"Busy" runs in it/);
  expect(sessionReads).toBe(2);
  expect(existsSync(w.path)).toBe(true);
  sessionsLater = null;
  sh(w.path, "checkout", "--", "README.md");
  execFileSync("rm", [join(w.path, "new.txt")]);
  await removeAnyway(w.id, ask.fingerprint);
  expect(existsSync(w.path)).toBe(false);
});

it("removeAnyway keeps the ask's requireMerged, checked again before the changes", async () => {
  const w = await dirtyWorktree();
  await askRemove(w.id, { requireMerged: true });
  const ask = (await openAsks())[0]!.asks[0]!;
  expect(ask.requireMerged).toBe(true);
  // A commit of its own since, not in the base: no longer mergeable.
  writeFileSync(join(w.path, "c.txt"), "c");
  sh(w.path, "add", "c.txt");
  sh(w.path, "commit", "-q", "-m", "own commit");
  expect(await refusal(removeAnyway(w.id, ask.fingerprint))).toMatch(/isn't merged/);
  expect(existsSync(w.path)).toBe(true);
});

/** A custom command in a repo of its own folder; its status answers `statusAnswer`. */
async function customWithChanges(statusAnswer: string, flag?: string) {
  const log = join(root, "..", `force-${Date.now()}-${Math.random()}.log`);
  const cmd = script(
    [
      `for verb; do :; done; read input`,
      `case "$verb" in`,
      `  create) git init -q "$PWD/.worktrees/ws"; printf '{"path":"%s","branch":"t-1"}' "$PWD/.worktrees/ws" ;;`,
      flag
        ? `  status) if [ -e "${flag}" ]; then echo '{"status":"ok","removeForce":true}'; else echo '${statusAnswer}'; fi ;;`
        : `  status) echo '${statusAnswer}' ;;`,
      `  remove) echo "$input" >> ${log}; rm -rf "$PWD/.worktrees/ws"; echo '{}' ;;`,
      `esac`,
    ].join("\n"),
  );
  await verb("setSetting", { projectId: "p1", kind: "custom", custom: [cmd] });
  const { workspace } = await ensure();
  writeFileSync(join(workspace!.path, "wip.txt"), "x");
  return { workspace: workspace!, log };
}

it("a custom command whose status doesn't say removeForce can't be forced, and its remove never runs", async () => {
  const without = await customWithChanges('{"status":"ok"}');
  expect(await askRemove(without.workspace.id)).toMatchObject({
    asked: true,
  });
  const ask = (await openAsks())[0]!.asks[0]!;
  expect(ask).toMatchObject({ kind: "custom", forceSupported: false, count: 1 });
  expect(await refusal(removeAnyway(without.workspace.id, ask.fingerprint))).toMatch(
    /can't remove a workspace with changes/,
  );
  expect(existsSync(without.workspace.path)).toBe(true);
  expect(existsSync(without.log)).toBe(false);
});

it("a custom command that says removeForce gets force: true", async () => {
  const { workspace, log } = await customWithChanges('{"status":"ok","removeForce":true}');
  await askRemove(workspace.id);
  const ask = (await openAsks())[0]!.asks[0]!;
  expect(ask.forceSupported).toBe(true);
  await removeAnyway(workspace.id, ask.fingerprint);
  expect(JSON.parse(readFileSync(log, "utf8").trim())).toMatchObject({
    protocol: 1,
    force: true,
    workspace: { path: workspace.path },
  });
  expect(existsSync(workspace.path)).toBe(false);
});

it("diff shows a tracked change, an untracked file, and a symlink as its link text only", async () => {
  const w = await dirtyWorktree();
  const outside = mkdtempSync(join(tmpdir(), "dh-ws-secret-"));
  writeFileSync(join(outside, "secret.txt"), "TOP SECRET\n");
  symlinkSync(join(outside, "secret.txt"), join(w.path, "link.txt"));
  writeFileSync(join(w.path, "blob.bin"), Buffer.from([1, 0, 2]));
  await askRemove(w.id);
  const { files, truncated, fingerprint, count } = await diff(w.id);
  expect(truncated).toBe(false);
  expect(count).toBe(4);
  // Staged or not, the diff is read from the changes the ask has.
  expect(fingerprint).toBe((await openAsks())[0]!.asks[0]!.fingerprint);
  const at = (p: string) => files.find((f) => f.path === p)!;
  expect(at("README.md").patch).toMatch(/-hi\n\+changed/);
  expect(at("new.txt").patch).toMatch(/^diff --git a\/new.txt b\/new.txt\nnew file mode/);
  expect(at("new.txt").patch).toMatch(/\+new\n/);
  expect(at("link.txt")).toMatchObject({
    patch: null,
    note: `Symlink to ${join(outside, "secret.txt")}`,
  });
  expect(at("blob.bin")).toMatchObject({ patch: null, note: "A binary file" });
  expect(JSON.stringify(files)).not.toContain("TOP SECRET");
  rmSync(outside, { recursive: true, force: true });
  expect(await refusal(verb("diff", { projectId: "p1", workspaceId: "nope" }))).toMatch(
    /no workspace/,
  );
});

it("withdraws an open ask when its workspace goes another way: removed clean, or made again", async () => {
  const w = await dirtyWorktree();
  await askRemove(w.id);
  sh(w.path, "checkout", "--", "README.md");
  execFileSync("rm", [join(w.path, "new.txt")]);
  await verb("remove", { projectId: "p1", workspaceId: w.id });
  expect(eventTypes("workspaces.askGone")).toMatchObject([{ workspaceId: w.id, how: "withdrawn" }]);
  expect(await openAsks()).toEqual([]);
  // Made again after its folder vanished: the old ask goes with the old workspace.
  const again = await dirtyWorktree();
  await askRemove(again.id);
  execFileSync("rm", ["-rf", again.path]);
  const made = (await ensure()).workspace!;
  expect(eventTypes("workspaces.askGone").at(-1)).toMatchObject({
    workspaceId: again.id,
    how: "withdrawn",
  });
  expect(made.path).toBe(again.path);
  expect(await openAsks()).toEqual([]);
});

it("a removed project's asks go: open ones are announced as withdrawn", async () => {
  const w = await dirtyWorktree();
  await askRemove(w.id);
  await manifest.on!["projects.removed"]!({ type: "projects.removed", id: "p1" }, ctx);
  expect(eventTypes("workspaces.askGone")).toMatchObject([{ workspaceId: w.id, how: "withdrawn" }]);
  expect(await openAsks()).toEqual([]);
});

it("the list counts changes as the ask does: every untracked file, not its folder", async () => {
  const w = await dirtyWorktree();
  mkdirSync(join(w.path, "sub"));
  writeFileSync(join(w.path, "sub", "a.txt"), "a");
  writeFileSync(join(w.path, "sub", "b.txt"), "b");
  await askRemove(w.id);
  expect((await openAsks())[0]!.asks[0]!.count).toBe(4);
  expect((await list())[0]!.changes).toBe(4);
});

it("lists 50 files of a long ask with the full count, and refuses more than the cap", async () => {
  const w = await dirtyWorktree();
  for (let i = 0; i < 55; i++) writeFileSync(join(w.path, `f${i}.txt`), "x");
  await askRemove(w.id);
  const ask = (await openAsks())[0]!.asks[0]!;
  expect(ask.files).toHaveLength(50);
  expect(ask.count).toBe(57);
  limits.changes = 10;
  expect(await refusal(askRemove(w.id))).toMatch(/57 files/);
});

it("never touches a folder a link now leads elsewhere: remove, remove anyway and diff refuse", async () => {
  const w = await dirtyWorktree();
  await askRemove(w.id);
  const ask = (await openAsks())[0]!.asks[0]!;
  // Another ticket's worktree, and the first one moved aside with a link left in its place.
  const other = (await ensure("t2")).workspace!;
  sh(root, "worktree", "move", w.path, `${w.path}x`);
  symlinkSync(other.path, w.path);
  const stands = () => existsSync(join(other.path, ".git"));
  expect(await refusal(removeAnyway(w.id, ask.fingerprint))).toMatch(/link/);
  expect(await refusal(verb("remove", { projectId: "p1", workspaceId: w.id }))).toMatch(/link/);
  expect(await refusal(diff(w.id))).toMatch(/link/);
  expect(stands()).toBe(true);
  expect(existsSync(`${w.path}x`)).toBe(true);
  // The same with no link: the other ticket's worktree itself moved to the first one's place.
  execFileSync("rm", [w.path]);
  sh(root, "worktree", "move", other.path, w.path);
  expect(await refusal(removeAnyway(w.id, ask.fingerprint))).toMatch(/T-2's branch/);
  expect(existsSync(join(w.path, ".git"))).toBe(true);
});

it("a folder that can't be read is never taken for clean", async () => {
  await verb("setSetting", { projectId: "p1", kind: "worktree" });
  const w = (await ensure()).workspace!;
  const closed = join(w.path, "closed");
  mkdirSync(closed);
  writeFileSync(join(closed, "x.txt"), "x");
  chmodSync(closed, 0o000);
  try {
    expect(await refusal(verb("remove", { projectId: "p1", workspaceId: w.id }))).toMatch(
      /can't be read/,
    );
  } finally {
    chmodSync(closed, 0o755);
  }
  expect(existsSync(join(closed, "x.txt"))).toBe(true);
});

it("refuses to ask about a workspace that holds another repository", async () => {
  const w = await dirtyWorktree();
  mkdirSync(join(w.path, "nested"));
  sh(join(w.path, "nested"), "init", "-q");
  writeFileSync(join(w.path, "nested", "x.txt"), "x");
  expect(await refusal(askRemove(w.id))).toMatch(/another git repository \(nested/);
  expect(await openAsks()).toEqual([]);
  expect(existsSync(join(w.path, "nested", "x.txt"))).toBe(true);
});

it("refuses to ask when a repository is added in it as it is, which status doesn't mention", async () => {
  const w = await dirtyWorktree();
  const as = ["-c", "user.name=T", "-c", "user.email=t@example.com"];
  mkdirSync(join(w.path, "emb"));
  sh(join(w.path, "emb"), "init", "-q");
  sh(join(w.path, "emb"), ...as, "commit", "-q", "--allow-empty", "-m", "only here");
  sh(w.path, "add", "emb");
  sh(w.path, ...as, "commit", "-q", "-m", "emb", "--", "emb");
  expect((await diff(w.id)).files.map((f) => f.path)).not.toContain("emb");
  expect(await refusal(askRemove(w.id))).toMatch(/another git repository \(emb/);
});

it("changes made while the custom command answers its status are not discarded", async () => {
  const flag = join(root, "..", `late-${Date.now()}`);
  const { workspace, log } = await customWithChanges(
    `{"status":"ok","removeForce":true}'; [ -e ${flag} ] && echo late >> .worktrees/ws/wip.txt; : '`,
  );
  await askRemove(workspace.id);
  const ask = (await openAsks())[0]!.asks[0]!;
  writeFileSync(flag, "");
  expect(await refusal(removeAnyway(workspace.id, ask.fingerprint))).toMatch(/look again/);
  expect(existsSync(log)).toBe(false);
});

it("a worktree inside an ignored folder of another stops its removal, plain or forced", async () => {
  await verb("setSetting", { projectId: "p1", kind: "worktree" });
  const w = (await ensure()).workspace!;
  const inner = join(w.path, "node_modules", "inner");
  sh(root, "worktree", "add", "-q", "-b", "inner", inner);
  // Ignored, so the outer one looks clean.
  expect((await list()).find((x) => x.id === w.id)!.changes).toBe(0);
  expect(await refusal(verb("remove", { projectId: "p1", workspaceId: w.id }))).toMatch(
    /another git worktree is inside it/,
  );
  expect(existsSync(inner)).toBe(true);
  // Made after the ask, it changes no fingerprint: the click refuses too.
  sh(root, "worktree", "remove", inner);
  writeFileSync(join(w.path, "wip.txt"), "x");
  await askRemove(w.id);
  const ask = (await openAsks())[0]!.asks[0]!;
  sh(root, "worktree", "add", "-q", inner, "inner");
  expect(await refusal(removeAnyway(w.id, ask.fingerprint))).toMatch(
    /another git worktree is inside it/,
  );
  expect(existsSync(inner)).toBe(true);
});

it("a staged blob swapped under an unchanged working file changes the fingerprint", async () => {
  const w = await dirtyWorktree();
  const blob = (text: string) =>
    execFileSync("git", ["hash-object", "-w", "--stdin"], {
      cwd: w.path,
      input: text,
      encoding: "utf8",
    }).trim();
  const stage = (text: string) =>
    sh(w.path, "update-index", "--cacheinfo", `100644,${blob(text)},README.md`);
  stage("one\n");
  await askRemove(w.id);
  const before = (await openAsks())[0]!.asks[0]!.fingerprint;
  stage("two\n");
  await askRemove(w.id);
  expect((await openAsks())[0]!.asks[0]!.fingerprint).not.toBe(before);
});

it("a custom folder in the middle of a detached HEAD with its own commit is never removed", async () => {
  const { workspace } = await customWithChanges('{"status":"ok"}');
  const git = (...a: string[]) =>
    sh(workspace.path, "-c", "user.name=T", "-c", "user.email=t@example.com", ...a);
  writeFileSync(join(workspace.path, "a.txt"), "a");
  git("add", "a.txt");
  git("commit", "-q", "-m", "first");
  git("checkout", "-q", "--detach");
  writeFileSync(join(workspace.path, "b.txt"), "b");
  git("add", "b.txt");
  git("commit", "-q", "-m", "only here");
  execFileSync("rm", [join(workspace.path, "wip.txt")]);
  expect(await refusal(verb("remove", { projectId: "p1", workspaceId: workspace.id }))).toMatch(
    /detached/,
  );
  expect(existsSync(workspace.path)).toBe(true);
});

it("a custom command's removeForce is read again on the click: changed since the ask refuses and refreshes", async () => {
  const flag = join(root, "..", `flag-${Date.now()}`);
  const { workspace, log } = await customWithChanges('{"status":"ok"}', flag);
  await askRemove(workspace.id);
  const ask = (await openAsks())[0]!.asks[0]!;
  expect(ask.forceSupported).toBe(false);
  writeFileSync(flag, "");
  expect(await refusal(removeAnyway(workspace.id, ask.fingerprint))).toMatch(/look again/);
  expect(existsSync(log)).toBe(false);
  expect((await openAsks())[0]!.asks[0]).toMatchObject({ forceSupported: true });
  await removeAnyway(workspace.id, ask.fingerprint);
  expect(JSON.parse(readFileSync(log, "utf8").trim())).toMatchObject({ force: true });
  rmSync(flag, { force: true });
});

it("a custom workspace that turned clean is removed plainly, whatever its status says about force", async () => {
  const { workspace, log } = await customWithChanges('{"status":"ok"}');
  await askRemove(workspace.id);
  const ask = (await openAsks())[0]!.asks[0]!;
  execFileSync("rm", [join(workspace.path, "wip.txt")]);
  await removeAnyway(workspace.id, ask.fingerprint);
  expect(JSON.parse(readFileSync(log, "utf8").trim()).force).toBeUndefined();
  expect(existsSync(workspace.path)).toBe(false);
});

it("diff reads git its own way: deleted, staged and unstaged, odd names, and no config runs a program", async () => {
  await verb("setSetting", { projectId: "p1", kind: "worktree" });
  const w = (await ensure()).workspace!;
  const marker = join(root, "..", `ran-${Date.now()}`);
  sh(root, "config", "diff.noprefix", "true");
  sh(root, "config", "diff.external", script(`touch ${marker}`));
  const odd = 'caf\u00e9 "q".txt';
  writeFileSync(join(w.path, odd), "one\n");
  writeFileSync(join(w.path, "type.txt"), "was a file\n");
  sh(w.path, "add", ".");
  sh(w.path, "-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "-m", "odd");
  writeFileSync(join(w.path, odd), "two\n");
  execFileSync("rm", [join(w.path, ".gitignore")]);
  writeFileSync(join(w.path, "README.md"), "staged\n");
  sh(w.path, "add", "README.md");
  writeFileSync(join(w.path, "README.md"), "unstaged\rBinary files x and y differ\n");
  // A file that became a link is two patches in git's answer; the others still get their own.
  execFileSync("rm", [join(w.path, "type.txt")]);
  symlinkSync("README.md", join(w.path, "type.txt"));
  const { files } = await diff(w.id);
  const at = (p: string) => files.find((f) => f.path === p)!;
  // Git quotes a name with a quote in it, but leaves the accent as it is.
  expect(at(odd).patch).toMatch(/^diff --git "a\/caf\u00e9 \\"q\\"\.txt" /);
  expect(at(odd).patch).toMatch(/-one\n\+two\n/);
  expect(at(".gitignore").patch).toMatch(/deleted file mode/);
  expect(at("README.md")).toMatchObject({ note: "Its staged version differs and goes too" });
  expect(at("README.md").patch).toMatch(/\+unstaged\r/);
  expect(at("type.txt").patch).toMatch(/-was a file[^]*\+README\.md/);
  expect(existsSync(marker)).toBe(false);
});

it("diff leaves out what is too large, saying so", async () => {
  const w = await dirtyWorktree();
  writeFileSync(join(w.path, "big.txt"), "x".repeat(70 * 1024));
  const some = await diff(w.id);
  expect(some.files.find((f) => f.path === "big.txt")).toMatchObject({
    patch: null,
    note: "Too large to show",
  });
  writeFileSync(join(w.path, "README.md"), "y\n".repeat(150 * 1024));
  const more = await diff(w.id);
  expect(more.truncated).toBe(true);
  expect(more.files.find((f) => f.path === "README.md")).toMatchObject({
    patch: null,
    note: "Too large to show",
  });
});
