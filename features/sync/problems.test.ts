// A sync's problem (docs/specs/branch-sync.md 6): one per project, asked once, and the session that
// may look first.

import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { commit, MINUTE, setup, sh, type Setup } from "./harness.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });

let t: Setup;
beforeEach(async () => {
  t = await setup();
});
afterEach(() => t.end());

const problem = async () => (await t.projectOf()).problem;
const skip = async () => t.call("sync.skip", { key: (await problem())!.key });
let changes = 0;
/** Both sides change one file. */
const conflict = (path = "a.txt") => {
  commit(t.folder, `mine in ${path}`, { [path]: "mine\n" });
  t.push(`theirs in ${path}`, { [path]: `theirs ${++changes}\n` });
};
const dirty = () => writeFileSync(join(t.folder, "a.txt"), "mine\n");
const clean = () => sh(t.folder, "checkout", "-q", "--", "a.txt");

describe("ask", () => {
  beforeEach(() => t.on());

  it("asks about a conflict at once, and keeps quiet once skipped until it is another one", async () => {
    conflict();
    await t.now();
    expect(await problem()).toMatchObject({ kind: "conflict", state: "asking", files: ["a.txt"] });
    expect(t.starts).toEqual([]);
    await skip();
    // More commits on either side are the same conflict.
    commit(t.folder, "more of mine", { "mine.txt": "m\n" });
    t.push("more of theirs", { "new.txt": "n\n" });
    await t.now();
    expect(await problem()).toMatchObject({ state: "skipped" });

    sh(t.folder, "reset", "-q", "--hard", "main~2");
    conflict("dir/b.txt");
    await t.now();
    expect(await problem()).toMatchObject({ state: "asking", files: ["dir/b.txt"] });
  });

  it("stays quiet about what was skipped when something else came and went", async () => {
    const mine = join(t.folder, "new.txt");
    writeFileSync(mine, "mine\n");
    t.push("a file in the way", { "new.txt": "theirs\n" });
    await t.now();
    await skip();
    dirty();
    await t.now();
    // Someone at work gets the 15 minutes after a skip too.
    expect(await problem()).toMatchObject({ kind: "inTheWay", state: "skipped" });
    await t.pass(15 * MINUTE);
    expect(await problem()).toMatchObject({ kind: "dirty", state: "asking" });
    clean();
    await t.now();
    expect(await problem()).toMatchObject({ kind: "inTheWay", state: "skipped" });
  });

  it("gives uncommitted changes 15 minutes, then asks once whichever files they are", async () => {
    t.push("second", { "a.txt": "two\n" });
    dirty();
    await t.now();
    expect(await problem()).toBeNull();
    await t.pass(15 * MINUTE);
    const opened = await problem();
    expect(opened).toMatchObject({ kind: "dirty", state: "asking" });
    await skip();
    writeFileSync(join(t.folder, "dir/b.txt"), "mine too\n");
    await t.now();
    expect(await problem()).toMatchObject({ state: "skipped", count: 2 });
    await expect(t.call("sync.skip", { key: "another" })).rejects.toThrow(/something else/);
    await t.call("sync.setSetting", { on: false });
    expect(await problem()).toBeNull();
  });

  it("starts a session when the person says so, and asks again when it left the problem", async () => {
    conflict();
    await t.now();
    const { key } = (await problem())!;
    await skip();
    await t.call("sync.investigate", { key });
    expect(await problem()).toMatchObject({ state: "looking", session: "job1" });
    await expect(t.call("sync.investigate", { key })).rejects.toThrow(/already/);
    // Its end is enough, though this sync can't tell what is in the way now.
    t.push("more", { "new.txt": "n\n" });
    writeFileSync(join(t.folder, ".git/refs/remotes/origin/main.lock"), "");
    await t.sessionTo("job1", "idle");
    await t.pass(MINUTE);
    expect(await t.projectOf()).toMatchObject({
      status: { state: "busy" },
      problem: { state: "asking", session: "job1" },
    });
  });
});

