// One folder of a project's tree (docs/specs/file-view.md 5), at the verb seam: what git lists and
// is really there, folders first; a nested repo and a folder outside git without what is never
// walked; links shown, not followed; nothing outside the project.

import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  createEventBus,
  createRegistry,
  createVerbContext,
  migrate,
  openDatabase,
  type VerbContext,
} from "@dev-hub/core";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import manifest from "./manifest.ts";
import { FOLDER_ENTRIES } from "./tree.ts";
import { add } from "./verbs/add.ts";

let ctx: VerbContext;
let dir: string;
let root: string;
let project: string;

const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
const write = (...rels: string[]) => {
  for (const rel of rels) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), "x");
  }
};
type Listing = { entries: { name: string; path: string; kind: string }[]; truncated: boolean };
const list = async (path?: string, fresh = false) =>
  (await ctx.call!("projects.folder", {
    id: project,
    ...(path ? { path } : {}),
    ...(fresh ? { fresh } : {}),
  })) as Listing;
const find = async (query: string) =>
  ((await ctx.call!("projects.files", { id: project, query })) as { files: object[] }).files;
const names = async (path?: string) =>
  (await list(path)).entries.map((e) => `${e.name}${e.kind === "file" ? "" : ` (${e.kind})`}`);

beforeEach(async () => {
  const db = openDatabase(":memory:");
  migrate(db, [manifest]);
  ctx = createVerbContext({ registry: createRegistry([manifest]), db, bus: createEventBus() });
  dir = realpathSync(mkdtempSync(join(tmpdir(), "dev-hub-tree-")));
  root = join(dir, "repo");
  mkdirSync(root);
  project = (await add.run({ path: root }, ctx)).project.id;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("lists what git tracks or would, folders first, and what is gone or ignored not", async () => {
  git("init");
  write(".gitignore", "b.ts", "a10.ts", "a2.ts", "gone.ts", "src/deep/x.ts", ".env", "out/y.js");
  writeFileSync(join(root, ".gitignore"), ".env\nout/\n");
  git("add", "b.ts", "gone.ts");
  rmSync(join(root, "gone.ts"));
  mkdirSync(join(root, "empty"));
  expect(await names()).toEqual(["src (dir)", ".gitignore", "a2.ts", "a10.ts", "b.ts"]);
  expect((await list("src/deep")).entries).toEqual([
    { name: "x.ts", path: "src/deep/x.ts", kind: "file" },
  ]);
});

it("lists a folder outside git without what is never walked", async () => {
  write("node_modules/x/i.js", "a.ts", "lib/node_modules/y.js", "lib/b.ts");
  expect(await names()).toEqual(["lib (dir)", "a.ts"]);
  expect(await names("lib")).toEqual(["b.ts"]);
});

it("opens a repo inside the project, which git lists as one entry", async () => {
  git("init");
  write("vendor/in/c.ts", "vendor/node_modules/d.js");
  execFileSync("git", ["init"], { cwd: join(root, "vendor"), stdio: "ignore" });
  expect(await names()).toEqual(["vendor (dir)"]);
  expect(await names("vendor")).toEqual(["in (dir)"]);
  expect(await names("vendor/in")).toEqual(["c.ts"]);
});

it("shows links: one to a file here as a file, any other as a link it doesn't follow", async () => {
  write("a.ts", "src/b.ts");
  writeFileSync(join(dir, "secret"), "x");
  symlinkSync(join(root, "a.ts"), join(root, "to-file"));
  symlinkSync(join(root, "src"), join(root, "to-folder"));
  symlinkSync(join(dir, "secret"), join(root, "to-outside"));
  expect(await names()).toEqual([
    "src (dir)",
    "a.ts",
    "to-file",
    "to-folder (link)",
    "to-outside (link)",
  ]);
  symlinkSync(dir, join(root, "up"));
  await expect(list("up")).rejects.toThrow(/outside the project/);
  await expect(list("..")).rejects.toThrow(/outside the project/);
  await expect(list("a.ts")).rejects.toThrow(/isn't a folder/);
  await expect(list(".git")).rejects.toThrow(/doesn't exist/);
});

it("cuts a folder with too many entries, and says so", async () => {
  write(...Array.from({ length: FOLDER_ENTRIES + 1 }, (_, i) => `many/f${i}`));
  const { entries, truncated } = await list("many");
  expect(entries).toHaveLength(FOLDER_ENTRIES);
  expect(truncated).toBe(true);
});

it("runs nothing a repo's own config names", async () => {
  git("init");
  write("a.ts");
  const script = join(dir, "run.sh");
  writeFileSync(script, `#!/bin/sh\ntouch "${join(dir, "ran")}"\n`);
  chmodSync(script, 0o755);
  git("config", "core.fsmonitor", script);
  expect(await names()).toEqual(["a.ts"]);
  expect(existsSync(join(dir, "ran"))).toBe(false);
});

it("says so when git can't list a repo, and doesn't show what it would ignore", async () => {
  git("init");
  write(".env", "a.ts");
  writeFileSync(join(root, ".git/index"), "broken");
  await expect(list()).rejects.toThrow(/git couldn't list/);
});

it("doesn't go through a link to a folder git hides", async () => {
  git("init");
  write("node_modules/x.js", "a.ts");
  writeFileSync(join(root, ".gitignore"), "node_modules\n");
  symlinkSync(".git", join(root, "g"));
  symlinkSync("node_modules", join(root, "nm"));
  await expect(list("g")).rejects.toThrow(/link/);
  await expect(list("nm")).rejects.toThrow(/link/);
});

it("shows names with accents however the disk spells them", async () => {
  git("init");
  const folder = "kansio\u0308";
  write(`${folder}/pa\u0308iva\u0308.ts`);
  const { entries } = await list();
  expect(entries.map((e) => e.name.normalize("NFC"))).toEqual(["kansi\u00f6"]);
  expect((await list(entries[0]!.path)).entries).toHaveLength(1);
});

it("sees a file made since when asked to read again", async () => {
  git("init");
  write("a.ts");
  expect(await names()).toEqual(["a.ts"]);
  write("b.ts");
  expect((await list("", true)).entries).toHaveLength(2);
});

it("finds a repo inside the project as a folder, and no deleted file", async () => {
  git("init");
  write("vendor/in.ts", "sub/in.ts", "vendored.ts");
  for (const repo of ["vendor", "sub"]) {
    const inner = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        cwd: join(root, repo),
        stdio: "ignore",
      });
    inner("init");
    inner("add", "-A");
    inner("commit", "-m", "x");
  }
  git("add", "sub", "vendored.ts");
  rmSync(join(root, "vendored.ts"));
  expect(await find("vendor")).toEqual([{ path: "vendor/", kind: "dir" }]);
  expect(await find("sub")).toEqual([{ path: "sub/", kind: "dir" }]);
});

it("says a project's folder is gone", async () => {
  rmSync(root, { recursive: true });
  await expect(list()).rejects.toThrow(/folder doesn't exist/);
});
