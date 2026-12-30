// The person's own commands (connectors.md 9.2, workspaces.md 3.3): an
// executable file and its arguments, spawned without a shell, in a cut
// environment, killed (its whole process group) after a time limit or too much
// output, and pinned by the hash of its file. Features that run a command the
// person set (Custom connectors, custom workspaces) run it here, so the rules
// are kept in one place. One kind isn't pinned: a program the person's own click
// starts and that stays open, their editor (`launchProgram`, docs/specs/file-view.md 3);
// what it names is kept outside the projects each time instead (`commandFiles`).

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, open, readFile, realpath, stat } from "node:fs/promises";
import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const COMMAND_TIMEOUT_MS = 30_000;
export const COMMAND_MAX_BYTES = 8 * 1024 * 1024;
/** The only variables of dev-hub's environment a command gets. */
export const KEPT_ENV = ["PATH", "HOME", "LANG", "TMPDIR"] as const;

/** Why a command gave no answer: it couldn't start, took too long or said too much. */
export class CommandError extends Error {}

/**
 * The process groups of the commands running now and the signal that ends each; killed when dev-hub
 * exits, so none outlives it.
 */
const running = new Map<number, "SIGKILL" | "SIGTERM">();
let hooked = false;
const killAll = () => {
  for (const [pid, signal] of running) {
    try {
      process.kill(-pid, signal);
    } catch {
      // Gone already.
    }
  }
};

export type CommandRun = {
  command: string;
  args: readonly string[];
  cwd: string;
  /** Added to the cut environment (names like DEV_HUB_CONNECTION). */
  env?: Record<string, string>;
  /** Written to standard input, then closed. */
  stdin?: string;
  timeoutMs?: number;
  maxBytes?: number;
  /**
   * For a command that cleans up when asked to end (git removes its lock files): it gets SIGTERM and
   * this long before SIGKILL; when dev-hub exits, SIGTERM only.
   */
  graceMs?: number;
  /** Folders whose programs the command must not find: PATH entries under them (or relative) are dropped. */
  notUnder?: readonly string[];
};

export type CommandResult = { code: number | null; stdout: string; stderr: string };

/** Whether `path` is `root` or lies in it, both written as they really are. */
const within = (path: string, root: string) => {
  const rel = relative(root, path);
  return rel === "" || !(rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel));
};

/** `path` with its links followed, as far as it exists. */
const realSync = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    const up = dirname(resolve(path));
    return up === resolve(path) ? up : join(realSync(up), basename(path));
  }
};

/** A folder or file as itself, whatever it is called: its device and number. */
const identity = (path: string): string | null => {
  const s = statSync(path, { throwIfNoEntry: false, bigint: true });
  return s ? `${s.dev}:${s.ino}` : null;
};

/**
 * The folder of `folders` that `path` lies in, links followed, or undefined. By its name, and by
 * the folders above it being that very folder: macOS has a second name for every path
 * (`/System/Volumes/Data/…`), and a disk may ignore case.
 */
function folderOf(path: string, folders: readonly string[]): string | undefined {
  if (folders.length === 0) return undefined;
  const at = realSync(path);
  const above = new Set<string>();
  for (let dir = at; ; dir = dirname(dir)) {
    const id = safely(() => identity(dir));
    if (id) above.add(id);
    if (dirname(dir) === dir) break;
  }
  return folders.map(realSync).find((root) => {
    const id = safely(() => identity(root));
    return within(at, root) || (id !== null && above.has(id));
  });
}

const safely = <T>(read: () => T): T | null => {
  try {
    return read();
  } catch {
    return null;
  }
};

/** The environment a command gets: PATH, HOME, LANG and TMPDIR of dev-hub's, and `extra`. */
export function cutEnv(
  extra: Record<string, string> = {},
  options: { notUnder?: readonly string[] } = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of KEPT_ENV) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  if (options.notUnder && env.PATH !== undefined) {
    // A folder of a project (an agent can write there) must not put its program before the pinned one.
    const { notUnder } = options;
    env.PATH = env.PATH.split(delimiter)
      .filter((dir) => isAbsolute(dir) && !folderOf(dir, notUnder))
      .join(delimiter);
  }
  return { ...env, ...extra };
}

