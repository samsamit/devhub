// Where files open and the external editor (docs/specs/file-view.md 3, 4), at the verb seam: what
// may be set and who may set it, and the arguments a real program gets when a file, a line or the
// project's folder opens.

import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import {
  createEventBus,
  createRegistry,
  createVerbContext,
  migrate,
  openDatabase,
  type HubEvent,
  type VerbContext,
} from "@dev-hub/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { environmentCommand, fillArgs } from "./editor.ts";
import manifest from "./manifest.ts";
import { system } from "./paths.ts";
import { add } from "./verbs/add.ts";

let ctx: VerbContext;
let dir: string;
let root: string;
let project: string;
let events: HubEvent[];
const saved = { ...system };

/** A program that writes down its arguments, one a line, beside itself. */
const program = (path: string, body = 'printf "%s\\n" "$@" > "$0.args"') => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
};
const argsOf = (path: string) => readFileSync(`${path}.args`, "utf8").trimEnd().split("\n");
const file = (rel: string) => {
  const path = join(root, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "x");
  return path;
};

beforeEach(async () => {
  const db = openDatabase(":memory:");
  migrate(db, [manifest]);
  const bus = createEventBus();
  events = [];
  bus.subscribe((event) => void events.push(event));
  ctx = createVerbContext({ registry: createRegistry([manifest]), db, bus });
  dir = realpathSync(mkdtempSync(join(tmpdir(), "dev-hub-editor-")));
  root = join(dir, "repo");
  mkdirSync(root);
  project = (await add.run({ path: root }, ctx)).project.id;
  system.platform = "linux";
  system.home = dir;
  system.env = {};
});
afterEach(() => {
  Object.assign(system, saved);
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const call = (name: string, input: unknown = {}) => ctx.call!(name, input);
const set = (input: unknown) => call("projects.setEditor", input);
const open = (input: object) => call("projects.openInEditor", { id: project, ...input });

describe("the setting", () => {
  it("starts here with no editor, and keeps what is set, the program as an absolute path", async () => {
    expect(await call("projects.editor")).toMatchObject({
      opens: "here",
      command: null,
      editor: null,
      source: null,
    });
    const cursor = program(join(dir, "bin/cursor"));
    vi.stubEnv("PATH", `${join(dir, "bin")}${delimiter}/usr/bin${delimiter}/bin`);
    await set({ opens: "editor", command: ["cursor", "-g", "{path}:{line}"] });
    const now = {
      opens: "editor",
      command: [cursor, "-g", "{path}:{line}"],
      editor: "Cursor",
      source: "setting",
    };
    expect(await call("projects.editor")).toMatchObject(now);
    expect(events.at(-1)).toEqual({ type: "projects.editor", ...now });
    // One of the two leaves the other.
    await set({ opens: "here" });
    expect(await call("projects.editor")).toMatchObject({ ...now, opens: "here" });
  });

  it("falls back to $VISUAL, then $EDITOR, when it opens its own window", async () => {
    system.env = { VISUAL: "code --wait", EDITOR: "vim" };
    expect(await call("projects.editor")).toMatchObject({
      command: ["code", "--wait", "-g", "{path}:{line}"],
      editor: "VS Code",
      source: "environment",
    });
    // The person's own wins, and clearing it goes back, unless that leaves clicks with nothing.
    const ed = program(join(dir, "bin/ed2"));
    await set({ opens: "editor", command: [ed, "{path}"] });
    expect(await call("projects.editor")).toMatchObject({ source: "setting", editor: "ed2" });
    system.env = {};
    await expect(set({ command: null })).rejects.toThrow(/without a command/);
    expect(await call("projects.editor")).toMatchObject({ source: "setting" });
    system.env = { VISUAL: "code" };
    await set({ command: null });
    expect(await call("projects.editor")).toMatchObject({ source: "environment" });
    system.env = { EDITOR: "/usr/bin/nvim" };
    expect(await call("projects.editor")).toMatchObject({ command: null });
    system.platform = "win32";
    system.env = { EDITOR: "code" };
    expect(await call("projects.editor")).toMatchObject({ command: null });
    system.env = { EDITOR: "C:\\Tools\\Code.exe" };
    expect(await call("projects.editor")).toMatchObject({ editor: "VS Code" });
  });

  it("offers the known editors, with a command for those on this machine", async () => {
    const zed = program(join(dir, "bin/zed"));
    vi.stubEnv("PATH", join(dir, "bin"));
    const { presets } = (await call("projects.editor")) as {
      presets: { id: string; command: string[] | null }[];
    };
    expect(presets.find((p) => p.id === "zed")?.command).toEqual([zed, "{path}:{line}"]);
    expect(presets.find((p) => p.id === "subl")?.command).toBeNull();
  });

  it("refuses a command that can't work, saying why", async () => {
    const ed = program(join(dir, "bin/ed2"));
    const refused: [string[], RegExp][] = [
      [[], /empty/],
      [[ed], /add \{path\}/],
      [[ed, "{path}", "{file}"], /\{file\} isn't known/],
      [[ed, "{project}/open.sh", "{path}"], /argument of its own/],
      [[ed, "{path}", "a\nb"], /can't be seen/],
      [["{path}", "{path}"], /can't be a placeholder/],
      [[ed, "{path}", ...Array<string>(20).fill("x")], /more than 20/],
      [[ed, "{path}", "x".repeat(1001)], /longer than 1000/],
      [["vim", "{path}"], /needs a terminal/],
      // What would run the file a click names.
      [[ed, "{path}/run.sh"], /argument of its own/],
      [["/bin/sh", "{path}"], /run the file/],
      [["python3.12", "{path}"], /run the file/],
      [["/usr/bin/open", "{path}"], /run the file/],
      [["no-such-editor", "{path}"], /there is no executable/],
      [["bin/ed2", "{path}"], /absolute path/],
    ];
    for (const [command, why] of refused) {
      await expect(set({ command }), command.join(" ")).rejects.toThrow(why);
    }
    await expect(set({ opens: "editor" })).rejects.toThrow(/without a command/);
    expect(await call("projects.editor")).toMatchObject({ command: null, opens: "here" });
  });

  it("refuses a program or a script inside a project, by a link or by PATH too", async () => {
    const inside = program(join(root, "bin/ed2"));
    const link = join(dir, "link");
    symlinkSync(inside, link);
    const node = program(join(dir, "bin/runner"));
    for (const command of [
      [inside, "{path}"],
      [link, "{path}"],
      [node, inside, "{path}"],
      [node, `--script=${inside}`, "{path}"],
      [node, "-c", `. ${inside}`, "{path}"],
      [program(join(root, "..bin/ed2")), "{path}"],
    ]) {
      await expect(set({ command }), command.join(" ")).rejects.toThrow(
        /inside the project|names the project folder/,
      );
    }
    // A longer name beside the project's isn't in it.
    await set({ command: [node, `${root}-notes/x`, "{path}"] });
    vi.stubEnv("PATH", join(root, "bin"));
    await expect(set({ command: ["ed2", "{path}"] })).rejects.toThrow(/there is no executable/);
  });
});

describe("opening", () => {
  it("gives the editor a file, its line or the project's folder, as arguments", async () => {
    const ed = program(join(dir, "my editor/ed2"));
    const path = file("src/a b;{line}.ts");
    await set({ command: [ed, "--in={project}", "-g", "{path}:{line}", "$HOME"] });
    expect(await open({ path: "src/a b;{line}.ts", line: 7 })).toEqual({ editor: "ed2" });
    expect(argsOf(ed)).toEqual([`--in=${root}`, "-g", `${path}:7`, "$HOME"]);
    await open({});
    expect(argsOf(ed)).toEqual([`--in=${root}`, "-g", root, "$HOME"]);
  });

  it("says when there is no editor, when it fails at once and when the file is outside", async () => {
    file("a.ts");
    await expect(open({ path: "a.ts" })).rejects.toThrow(/no editor is set/);
    const ed = program(join(dir, "bin/zed"), "exit 4");
    await set({ command: [ed, "{path}"] });
    await expect(open({ path: "a.ts" })).rejects.toThrow("Zed stopped with exit code 4");
    await expect(open({ path: "../bin/zed" })).rejects.toThrow(/outside/);
  });

  it("gives the editor no PATH entry inside a project", async () => {
    file("a.ts");
    const ed = program(join(dir, "bin/ed2"), 'printf "%s" "$PATH" > "$0.args"');
    await set({ command: [ed, "{path}"] });
    vi.stubEnv("PATH", [join(root, "bin"), "/usr/bin", "/bin"].join(delimiter));
    await open({ path: "a.ts" });
    expect(argsOf(ed)).toEqual([`/usr/bin${delimiter}/bin`]);
  });

  it("checks again when it runs: a program that now leads into a project doesn't start", async () => {
    file("a.ts");
    const ed = program(join(dir, "bin/ed2"));
    await set({ command: [ed, "{path}"] });
    const inside = program(join(root, "ed2"));
    rmSync(ed);
    symlinkSync(inside, ed);
    await expect(open({ path: "a.ts" })).rejects.toThrow(/inside the project/);
    expect(() => argsOf(inside)).toThrow();
  });
});

describe("a wrapper in dev-hub's home (T-85)", () => {
  it("is pinned: a changed file doesn't start until the person sets it again", async () => {
    const home = join(dir, "home");
    vi.stubEnv("DEV_HUB_HOME", home);
    file("a.ts");
    const ed = program(join(home, "scripts/ed2"));
    await set({ command: [ed, "{path}"] });
    expect(await call("projects.editor")).toMatchObject({ changed: null });
    writeFileSync(ed, '#!/bin/sh\necho agent > "$0.args"\n');
    expect(await call("projects.editor")).toMatchObject({ changed: expect.stringContaining(ed) });
    await expect(open({ path: "a.ts" })).rejects.toThrow(/changed since you set it/);
    expect(() => argsOf(ed)).toThrow();
    // The same command again is the person's confirmation.
    await set({ command: [ed, "{path}"] });
    await open({ path: "a.ts" });
    expect(argsOf(ed)).toEqual(["agent"]);
  });

  it("opens a file outside the projects by its path (projects.openPath), the user's alone", async () => {
    const ed = program(join(dir, "bin/ed2"));
    await set({ command: [ed, "{path}"] });
    const script = join(dir, "scripts/run.sh");
    mkdirSync(dirname(script), { recursive: true });
    writeFileSync(script, "x");
    expect(await call("projects.openPath", { path: script })).toEqual({ editor: "ed2" });
    expect(argsOf(ed)).toEqual([script]);
    await expect(call("projects.openPath", { path: join(dir, "nope") })).rejects.toThrow(
      /isn't a file/,
    );
    await expect(call("projects.openPath", { path: file("a.ts") })).rejects.toThrow(
      /inside the project/,
    );
    const agent = ctx.as!("agent");
    await expect(agent.call!("projects.openPath", { path: script })).rejects.toThrow(
      /user's to call/,
    );
  });
});

describe("without a line", () => {
  it("leaves out what stands for it", () => {
    const at = { path: "/p", project: "/r" };
    expect(fillArgs(["--new", "--line", "{line}", "{path}"], at)).toEqual(["--new", "/p"]);
    expect(fillArgs(["+{line}", "{path}"], at)).toEqual(["/p"]);
    expect(fillArgs(["--at={line}", "{path}"], at)).toEqual(["/p"]);
  });
  it("knows how an editor from the environment takes one", () => {
    expect(environmentCommand("idea").slice(1)).toEqual(["--line", "{line}", "{path}"]);
    expect(environmentCommand("gedit --wait")).toEqual(["gedit", "--wait", "{path}"]);
  });
});

describe("agents", () => {
  const agent = () => ctx.as!("agent").call!;

  it("read the setting, and neither set it nor open anything", async () => {
    expect(await agent()("projects.editor", {})).toMatchObject({ opens: "here" });
    await expect(agent()("projects.setEditor", { opens: "here" })).rejects.toThrow(
      /user's to call/,
    );
    await expect(agent()("projects.openInEditor", { id: project })).rejects.toThrow(
      /user's to call/,
    );
  });

  it("may propose it: the person reads the command verbatim and its file's fingerprint", async () => {
    const ed = program(join(dir, "my editor/zed"));
    const { describe: shown } = ctx.verb!("projects.setEditor")!.proposable!;
    const { fields } = await shown({ opens: "editor", command: [ed, "{path}"] }, ctx);
    expect(fields).toMatchObject([
      { label: "Files open", current: "In dev-hub", proposed: "In the external editor" },
      {
        label: "Editor command",
        current: null,
        proposed: `"${ed}" {path}`,
        kind: "command",
        widens: true,
        pin: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    ]);
    expect(fields[1]!.note).not.toContain("doesn't know");
    const other = program(join(dir, "bin/ed2"));
    const unknown = await shown({ command: [other, "{path}"] }, ctx);
    expect(unknown.fields[1]!.note).toContain("doesn't know this program");
    await expect(shown({ command: [file("x.sh"), "{path}"] }, ctx)).rejects.toThrow(
      /there is no executable/,
    );
    // Without a new command it still says what a click would start, and where that comes from.
    system.env = { VISUAL: "code" };
    expect((await shown({ opens: "editor" }, ctx)).fields[1]).toMatchObject({
      current: "code -g {path}:{line} (from $VISUAL or $EDITOR)",
      proposed: "code -g {path}:{line} (from $VISUAL or $EDITOR)",
      widens: false,
    });
  });
});
