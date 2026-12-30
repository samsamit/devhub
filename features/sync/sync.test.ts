// Branch sync at the verb seam (docs/specs/branch-sync.md 11), with real git in temp folders.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { ConnectionLine, SyncProject } from "./contract.ts";
import { limits } from "./git.ts";
import { commit, MINUTE, setup, sh, type Setup } from "./harness.ts";

// Real git, many processes: slow when the whole suite runs.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });

let t: Setup;
beforeEach(async () => {
  t = await setup();
});
afterEach(() => t.end());

const head = (ref = "HEAD") => sh(t.folder, "rev-parse", ref);
const file = (path: string) => readFileSync(join(t.folder, path), "utf8");
const put = (path: string, text: string) => {
  mkdirSync(join(t.folder, path, ".."), { recursive: true });
  writeFileSync(join(t.folder, path), text);
};
/** What a refused sync must leave as it was. */
const snapshot = () => ({
  refs: sh(t.folder, "for-each-ref", "refs/heads"),
  head: readFileSync(join(t.folder, ".git/HEAD"), "utf8"),
  reflog: sh(t.folder, "reflog", "show", "main"),
  status: sh(t.folder, "status", "--porcelain", "--ignored"),
  locks: ["HEAD.lock", "index.lock", "refs/heads/main.lock"].filter((f) =>
    existsSync(join(t.folder, ".git", f)),
  ),
});
/** Syncs, expecting this blocker and nothing changed. */
async function blockedBy(kind: string): Promise<SyncProject> {
  const before = snapshot();
  const project = await t.now();
  expect(project.status).toMatchObject({ state: "blocked", blocker: { kind } });
  expect(snapshot()).toEqual(before);
  return project;
}

describe("a sync", () => {
  it("fast-forwards the branch and the folder's files, and says so", async () => {
    await t.on();
    const before = head();
    const to = t.push("second", { "a.txt": "two\n", "dir/b.txt": null, "new/c.txt": "c\n" });
    put("notes.txt", "mine, untracked\n");
    const { status } = await t.now();
    expect(status).toMatchObject({
      state: "ok",
      note: "Took in 1 commit from origin/main",
      ahead: 0,
      behind: 0,
      lastMove: { how: "fastForward", commits: 1, from: before, to },
    });
    expect([head("main"), file("a.txt"), file("new/c.txt")]).toEqual([to, "two\n", "c\n"]);
    expect(existsSync(join(t.folder, "dir/b.txt"))).toBe(false);
    expect(sh(t.folder, "status", "--porcelain")).toBe("?? notes.txt");
    expect(t.events).toContainEqual(
      expect.objectContaining({ type: "sync.moved", projectId: "p1", branch: "main", to }),
    );
  });

  it("leaves local commits alone and never pushes them", async () => {
    const mine = commit(t.folder, "mine", { "mine.txt": "m\n" });
    await t.on();
    const { status } = await t.now();
    expect(status).toMatchObject({ state: "ok", ahead: 1, behind: 0 });
    expect(status.note).toBe("Up to date with origin/main, 1 commit not on origin");
    expect(head()).toBe(mine);
    expect(sh(t.remote, "rev-parse", "main")).not.toBe(mine);
  });

  it("is blocked when both sides have new commits", async () => {
    await t.on({ rebase: false });
    commit(t.folder, "mine", { "mine.txt": "m\n" });
    t.push("theirs", { "a.txt": "two\n" });
    expect((await blockedBy("diverged")).status).toMatchObject({ ahead: 1, behind: 1 });
  });

  it.each([
    ["another branch", ["switch", "-q", "-c", "topic"]],
    ["no branch", ["switch", "-q", "--detach"]],
  ])("moves only the branch while the folder is on %s", async (_name, args) => {
    await t.on();
    sh(t.folder, ...args);
    put("a.txt", "being edited\n");
    const to = t.push("second", { "a.txt": "two\n" });
    const before = head();
    expect((await t.now()).status.state).toBe("ok");
    expect([head("main"), head(), file("a.txt")]).toEqual([to, before, "being edited\n"]);
  });

  it("doesn't let the repo's own refspecs write over the branch", async () => {
    // A mirror's: every branch of the remote's onto the local one, forced.
    sh(t.folder, "config", "remote.origin.fetch", "+refs/heads/*:refs/heads/*");
    await t.on({ rebase: false });
    const mine = commit(t.folder, "mine", { "mine.txt": "m\n" });
    sh(t.folder, "switch", "-q", "-c", "topic");
    t.push("theirs", { "a.txt": "two\n" });
    await blockedBy("diverged");
    expect(head("main")).toBe(mine);
  });
});