describe("agent", () => {
  beforeEach(() => t.on({ onProblem: "agent" }));

  it("starts one session, in the default mode, with what was found as data", async () => {
    conflict('a "b"\n```.txt');
    await t.now();
    expect(await problem()).toMatchObject({ state: "looking", session: "job1" });
    expect(t.starts).toHaveLength(1);
    expect(t.starts[0]).toMatchObject({ projectId: "p1", permissionMode: "default" });
    const [, data] = /^```json\n(.*?)\n```$/ms.exec(String(t.starts[0]!.prompt))!;
    expect(JSON.parse(data!)).toMatchObject({ branch: "main", files: ['a "b"\\u{a}```.txt'] });
    // It changed what blocks the sync: still the one problem, and no second session.
    sh(t.folder, "reset", "-q", "--hard", "main~1");
    conflict("dir/b.txt");
    await t.sessionTo("job1", "idle");
    await t.pass(MINUTE);
    expect(await problem()).toMatchObject({ state: "asking", files: ["dir/b.txt"] });
    await skip();
    await t.now();
    expect(t.starts).toHaveLength(1);
    // Another one than the person skipped is a new problem, with a session of its own.
    sh(t.folder, "reset", "-q", "--hard", "main~1");
    conflict("c.txt");
    await t.now();
    expect(await problem()).toMatchObject({ state: "looking", session: "job2" });
    // Back at what was skipped while that session works: skipped again once it stops.
    sh(t.folder, "reset", "-q", "--hard", "main~1");
    conflict("dir/b.txt");
    t.sessions.set("job2", { ...t.sessions.get("job2")!, directory: t.root });
    await t.now();
    expect(await problem()).toMatchObject({ state: "looking", files: ["dir/b.txt"] });
    await t.sessionTo("job2", "idle");
    await t.pass(MINUTE);
    expect(await problem()).toMatchObject({ state: "skipped" });
  });

  it("asks instead after three in a day, when none can start, and for what only the person can fix", async () => {
    const mine = join(t.folder, "new.txt");
    writeFileSync(mine, "mine\n");
    t.push("a file in the way", { "new.txt": "theirs\n" });
    await t.now();
    for (let i = 2; i <= 4; i++) {
      t.sessions.clear();
      // The setting saved anew is no new day.
      await t.call("sync.setSetting", { on: false });
      await t.on();
      await t.now();
    }
    expect(t.starts).toHaveLength(3);
    expect(await problem()).toMatchObject({ state: "asking", session: null });
    expect((await problem())!.note).toContain("3 sessions");

    rmSync(mine);
    await t.pass(24 * 60 * MINUTE);
    t.hooks.failStart = "no claude";
    conflict();
    await t.now();
    expect(await problem()).toMatchObject({ state: "asking", session: null });
    expect((await problem())!.note).toContain("no claude");

    t.hooks.failStart = "";
    sh(t.folder, "config", "core.sshCommand", "other");
    await t.now();
    expect(await problem()).toMatchObject({ kind: "connection", state: "asking" });
    expect(t.starts).toHaveLength(3);
    // Accepted: not asked again, whatever the next sync finds.
    await t.on();
    expect(await problem()).toBeNull();
  });

  it("keeps no problem once sync is off, though a session was being started for it", async () => {
    conflict();
    t.hooks.onStart = () => t.call("sync.setSetting", { on: false });
    await t.now();
    expect(t.starts).toHaveLength(1);
    expect(await problem()).toBeNull();
    expect(t.time.timers()).toBe(0);
  });

  it("starts one session while a sync and the person both want one", async () => {
    conflict();
    let click: Promise<unknown> | undefined;
    t.hooks.onStart = async () => {
      const { key, state } = (await problem())!;
      expect(state).toBe("looking");
      click = t.call("sync.investigate", { key }).catch((error: Error) => error.message);
      await click;
    };
    await t.now();
    expect(await click).toMatch(/already/);
    expect(t.starts).toHaveLength(1);
    // A sync went through while it still works: it is the one to look at the next problem too.
    sh(t.folder, "reset", "-q", "--hard", "main~1");
    t.addSession({ id: "job1", directory: t.root });
    await t.now();
    expect(await problem()).toBeNull();
    conflict("dir/b.txt");
    await t.now();
    expect(await problem()).toMatchObject({ state: "looking", session: "job1" });
    expect(t.starts).toHaveLength(1);
  });

  it("waits out a session that is at work in the folder, its own too", async () => {
    t.push("second", { "a.txt": "two\n" });
    dirty();
    await t.now();
    await t.pass(15 * MINUTE);
    expect(await problem()).toMatchObject({ state: "looking", session: "job1" });
    expect(await t.now()).toMatchObject({
      status: { state: "waiting" },
      problem: { state: "looking", session: "job1" },
    });
    clean();
    await t.sessionTo("job1", "idle");
    await t.pass(MINUTE);
    expect(await t.projectOf()).toMatchObject({ problem: null, status: { state: "ok" } });
  });
});
