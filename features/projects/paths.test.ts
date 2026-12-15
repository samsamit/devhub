// Path and file mentions' verbs (docs/specs/mentions.md 4, ADR 0004): what a
// path is, the reveal (argv only, no shell, never the file itself), the
// read-only preview inside a project, and that each is the person's alone (the
// editor: editor.test.ts).

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEventBus,
  createRegistry,
  createVerbContext,
  migrate,
  openDatabase,
  type VerbContext,
} from "@dev-hub/core";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import manifest from "./manifest.ts";
import { PREVIEW_MAX, revealCommands, system } from "./paths.ts";
import { add } from "./verbs/add.ts";
import { pathInfo, readFile, reveal } from "./verbs/paths.ts";

let ctx: VerbContext;
let dir: string;
let project: string;
let root: string;
let spawned: { command: string; args: readonly string[]; verbatim?: boolean }[];
/** Programs run to their end (the D-Bus call); `exit` answers each. */
let ran: { command: string; args: readonly string[] }[];
let exit: (command: string) => number;
const saved = { ...system };

const write = (rel: string, data: string | Buffer, base = root) => {
  const path = join(base, rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, data);
  return path;
};

beforeEach(async () => {
  const db = openDatabase(":memory:");
  migrate(db, [manifest]);
  const registry = createRegistry([manifest]);
  ctx = createVerbContext({ registry, db, bus: createEventBus() });
  dir = realpathSync(mkdtempSync(join(tmpdir(), "dev-hub-paths-")));
  root = join(dir, "repo");
  mkdirSync(root);
  project = (await add.run({ path: root }, ctx)).project.id;
  spawned = [];
  system.spawn = async (command, args, options) => {
    spawned.push({ command, args, ...(options?.verbatim ? { verbatim: true } : {}) });
  };
  ran = [];
  exit = () => 0;
  system.run = async (command, args) => {
    ran.push({ command, args });
    return exit(command);
  };
  system.platform = "darwin";
  system.home = dir;
  system.env = {};
});

afterEach(() => Object.assign(system, saved));

const call = (name: string, input: unknown) => ctx.call!(name, input);
const asAgent = (name: string, input: unknown) => ctx.as!("agent").call!(name, input);

describe("projects.pathInfo", () => {
  it("says what a path is, with ~ as the home folder", async () => {
    write("shots/a.png", "png", dir);
    expect(await call("projects.pathInfo", { path: "~/shots" })).toEqual({
      path: join(dir, "shots"),
      exists: true,
      kind: "dir",
      size: null,
    });
    expect(await call("projects.pathInfo", { path: join(dir, "shots/a.png") })).toMatchObject({
      kind: "file",
      size: 3,
    });
    expect(await call("projects.pathInfo", { path: join(dir, "gone") })).toMatchObject({
      exists: false,
      kind: null,
    });
  });

  it("refuses a relative path", async () => {
    await expect(call("projects.pathInfo", { path: "shots" })).rejects.toThrow(/absolute/);
  });

  it("never looks at a path that could reach another machine", async () => {
    for (const path of ["/net/evil.example/x", "/Network/Servers/x", "/afs/x/y", "/net"]) {
      await expect(call("projects.pathInfo", { path }), path).rejects.toThrow(/network/);
      await expect(call("projects.reveal", { path }), path).rejects.toThrow(/network/);
    }
    system.platform = "win32";
    for (const path of [
      "//evil.example/share/x",
      "\\\\evil\\share",
      "\\\\?\\C:\\x",
      "\\\\.\\pipe\\x",
    ]) {
      await expect(call("projects.pathInfo", { path }), path).rejects.toThrow(/network or device/);
    }
    expect(spawned).toEqual([]);
  });
});