describe("what blocks the move", () => {
  beforeEach(() => t.on());

  it("uncommitted changes, but only when there is something to take in", async () => {
    put("a.txt", "mine\n");
    expect((await t.now()).status.state).toBe("ok");
    t.push("second", { "dir/b.txt": "two\n" });
    const { status } = await blockedBy("dirty");
    expect(status.blocker).toMatchObject({ files: ["a.txt"], count: 1 });
    sh(t.folder, "checkout", "-q", "--", "a.txt");
    expect((await t.now()).status).toMatchObject({ state: "ok", blocker: null });
  });

  it("a merge in progress", async () => {
    sh(t.folder, "switch", "-q", "-c", "topic");
    commit(t.folder, "topic", { "t.txt": "t\n" });
    sh(t.folder, "switch", "-q", "main");
    sh(t.folder, "merge", "-q", "--no-ff", "--no-commit", "topic");
    t.push("second", { "a.txt": "two\n" });
    await blockedBy("inProgress");
  });

  it("the branch checked out, or being rebased, in another work tree", async () => {
    sh(t.folder, "switch", "-q", "-c", "topic");
    commit(t.folder, "topic", { "a.txt": "topic\n" });
    const tree = join(t.root, "ticket");
    sh(t.folder, "worktree", "add", "-q", tree, "main");
    t.push("second", { "a.txt": "two\n" });
    expect((await blockedBy("elsewhere")).status.note).toContain(tree);
    commit(tree, "mine", { "a.txt": "conflicts\n" });
    expect(() => sh(tree, "rebase", "topic")).toThrow();
    sh(t.folder, "update-ref", "refs/heads/main", "main~1");
    await blockedBy("inProgress");
  });

  it("files git doesn't track where the update writes, ignored ones too", async () => {
    const mine = {
      "new.txt": "untracked",
      ".env": "ignored",
      "cache/x": "in an ignored folder where a file comes",
      "sub/.env": "ignored, where a folder comes",
      "dir/.env": "ignored, in a tracked folder a file replaces",
    };
    for (const [path, text] of Object.entries(mine)) put(path, text);
    t.push("second", {
      "new.txt": "theirs",
      ".env": "theirs",
      cache: "a file",
      "sub/.env/x": "theirs",
      "dir/b.txt": null,
      dir: "a file",
    });
    const { status } = await blockedBy("inTheWay");
    expect(status.blocker!.files).toEqual(Object.keys(mine).toSorted());
    for (const [path, text] of Object.entries(mine)) expect(file(path)).toBe(text);
  });

  it("not a file that only changes the case of its name", async () => {
    sh(t.other, "mv", "a.txt", "tmp");
    sh(t.other, "mv", "tmp", "A.txt");
    commit(t.other, "rename", {});
    sh(t.other, "push", "-q");
    expect((await t.now()).status.state).toBe("ok");
    expect(file("A.txt")).toBe("one\n");
  });

  it("another file whose name differs in case only, where the disk tells them apart", async (c) => {
    put("CASE", "");
    c.skip(existsSync(join(t.folder, "case")), "this disk ignores case");
    put("A.txt", "mine\n");
    writeFileSync(join(t.folder, ".git/info/exclude"), "A.txt\n");
    sh(t.other, "mv", "a.txt", "A.txt");
    commit(t.other, "rename", {});
    sh(t.other, "push", "-q");
    expect((await blockedBy("inTheWay")).status.blocker!.files).toEqual(["A.txt"]);
  });

  it("a branch that is only another name for one", async () => {
    sh(t.folder, "branch", "-m", "main", "trunk");
    sh(t.folder, "symbolic-ref", "refs/heads/main", "refs/heads/trunk");
    sh(t.folder, "switch", "-q", "-c", "topic");
    t.push("second", { "a.txt": "two\n" });
    expect((await blockedBy("missing")).status.note).toContain("another name for trunk");
  });

  it("not a git folder kept elsewhere", async () => {
    sh(t.folder, "init", "-q", "--separate-git-dir", join(t.root, "elsewhere.git"));
    const to = t.push("second", { "a.txt": "two\n" });
    expect((await t.now()).status.state).toBe("ok");
    expect([head("main"), file("a.txt")]).toEqual([to, "two\n"]);
  });

  it("an edit hidden from status", async () => {
    sh(t.folder, "update-index", "--assume-unchanged", "a.txt");
    put("a.txt", "my local setup\n");
    t.push("second", { "a.txt": "two\n" });
    expect((await blockedBy("inTheWay")).status.blocker!.files).toEqual(["a.txt"]);
    expect(file("a.txt")).toBe("my local setup\n");
  });

  it("a branch, remote or repo that is gone", async () => {
    sh(t.remote, "update-ref", "-d", "refs/heads/main");
    expect((await blockedBy("missing")).status.note).toBe("origin has no branch main");
    rmSync(t.remote, { recursive: true });
    await blockedBy("missing");
    sh(t.folder, "remote", "remove", "origin");
    await blockedBy("missing");
    sh(t.folder, "branch", "-m", "main", "trunk");
    expect((await t.now()).status.blocker).toMatchObject({ kind: "missing" });
  });
});

