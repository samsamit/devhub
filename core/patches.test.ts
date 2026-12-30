// Which commits another line of work has already, with real git in a temp folder.

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { takenCommits } from "./patches.ts";

let dir: string;
const git = (args: string[], input?: string) =>
  execFileSync("git", args, { cwd: dir, encoding: "utf8", ...(input ? { input } : {}) });
const commit = (text: string, message = "x") => {
  writeFileSync(join(dir, "a.py"), text);
  git(["add", "."]);
  git(["-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "-m", message]);
};
/** Makes the two branches of these contents, one commit each, and counts own's taken ones. */
const taken = async (theirs: string[], own: string[]) => {
  for (const [name, texts] of [
    ["theirs", theirs],
    ["own", own],
  ] as const) {
    git(["switch", "-q", "-C", name, "start"]);
    for (const text of texts) commit(text, name);
  }
  const r = await takenCommits(async (args, input) => ({ ok: true, out: git(args, input) }), {
    theirs: "refs/heads/theirs",
    own: "refs/heads/own",
  });
  return [r!.taken.size, r!.commits.length];
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dh-patches-"));
  git(["init", "-q", "-b", "start"]);
  commit("a\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("finds a change the others have, also one they changed since", async () => {
  expect(await taken(["a\nb\n", "a\nc\n"], ["a\nb\n", "a\nb\nd\n"])).toEqual([1, 2]);
});

it("tells the same lines added at another place apart", async () => {
  const block = "jobs:\n  steps:\n  - test\n";
  commit(`${block}${"x\n".repeat(9)}${block}`);
  const [first, last] = [
    `${block}  - lint\n${"x\n".repeat(9)}${block}`,
    `${block}${"x\n".repeat(9)}${block}  - lint\n`,
  ];
  expect(await taken([first], [first])).toEqual([1, 1]);
  expect(await taken([first], [last])).toEqual([0, 1]);
});

it("tells changes apart that differ in whitespace only", async () => {
  expect(await taken(["if x:\n  b\nc\n"], ["if x:\n  b\n  c\n"])).toEqual([0, 1]);
});

it("counts one of theirs for one of ours", async () => {
  expect(await taken(["a\nb\n", "a\n"], ["a\nb\n", "a\n", "a\nb\n"])).toEqual([2, 3]);
});
