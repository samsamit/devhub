import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { commandLineText, parseCommandLine } from "./command-line.ts";
import { cutEnv, launchProgram, projectOf } from "./commands.ts";

const PATH = process.env.PATH;
afterEach(() => {
  process.env.PATH = PATH;
});

describe("cutEnv notUnder", () => {
  it("keeps PATH whole unless asked, and drops relative and project entries when asked", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "cut-")));
    const bin = join(root, "project", "node_modules", ".bin");
    mkdirSync(bin, { recursive: true });
    mkdirSync(join(root, "tools"));
    process.env.PATH = [bin, "bin", "", join(root, "tools"), "/usr/bin"].join(delimiter);
    expect(cutEnv().PATH).toContain(bin);
    expect(cutEnv({}, { notUnder: [join(root, "project")] }).PATH).toBe(
      [join(root, "tools"), "/usr/bin"].join(delimiter),
    );
  });
});

describe("projectOf", () => {
  it("knows a path in a project by any of its names, and one only beside it apart", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "in-")));
    const root = join(dir, "repo");
    for (const name of ["repo/..x", "repo-2", "..y"])
      mkdirSync(join(dir, name), { recursive: true });
    expect(await projectOf(join(root, "..x/ed"), [root])).toBe(root);
    expect(await projectOf(join(dir, "repo-2/ed"), [root])).toBeUndefined();
    expect(await projectOf(join(dir, "..y"), [root])).toBeUndefined();
    // macOS' second name for every path; elsewhere there is none.
    const alias = `/System/Volumes/Data${root}`;
    if (existsSync(alias)) expect(await projectOf(join(alias, "ed"), [root])).toBe(root);
  });
});

describe("parseCommandLine", () => {
  it("splits at spaces and keeps quoted parts together, with no shell meaning", () => {
    expect(parseCommandLine("  code -g   {path}:{line} ")).toEqual(["code", "-g", "{path}:{line}"]);
    expect(parseCommandLine(`"/My App/ed" --x='a b'c $HOME`)).toEqual([
      "/My App/ed",
      "--x=a bc",
      "$HOME",
    ]);
    expect(parseCommandLine('C:\\Tools\\Code.exe ""')).toEqual(["C:\\Tools\\Code.exe", ""]);
    expect(parseCommandLine('code "{path}')).toBeNull();
  });

  it("reads back what commandLineText writes", () => {
    const line = ["/My App/ed", 'say "hi"', "C:\\a b\\c", "it's", "", "{path}"];
    expect(parseCommandLine(commandLineText(line[0]!, line.slice(1)))).toEqual(line);
  });
});

describe("launchProgram", () => {
  const script = (body: string) => {
    const path = join(realpathSync(mkdtempSync(join(tmpdir(), "launch-"))), "ed");
    writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return path;
  };
  const launch = (command: string) =>
    launchProgram({ command, args: [], cwd: tmpdir(), settleMs: 300 });

  it("settles for one that stays open, and says when one fails at once or can't start", async () => {
    await expect(launch(script("sleep 1"))).resolves.toBeUndefined();
    await expect(launch(script("exit 3"))).rejects.toThrow("stopped with exit code 3");
    await expect(launch("/no/such/editor")).rejects.toThrow("couldn't start: ENOENT");
  });

  it("gives it the cut environment and what a window needs, none of dev-hub's own", async () => {
    process.env.DEV_HUB_TEST_PRIVATE = "x";
    process.env.XDG_RUNTIME_DIR = "/run/me";
    const ed = script('env > "$0.env"');
    await launch(ed);
    delete process.env.DEV_HUB_TEST_PRIVATE;
    delete process.env.XDG_RUNTIME_DIR;
    const env = readFileSync(`${ed}.env`, "utf8");
    expect(env).toContain("XDG_RUNTIME_DIR=/run/me");
    expect(env).not.toContain("DEV_HUB_TEST_PRIVATE");
  });
});