describe("a move others race", () => {
  beforeEach(() => t.on());

  it("holds off a commit and a branch switch, losing neither", async () => {
    const to = t.push("second", { "a.txt": "two\n" });
    const said: string[] = [];
    t.hooks.onSessions = (nth) => {
      // The second look is the one under the lock.
      if (nth !== 1) return;
      for (const args of [
        ["commit", "-q", "--allow-empty", "-m", "racing"],
        ["switch", "-q", "-c", "topic"],
      ]) {
        try {
          sh(t.folder, ...args);
          said.push("went through");
        } catch (error) {
          said.push(String(error).includes("lock") ? "refused" : String(error));
        }
      }
    };
    expect((await t.now()).status.state).toBe("ok");
    expect(said).toEqual(["refused", "refused"]);
    expect(head("main")).toBe(to);
    expect(sh(t.folder, "status", "--porcelain")).toBe("");
  });

  it("looks at the folder again under the lock", async () => {
    const at = head();
    t.push("second", { ".env": "theirs" });
    t.hooks.onSessions = (nth) => {
      if (nth === 1) put(".env", "KEY=mine");
    };
    expect((await t.now()).status).toMatchObject({ blocker: { kind: "inTheWay" } });
    expect([file(".env"), head("main"), snapshot().locks]).toEqual(["KEY=mine", at, []]);
  });

  it("moves nothing once the feature stops, which waits until the branch is let go", async () => {
    const at = head();
    t.push("second", { "a.txt": "two\n" });
    let locks: string[] | undefined;
    let stopped: Promise<void> | undefined;
    t.hooks.onSessions = (nth) => {
      if (nth === 1) stopped = t.stopFeature().then(() => void (locks = snapshot().locks));
    };
    await t.now().catch(() => undefined);
    await stopped;
    expect([head("main"), file("a.txt"), locks]).toEqual([at, "one\n", []]);
  });

  it("finishes a move under way when the feature stops, and tells of it", async () => {
    const begun = join(t.root, "begun");
    sh(t.folder, "config", "filter.slow.smudge", `touch '${begun}'; sleep 1; cat`);
    writeFileSync(join(t.folder, ".git/info/attributes"), "a.txt filter=slow\n");
    await t.on();
    const to = t.push("second", { "a.txt": "two\n" });
    const going = t.now().catch(() => undefined);
    await vi.waitFor(() => expect(existsSync(begun)).toBe(true), { timeout: 20_000 });
    await t.stopFeature();
    expect([head("main"), file("a.txt"), snapshot().locks]).toEqual([to, "two\n", []]);
    expect(t.events).toContainEqual(expect.objectContaining({ type: "sync.moved", to }));
    await going;
    await t.restart();
    expect((await t.projectOf()).status.lastMove).toMatchObject({ to });
  });

  it.each([
    ["switched off", () => t.call("sync.setSetting", { on: false }), 0],
    ["set anew", () => t.call("sync.setSetting", { everyMinutes: 60 }), 1],
    ["its project removed", () => t.tell({ type: "projects.removed", id: "p1" }), 0],
  ])("moves nothing once it is %s, up to the last moment", async (_name, change, timers) => {
    const at = head();
    const to = t.push("second", { "a.txt": "two\n" });
    t.hooks.onSessions = (nth) => (nth === 1 ? change() : undefined);
    await t.now();
    expect([head("main"), file("a.txt"), snapshot().locks]).toEqual([at, "one\n", []]);
    expect(t.time.timers()).toBe(timers);
    t.hooks.onSessions = undefined;
    await t.pass(0);
    // Set anew, it syncs at once with what was set.
    expect(head("main")).toBe(timers ? to : at);
  });

  it("gives way to a commit made since it compared, and tries again in a minute", async () => {
    t.push("second", { "dir/b.txt": "two\n" });
    let mine = "";
    t.hooks.onSessions = (nth) => {
      if (nth === 0) mine = commit(t.folder, "mine", { "mine.txt": "m\n" });
    };
    expect((await t.now()).status.state).toBe("busy");
    expect([head("main"), sh(t.folder, "status", "--porcelain")]).toEqual([mine, ""]);
    t.hooks.onSessions = undefined;
    await t.pass(MINUTE);
    expect((await t.projectOf()).status).toMatchObject({ state: "ok", ahead: 1, behind: 0 });
  });

  it("leaves the repo unlocked when the files take too long", async () => {
    sh(t.folder, "config", "filter.slow.smudge", "sleep 20; cat");
    writeFileSync(join(t.folder, ".git/info/attributes"), "a.txt filter=slow\n");
    await t.on();
    const at = head();
    t.push("second", { "a.txt": "two\n" });
    const usual = limits.move;
    limits.move = 500;
    try {
      expect((await t.now()).status.note).toContain("took longer than");
    } finally {
      limits.move = usual;
    }
    expect([head("main"), snapshot().locks]).toEqual([at, []]);
  });

  it("calls a lock that stays a problem, after five tries", async () => {
    t.push("second", { "a.txt": "two\n" });
    writeFileSync(join(t.folder, ".git/refs/heads/main.lock"), "");
    expect((await t.now()).status.state).toBe("busy");
    for (let i = 0; i < 4; i++) await t.pass(MINUTE);
    expect((await t.projectOf()).status).toMatchObject({ blocker: { kind: "failed" } });
  });
});

