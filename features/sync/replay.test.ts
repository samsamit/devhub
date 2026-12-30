// New commits on both sides (docs/specs/branch-sync.md 4.3), with real git in temp folders.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { commit, setup, sh, type Setup } from "./harness.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });

let t: Setup;
beforeEach(async () => {
  t = await setup();
  await t.on();
});
afterEach(() => t.end());

const log = (format: string, range = "main") =>
  sh(t.folder, "log", "--reverse", `--format=${format}`, range);
const main = () => sh(t.folder, "rev-parse", "main");

/** Syncs, expecting the blocker and the branch and folder as they were. */
async function blockedBy(kind: string) {
  const before = [main(), sh(t.folder, "status", "--porcelain")];
  const { status } = await t.now();
  expect(status).toMatchObject({ state: "blocked", blocker: { kind } });
  expect([main(), sh(t.folder, "status", "--porcelain")]).toEqual(before);
  expect(existsSync(join(t.folder, ".git/rebase-merge"))).toBe(false);
  return status;
}

it("replays the local commits on the remote's, keeping who, when and what they say", async () => {
  sh(t.folder, "config", "user.name", 'Ääkköset "Q"');
  // Its change comes from the remote as well: nothing is left of it.
  commit(t.folder, "same change", { "a.txt": "two\n" });
  commit(t.folder, "ääni\n\nbody  \n\n\n  indented", { "mine.txt": "m\n" });
  commit(t.folder, "second", { "mine.txt": "m2\n", "dir/b.txt": null });
  sh(t.folder, "commit", "-q", "--allow-empty", "-m", "empty on purpose");
  const [old, said] = [main(), log("%an|%ae|%ad|%B", "main~3..main")];
  const theirs = t.push("theirs", { "a.txt": "two\n", "more.txt": "x\n" });
  const { status } = await t.now();
  expect(status).toMatchObject({
    state: "ok",
    ahead: 3,
    behind: 0,
    lastMove: { how: "rebase", commits: 1, from: old, to: main() },
  });
  expect(sh(t.folder, "rev-parse", "main~3")).toBe(theirs);
  expect(log("%an|%ae|%ad|%B", "main~3..main")).toBe(said);
  expect(readFileSync(join(t.folder, "mine.txt"), "utf8")).toBe("m2\n");
  expect(existsSync(join(t.folder, "dir/b.txt"))).toBe(false);
  expect(sh(t.folder, "status", "--porcelain")).toBe("");
  expect(sh(t.folder, "rev-parse", "refs/dev-hub/before-sync/main")).toBe(old);
  expect(sh(t.remote, "rev-parse", "main")).toBe(theirs);
});

it("leaves out what the remote took and changed or reverted since", async () => {
  commit(t.folder, "a", { "a.txt": "two\n" });
  commit(t.folder, "b", { "dir/b.txt": "two\n" });
  t.push("a, merged there", { "a.txt": "two\n" });
  t.push("a, reverted", { "a.txt": "one\n" });
  t.push("b, merged there", { "dir/b.txt": "two\n" });
  const to = t.push("b, changed", { "dir/b.txt": "three\n" });
  expect((await t.now()).status).toMatchObject({ state: "ok", ahead: 0 });
  expect(main()).toBe(to);
});

it("names the commit and files that conflict", async () => {
  commit(t.folder, "fine", { "mine.txt": "m\n" });
  commit(t.folder, "change a", { "a.txt": "mine\n" });
  t.push("theirs", { "a.txt": "theirs\n" });
  const { blocker } = await blockedBy("conflict");
  expect(blocker).toMatchObject({ files: ["a.txt"], count: 1 });
  expect(blocker!.message).toContain('"change a"');
});

it("leaves merges, signed commits, garbled text and very many commits to the person", async () => {
  sh(t.folder, "switch", "-q", "-c", "topic");
  commit(t.folder, "topic", { "t.txt": "t\n" });
  sh(t.folder, "switch", "-q", "main");
  sh(t.folder, "merge", "-q", "--no-ff", "-m", "merge", "topic");
  t.push("theirs", { "a.txt": "two\n" });
  expect((await blockedBy("diverged")).note).toMatch(/merge commit/);

  sh(t.folder, "reset", "-q", "--hard", "main~1");
  commit(t.folder, "to sign", { "s.txt": "s\n" });
  const raw = `${sh(t.folder, "cat-file", "commit", "HEAD")}\n`;
  // With no message either: its header is all there is.
  const signed = raw.replace("\n\nto sign\n", "\ngpgsig -----BEGIN SSH SIGNATURE-----\n x\n\n");
  sh(t.folder, "reset", "-q", "--soft", t.hash(signed));
  expect((await blockedBy("diverged")).note).toMatch(/signed/);

  const latin1 = Buffer.from(raw.replace("to sign", "\xe4\xe4ni"), "latin1");
  sh(t.folder, "reset", "-q", "--soft", t.hash(latin1));
  expect((await blockedBy("diverged")).note).toMatch(/valid text/);

  const one = "commit refs/heads/main\ncommitter T <t@example.com> 1 +0000\ndata 1\nx\n";
  t.fastImport(one + "from refs/heads/main^0\n\n" + `${one}\n`.repeat(200));
  expect((await blockedBy("diverged")).note).toMatch(/more than 200/);
});

it("never brings back commits the remote dropped", async () => {
  t.push("leaked", { "key.txt": "secret\n" });
  await t.now();
  commit(t.folder, "mine", { "mine.txt": "m\n" });
  sh(t.other, "reset", "-q", "--hard", "HEAD~1");
  commit(t.other, "instead", { "a.txt": "two\n" });
  sh(t.other, "push", "-q", "--force");
  expect((await blockedBy("rewritten")).note).toContain("no longer has 1 of the commits");
  // Sync knows them too, and still does after it was blocked.
  sh(t.folder, "reflog", "expire", "--expire=now", "--all");
  await blockedBy("rewritten");
});

it.each([
  ["by the reflog", "true"],
  ["by itself where there is none", "false"],
])("remembers dropped commits past a sync with nothing to take in, %s", async (_name, reflog) => {
  sh(t.folder, "config", "core.logAllRefUpdates", reflog);
  t.push("leaked", { "key.txt": "secret\n" });
  await t.now();
  commit(t.folder, "mine", { "mine.txt": "m\n" });
  sh(t.other, "reset", "-q", "--hard", "HEAD~1");
  sh(t.other, "push", "-q", "--force");
  expect((await t.now()).status).toMatchObject({ state: "ok", ahead: 2, behind: 0 });
  t.push("instead", { "a.txt": "two\n" });
  await blockedBy("rewritten");
});