/** Runs the command to its end; a CommandError when it can't start, times out or says too much. */
export function runPersonCommand(run: CommandRun): Promise<CommandResult> {
  const timeoutMs = run.timeoutMs ?? COMMAND_TIMEOUT_MS;
  const maxBytes = run.maxBytes ?? COMMAND_MAX_BYTES;
  return new Promise((resolve, reject) => {
    const child = spawn(run.command, [...run.args], {
      cwd: run.cwd,
      env: cutEnv(run.env, { notUnder: run.notUnder }),
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    if (child.pid) running.set(child.pid, run.graceMs ? "SIGTERM" : "SIGKILL");
    if (!hooked) {
      hooked = true;
      process.once("exit", killAll);
    }
    const out: Buffer[] = [];
    let size = 0;
    let err = "";
    let why: string | null = null;
    let last: ReturnType<typeof setTimeout> | undefined;
    const signal = (name: "SIGKILL" | "SIGTERM") => {
      try {
        if (child.pid) process.kill(-child.pid, name);
      } catch {
        child.kill(name);
      }
    };
    const kill = (reason: string) => {
      why ??= reason;
      if (!run.graceMs) return signal("SIGKILL");
      if (last) return;
      signal("SIGTERM");
      last = setTimeout(() => signal("SIGKILL"), run.graceMs);
    };
    const timer = setTimeout(
      () => kill(`the command took longer than ${timeoutMs / 1000} seconds`),
      timeoutMs,
    );
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) kill(`the command's answer was larger than ${sizeText(maxBytes)}`);
      else out.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (err.length < 4_000) err += chunk.toString("utf8");
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (child.pid) running.delete(child.pid);
      reject(new CommandError(`the command can't be run: ${error.code ?? error.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      clearTimeout(last);
      if (child.pid) running.delete(child.pid);
      if (why) return reject(new CommandError(why));
      resolve({ code, stdout: Buffer.concat(out).toString("utf8"), stderr: err });
    });
    child.stdin.on("error", () => {
      // The command didn't read its input; its answer still counts.
    });
    child.stdin.end(run.stdin ?? "");
  });
}

const sizeText = (bytes: number) =>
  bytes >= 1 << 20 ? `${Math.round(bytes / (1 << 20))} MB` : `${bytes} bytes`;

/** The first line of standard error with text in it, or "". */
export const firstLine = (text: string): string =>
  text
    .split("\n")
    .find((l) => l.trim() !== "")
    ?.trim() ?? "";

/**
 * The pin of a command: the SHA-256 of its file and of every absolute argument
 * that names a script (`node /x/run.mjs`), not the data it reads. Throws a
 * CommandError when the file can't be read.
 */
export async function fingerprintCommand(
  command: string,
  args: readonly string[],
): Promise<string> {
  const hash = createHash("sha256");
  try {
    hash.update(await readFile(command));
  } catch {
    throw new CommandError(`the command ${command} can't be read`);
  }
  for (const arg of args.filter((a) => isAbsolute(a))) {
    const s = await stat(arg).catch(() => null);
    const script = /\.(m?js|cjs|ts|py|sh|rb|pl)$/i.test(arg) || (s?.mode ?? 0) & 0o111;
    if (s?.isFile() && script) hash.update(arg).update(await readFile(arg));
  }
  return hash.digest("hex");
}

/**
 * A command as the person wrote it, as an absolute executable file: a path is
 * kept, a bare name (`pnpm`) is looked up on dev-hub's PATH. A CommandError
 * when there is no such executable. PATH entries under `notUnder` are passed over.
 */
export async function resolveCommand(
  command: string,
  options: { notUnder?: readonly string[] } = {},
): Promise<string> {
  const name = command.trim();
  if (name === "") throw new CommandError("the command is empty");
  const candidates = isAbsolute(name)
    ? [name]
    : name.includes("/")
      ? []
      : (cutEnv({}, options).PATH ?? "")
          .split(delimiter)
          .filter(Boolean)
          .map((dir) => join(dir, name));
  for (const path of candidates) {
    const s = await stat(path).catch(() => null);
    if (!s?.isFile()) continue;
    try {
      await access(path, constants.X_OK);
      return path;
    } catch {
      // Not executable; the next one may be.
    }
  }
  throw new CommandError(
    name.includes("/") && !isAbsolute(name)
      ? `the command ${name} must be an absolute path or a name on PATH`
      : `there is no executable ${name}`,
  );
}

const real = (path: string) => realpath(path).catch(() => resolve(path));

/** The project folder `path` (as it really is) lies in, or undefined. */
export const projectOf = async (
  path: string,
  folders: readonly string[],
): Promise<string | undefined> => folderOf(path, folders);

/** The project folder whose path is written anywhere in `text` (`-c ". /repo/x.sh"`), or undefined. */
const folderNamedIn = (text: string, folders: readonly string[]) =>
  folders.find((folder) =>
    [folder, realSync(folder)].some((name) => {
      for (let i = text.indexOf(name); i !== -1; i = text.indexOf(name, i + 1)) {
        // The folder itself or something in it, not a longer name beside it.
        if (!/^[\w-]/.test(text.slice(i + name.length))) return true;
      }
      return false;
    }),
  );

/** Up to what a shebang line names: its interpreter and the words after it. */
async function shebang(file: string): Promise<string[]> {
  const head = Buffer.alloc(256);
  const fd = await open(file, "r").catch(() => null);
  if (!fd) return [];
  try {
    await fd.read(head, 0, 256, 0);
  } finally {
    await fd.close();
  }
  const text = head.toString("latin1");
  return text.startsWith("#!") ? text.slice(2).split("\n")[0]!.trim().split(/\s+/) : [];
}

/**
 * The files a command names, really (links followed), each once; a CommandError when one of them
 * lies in a project folder of `folders`, where an agent could write it. Those are the command (an
 * absolute, executable file), its shebang interpreter (`env`'s program is looked up on the PATH
 * a command gets) and what an argument names: the argument, the text after an `=`, and the tail
 * after a `-X` flag; a relative one is taken from `cwd`, where the command runs, and `~/` from
 * the home folder. An argument may not write a project folder's path anywhere else in it either. `cwd` itself must be outside the projects too.
 */
export async function commandFiles(
  command: string,
  args: readonly string[],
  folders: readonly string[],
  cwd: string,
): Promise<string[]> {
  if (!isAbsolute(command)) throw new CommandError("the command must be an absolute path");
  const keepOut = async (path: string) => {
    const root = await projectOf(path, folders);
    if (root) {
      throw new CommandError(
        `${path} is inside the project folder ${root}: keep it outside every project`,
      );
    }
  };
  await keepOut(cwd);
  const files = new Set<string>();
  /** A path the command names: kept out of the projects, and listed when it is a file. */
  const name = async (text: string) => {
    if (text === "") return;
    const path = await real(
      text === "~" || text.startsWith("~/") ? join(homedir(), text.slice(1)) : resolve(cwd, text),
    );
    await keepOut(path);
    if ((await stat(path).catch(() => null))?.isFile()) files.add(path);
  };
  const exe = await real(await resolveCommand(command));
  await keepOut(exe);
  files.add(exe);
  const [interpreter, ...rest] = await shebang(exe);
  if (interpreter) {
    await name(interpreter);
    for (const word of rest) if (isAbsolute(word) || word.startsWith("~/")) await name(word);
    if (basename(interpreter) === "env") {
      // `env [-S] [NAME=value] program`: the program is found on the PATH a command runs with.
      const program = rest.find((w) => !w.startsWith("-") && !w.includes("="));
      if (program && !program.includes("/")) {
        for (const dir of (cutEnv({}, { notUnder: folders }).PATH ?? "").split(delimiter)) {
          const found = join(dir, program);
          if ((await stat(found).catch(() => null))?.isFile()) {
            await name(found);
            break;
          }
        }
      }
    }
  }
  for (const arg of args) {
    const eq = arg.indexOf("=");
    await name(arg);
    if (eq > 0) await name(arg.slice(eq + 1));
    if (/^-[^-]/.test(arg)) await name(arg.slice(2));
    // Anywhere else in it, as in `sh -c ". /repo/x.sh"`.
    const written = folderNamedIn(arg, folders);
    if (written) {
      throw new CommandError(
        `the argument ${arg} names the project folder ${written}: keep what a command uses outside every project`,
      );
    }
  }
  return [...files];
}

/** What a program with a window needs besides KEPT_ENV: who and where the person is, and the display. */
const WINDOW_ENV =
  /^(USER|LOGNAME|SHELL|SSH_AUTH_SOCK|DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|XDG_\w+|DBUS_SESSION_BUS_ADDRESS|LC_\w+|SystemRoot|SystemDrive|windir|APPDATA|LOCALAPPDATA|USERPROFILE|HOMEDRIVE|HOMEPATH|ProgramData|ProgramFiles(\(x86\))?|PATHEXT|TEMP|TMP)$/i;

/** How long a program that was started may still fail before it counts as open. */
export const LAUNCH_SETTLE_MS = 2000;

/**
 * Starts a program that stays open (the person's editor): no shell, its own process group, left
 * running when dev-hub ends. Resolves when it exits well or is still there after `settleMs`; a
 * CommandError when it can't start or exits with an error before that.
 */
export function launchProgram(run: {
  command: string;
  args: readonly string[];
  cwd: string;
  /** Folders whose programs it must not find (see CommandRun). */
  notUnder?: readonly string[];
  settleMs?: number;
}): Promise<void> {
  const extra = Object.fromEntries(
    Object.entries(process.env).filter(
      (e): e is [string, string] => e[1] !== undefined && WINDOW_ENV.test(e[0]),
    ),
  );
  return new Promise((done, fail) => {
    const child = spawn(run.command, [...run.args], {
      cwd: run.cwd,
      env: cutEnv(extra, { notUnder: run.notUnder }),
      detached: true,
      stdio: "ignore",
      shell: false,
    });
    const settled = setTimeout(done, run.settleMs ?? LAUNCH_SETTLE_MS);
    child.once("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(settled);
      fail(new CommandError(`couldn't start: ${error.code ?? error.message}`));
    });
    child.once("exit", (code, signal) => {
      clearTimeout(settled);
      if (code === 0) done();
      else fail(new CommandError(`stopped with ${signal ?? `exit code ${code}`}`));
    });
    child.unref();
  });
}

/** A line of arguments split at spaces, as the person typed it: no shell, no quoting. */
export const splitArgs = (line: string): string[] => line.split(/\s+/).filter((a) => a !== "");

export { commandLineText } from "./command-line.ts";