describe("a session at work in the folder", () => {
  beforeEach(async () => {
    await t.on();
    t.push("second", { "a.txt": "two\n" });
  });

  it("holds the move until it stops working", async () => {
    t.addSession({ id: "s1", title: "Fix the total" });
    const { status } = await t.now();
    expect(status).toMatchObject({ state: "waiting", behind: 1, blocker: null });
    expect(status.note).toContain("Fix the total");
    await t.sessionTo("s1", "idle");
    // At most once a minute, and not lost for it.
    await t.pass(2_000);
    expect((await t.projectOf()).status.state).toBe("waiting");
    await t.pass(MINUTE);
    expect((await t.projectOf()).status).toMatchObject({ state: "ok", behind: 0 });
  });

  it("comes soon when the session stopped while the sync was looking", async () => {
    t.addSession({ id: "s1" });
    t.hooks.onSessions = () => void setImmediate(() => void t.sessionTo("s1", "idle"));
    expect((await t.now()).status.state).toBe("waiting");
    t.hooks.onSessions = undefined;
    await t.pass(MINUTE);
    expect((await t.projectOf()).status.state).toBe("ok");
  });

  it("counts by the work tree it runs in: a folder inside, not a ticket's own", async () => {
    const tree = join(t.folder, ".claude/worktrees/T-1");
    sh(t.folder, "worktree", "add", "-q", "-b", "t-1", tree);
    t.addSession({ id: "s1", directory: tree });
    // A subagent runs where its session does, though it names no folder.
    t.addSession({ id: "s2", parentId: "s1" });
    t.addSession({ id: "s3", directory: join(t.folder, "dir") });
    expect((await t.now()).status.note).toContain("Session s3");
    t.sessions.delete("s3");
    await t.tell({ type: "sessions.removed", id: "s3" });
    await t.pass(MINUTE);
    expect((await t.projectOf()).status.state).toBe("ok");
  });
});