describe("projects.reveal", () => {
  it("reveals with open -R on macOS, the path as one argument", async () => {
    const path = write("My Shots/a b.png", "x", dir);
    await call("projects.reveal", { path });
    expect(spawned).toEqual([{ command: "open", args: ["-R", path] }]);
  });

  it("reveals a folder without its trailing separator", async () => {
    const folder = join(dir, "shots");
    mkdirSync(folder);
    await call("projects.reveal", { path: `${folder}/` });
    expect(spawned[0]!.args).toEqual(["-R", folder]);
  });

  it("chooses each platform's command: open -R, explorer /select, D-Bus then xdg-open", () => {
    expect(revealCommands("darwin", "/tmp/x/a.png", "file")).toEqual([
      { command: "open", args: ["-R", "/tmp/x/a.png"] },
    ]);
    expect(revealCommands("win32", "C:\\a b\\c.txt", "file")).toEqual([
      { command: "explorer.exe", args: ['/select,"C:\\a b\\c.txt"'], verbatim: true },
    ]);
    expect(revealCommands("linux", "/tmp/x/a,b c.png", "file")).toEqual([
      {
        command: "dbus-send",
        args: [
          "--session",
          "--print-reply",
          "--dest=org.freedesktop.FileManager1",
          "--type=method_call",
          "/org/freedesktop/FileManager1",
          "org.freedesktop.FileManager1.ShowItems",
          "array:string:file:///tmp/x/a%2Cb%20c.png",
          "string:",
        ],
        check: true,
      },
      { command: "xdg-open", args: ["/tmp/x"] },
    ]);
    // A folder falls back to opening itself; FreeBSD and the rest go the Linux way.
    expect(revealCommands("freebsd", "/tmp/x", "dir").at(-1)).toEqual({
      command: "xdg-open",
      args: ["/tmp/x"],
    });
  });

  it("on Linux, selects through the file manager's D-Bus call when it answers", async () => {
    system.platform = "linux";
    const path = write("a.png", "x", dir);
    await call("projects.reveal", { path });
    expect(ran.map((r) => r.command)).toEqual(["dbus-send"]);
    expect(ran[0]!.args).toContain(`array:string:file://${path}`);
    expect(spawned).toEqual([]);
  });

  it("on Linux, opens the parent folder with xdg-open when D-Bus fails or is missing", async () => {
    system.platform = "linux";
    const path = write("a.png", "x", dir);
    exit = () => 1;
    await call("projects.reveal", { path });
    expect(spawned).toEqual([{ command: "xdg-open", args: [dir] }]);
    spawned = [];
    system.run = async () => {
      throw new Error("spawn dbus-send ENOENT");
    };
    await call("projects.reveal", { path });
    expect(spawned).toEqual([{ command: "xdg-open", args: [dir] }]);
  });

  it("runs a checked step to its end: its exit code, and a missing program rejects", async () => {
    expect(await saved.run(process.execPath, ["-e", "process.exit(0)"])).toBe(0);
    expect(await saved.run(process.execPath, ["-e", "process.exit(3)"])).toBe(3);
    await expect(saved.run("dev-hub-no-such-program", [])).rejects.toThrow();
  });

  it("refuses a path that doesn't exist, running nothing", async () => {
    await expect(call("projects.reveal", { path: join(dir, "nope") })).rejects.toThrow(
      /doesn't exist/,
    );
    expect(spawned).toEqual([]);
  });

  it("passes shell syntax through as a plain argument", async () => {
    const path = write("$(touch pwned); `x`.txt", "x", dir);
    await call("projects.reveal", { path });
    expect(spawned[0]!.args).toEqual(["-R", path]);
  });
});

describe("projects.readFile", () => {
  it("reads a file inside the project, read-only", async () => {
    write("src/a.ts", "export const a = 1;\n");
    expect(await call("projects.readFile", { id: project, path: "src/a.ts" })).toEqual({
      path: "src/a.ts",
      absolute: join(root, "src/a.ts"),
      size: 20,
      text: "export const a = 1;\n",
      truncated: false,
      binary: false,
    });
  });

  it("refuses paths outside the project", async () => {
    write("secret.txt", "s", dir);
    symlinkSync(join(dir, "secret.txt"), join(root, "link.txt"));
    for (const path of ["../secret.txt", join(dir, "secret.txt"), "link.txt", "src/../../x"]) {
      await expect(call("projects.readFile", { id: project, path }), path).rejects.toThrow(
        /outside|relative/,
      );
    }
  });

  it("says a file is binary, and cuts a long one", async () => {
    write("img.bin", Buffer.from([1, 2, 0, 3]));
    expect(await call("projects.readFile", { id: project, path: "img.bin" })).toMatchObject({
      binary: true,
      text: "",
    });
    write("big.txt", "a".repeat(PREVIEW_MAX + 10));
    const big = (await call("projects.readFile", { id: project, path: "big.txt" })) as {
      text: string;
      truncated: boolean;
    };
    expect(big.truncated).toBe(true);
    expect(big.text).toHaveLength(PREVIEW_MAX);
  });

  it("reads through a project folder that is itself a symlink", async () => {
    const link = join(dir, "repo-link");
    symlinkSync(root, link);
    // projects.add stores the real folder; an older row may hold a link.
    ctx.db
      .prepare("INSERT INTO projects_folders (id, name, path, added_at) VALUES (?, ?, ?, ?)")
      .run("linked", "repo-link", link, new Date().toISOString());
    write("src/b.ts", "b");
    expect(await call("projects.readFile", { id: "linked", path: "src/b.ts" })).toMatchObject({
      absolute: join(root, "src/b.ts"),
      text: "b",
    });
  });

  it("drops a character the cut splits", async () => {
    write("wide.txt", `${"a".repeat(PREVIEW_MAX - 1)}é and more`);
    const read = (await call("projects.readFile", { id: project, path: "wide.txt" })) as {
      text: string;
    };
    expect(read.text).toBe("a".repeat(PREVIEW_MAX - 1));
  });

  it("refuses a file that isn't there", async () => {
    await expect(call("projects.readFile", { id: project, path: "nope.ts" })).rejects.toThrow(
      /doesn't exist/,
    );
  });

  it.skipIf(process.platform === "win32")(
    "refuses a pipe at once, not waiting for it",
    async () => {
      execFileSync("mkfifo", [join(root, "pipe")]);
      await expect(call("projects.readFile", { id: project, path: "pipe" })).rejects.toThrow(
        /not a file/,
      );
    },
  );
});

describe("who may call them", () => {
  it("are the person's alone: core refuses agents, and nothing runs", async () => {
    for (const verb of [pathInfo, reveal, readFile]) {
      expect(verb.agents, verb.name).toBe(false);
    }
    const path = write("a.png", "x", dir);
    await expect(asAgent("projects.reveal", { path })).rejects.toThrow(/user's to call/);
    await expect(asAgent("projects.pathInfo", { path })).rejects.toThrow(/user's to call/);
    await expect(asAgent("projects.readFile", { id: project, path: "a" })).rejects.toThrow(
      /user's to call/,
    );
    expect(spawned).toEqual([]);
  });
});