describe("the setting", () => {
  const set = (input: Record<string, unknown>) =>
    t.call<{ project: SyncProject }>("sync.setSetting", input);

  it("is off until set, then keeps the remote and branch it picked by name", async () => {
    expect((await t.projectOf()).setting).toMatchObject({ on: false, remote: null, branch: null });
    await expect(t.now()).rejects.toThrow(/sync is off/);
    sh(t.folder, "remote", "add", "upstream", t.remote);
    const { project } = await set({ on: true });
    expect(project.setting).toMatchObject({ remote: "upstream", branch: "main", everyMinutes: 30 });
  });

  it("picks gh's own remote and that remote's main branch, as sync.options shows", async () => {
    sh(t.folder, "remote", "add", "upstream", "https://me:s3cret@example.invalid/acme/app.git");
    sh(t.folder, "config", "remote.origin.gh-resolved", "base");
    sh(t.folder, "branch", "trunk");
    sh(t.folder, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
    const options = await t.call<Record<string, unknown>>("sync.options");
    expect(options).toMatchObject({ remote: "origin", branch: "trunk" });
    expect(options.remotes).toContainEqual({
      name: "upstream",
      url: "https://example.invalid/acme/app.git",
    });
    const { project } = await set({ on: true });
    expect(project.setting).toMatchObject({ remote: "origin", branch: "trunk" });
  });

  it("is the person's alone", async () => {
    for (const name of ["sync.setSetting", "sync.skip", "sync.investigate"]) {
      await expect(t.asAgent.call!(name, { projectId: "p1" })).rejects.toThrow(/agents can't/);
    }
  });

  it("refuses a branch or a remote the repo doesn't have", async () => {
    await expect(set({ on: true, branch: "next" })).rejects.toThrow(/no local branch next/);
    await expect(set({ on: true, remote: "fork" })).rejects.toThrow(/no remote fork/);
  });

  it("stops before it connects when the repo's connection config changed, until saved again", async () => {
    await t.on();
    const ran = join(t.root, "ran");
    sh(t.folder, "config", "core.sshCommand", `touch ${ran}; false`);
    sh(t.folder, "config", "remote.origin.url", "git@example.invalid:acme/app.git");
    await blockedBy("connection");
    expect(existsSync(ran)).toBe(false);
    sh(t.folder, "config", "remote.origin.url", t.remote);
    await blockedBy("connection");
    await set({ on: true });
    expect((await t.now()).status.state).toBe("ok");
  });

  it("shows where git connects, without a sign-in and without being fooled", async () => {
    for (const [key, value] of [
      ["remote.origin.url", "http://127.0.0.1:9?S3CRET@github.example/acme/app.git"],
      ["remote.origin.proxy", "me:p'S3CRET@proxy.example:8080"],
      ["http.proxy", "http://me:p'S3CRET@proxy.example:8080"],
    ] as const) {
      sh(t.folder, "config", key, value);
    }
    sh(t.folder, "config", "remote.more.url", "/srv/more.git");
    const read = async () =>
      (await t.call<{ connection: ConnectionLine[] }>("sync.options")).connection;
    expect(await read()).toEqual([
      {
        key: "remote.origin.url",
        value: "http://127.0.0.1:9?…@github.example/acme/app.git",
        hidden: true,
      },
      { key: "remote.origin.proxy", value: "proxy.example:8080", hidden: true },
      { key: "http.proxy", value: "http://proxy.example:8080", hidden: true },
    ]);
    // Git fetches what is missing from such a remote as well.
    sh(t.folder, "config", "remote.more.promisor", "true");
    expect(await read()).toContainEqual({
      key: "remote.more.url",
      value: "/srv/more.git",
      hidden: false,
    });
  });

  it("tells a sign-in that fails from a remote out of reach", async () => {
    sh(t.folder, "config", "remote.origin.url", "git@example.invalid:acme/app.git");
    sh(
      t.folder,
      "config",
      "core.sshCommand",
      "echo 'Permission denied (publickey).' >&2; exit 255;",
    );
    await t.on();
    expect((await blockedBy("signIn")).status.note).toContain("Permission denied (publickey).");
  });

  it("pins an approval also when the remote is in the person's own config", async () => {
    const config = join(t.root, "global");
    writeFileSync(config, `[remote "home"]\n\turl = ${t.remote}\n`);
    vi.stubEnv("GIT_CONFIG_GLOBAL", config);
    try {
      const { describe: shown, withPins } = t.ctx.verb!("sync.setSetting")!.proposable!;
      const input = { projectId: "p1", on: true, remote: "home" };
      const pinned = withPins!(input, (await shown(input, t.ctx)).fields);
      expect(pinned).toHaveProperty("expectPin", expect.any(String));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("shows an approval everything it pins, and refuses another connection than the one shown", async () => {
    const included = join(t.folder, ".git/more");
    writeFileSync(included, "[core]\n\tsshCommand = /tmp/agent.sh\n");
    sh(t.folder, "config", "include.path", included);
    sh(t.folder, "config", "http.extraHeader", "Authorization: s3cret");
    sh(t.folder, "config", "remote.origin.url", "https://me:s3cret@example.invalid/acme/app.git");
    const { describe: shown, withPins } = t.ctx.verb!("sync.setSetting")!.proposable!;
    const input = { projectId: "p1", on: true };
    const { fields } = await shown(input, t.ctx);
    expect(JSON.stringify(fields)).not.toContain("s3cret");
    expect(fields).toContainEqual(
      expect.objectContaining({
        label: "Git config core.sshcommand",
        proposed: "/tmp/agent.sh",
        kind: "command",
        widens: true,
      }),
    );
    expect(fields).toContainEqual(
      expect.objectContaining({ proposed: "https://example.invalid/acme/app.git" }),
    );
    const pinned = withPins!(input, fields) as Record<string, unknown>;
    sh(t.folder, "config", "http.proxy", "http://example.invalid");
    await expect(set(pinned)).rejects.toThrow(/changed since you saw it/);
    expect((await t.projectOf()).setting.on).toBe(false);

    // What can't be shown can still have changed, and the approval says so.
    const says = async () =>
      (await shown(input, t.ctx)).fields.filter((f) => f.label.startsWith("Hidden"));
    await set(input);
    expect(await says()).toEqual([]);
    sh(t.folder, "config", "http.extraHeader", "Authorization: another");
    expect(await says()).toMatchObject([{ widens: true }]);
  });
});

describe("when it runs", () => {
  const checked = async () => (await t.projectOf()).status.checkedAt;

  it("on its interval, every 15 minutes while blocked, and after a restart when due", async () => {
    await t.on({ everyMinutes: 60 });
    await t.now();
    const first = await checked();
    await t.pass(59 * MINUTE);
    expect(await checked()).toBe(first);
    t.push("second", { "a.txt": "two\n" });
    put("a.txt", "mine\n");
    await t.pass(MINUTE);
    expect((await t.projectOf()).status.state).toBe("blocked");
    await t.pass(15 * MINUTE);
    const again = await checked();
    expect(Date.parse(again!) - Date.parse(first!)).toBe(75 * MINUTE);
    sh(t.folder, "checkout", "-q", "--", "a.txt");
    // Blocked, it doesn't wait for its interval after a restart.
    await t.restart();
    await t.pass(10_000);
    expect((await t.projectOf()).status.state).toBe("ok");

    const last = await checked();
    await t.restart();
    await t.pass(10_000);
    expect(await checked()).toBe(last);
    await t.stopFeature();
    expect(t.time.timers()).toBe(0);
    t.time.pass(60 * MINUTE);
    await t.restart();
    await t.pass(10_000);
    expect(await checked()).not.toBe(last);
  });

  it("not once it is off or its project is gone", async () => {
    await t.on();
    await t.call("sync.setSetting", { on: false });
    expect(t.time.timers()).toBe(0);
    await t.call("sync.setSetting", { on: true });
    // Removed while the feature was off: nobody told it.
    await t.stopFeature();
    t.hooks.listed = false;
    await t.restart();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    t.time.pass(10_000);
    await vi.waitFor(() => expect(log).toHaveBeenCalled());
    log.mockRestore();
    t.hooks.listed = true;
    expect(t.time.timers()).toBe(0);
    expect((await t.projectOf()).setting.on).toBe(false);
  });

  it("again at the next time when dev-hub itself failed", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await t.on();
    t.hooks.failProjects = true;
    t.time.pass(0);
    await vi.waitFor(() => expect(log).toHaveBeenCalled());
    log.mockRestore();
    expect(await checked()).toBeNull();
    await t.pass(30 * MINUTE);
    expect(await checked()).not.toBeNull();
  });

  it("shows a remote it can't reach, and calls it a problem after a day", async () => {
    // A port nothing listens on.
    sh(t.folder, "config", "remote.origin.url", "http://127.0.0.1:9/acme.git");
    await t.call("sync.setSetting", { on: true });
    expect((await t.now()).status).toMatchObject({ state: "unreachable", blocker: null });
    await t.pass(24 * 60 * MINUTE);
    expect((await t.projectOf()).status).toMatchObject({ blocker: { kind: "unreachable" } });
  });
});
