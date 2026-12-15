// Paths on the person's own machine for live mentions (docs/specs/mentions.md
// 4, ADR 0004): what a path is, revealing it in the native file browser,
// and reading a file inside a project for the preview (the person's editor: editor-run.ts).
// Nothing here sends anything about a path anywhere: it runs on this machine.
//
// Every program runs through `system.spawn` with the path as one argument,
// never through a shell. The reveal only reveals: macOS `open -R`, Windows
// `explorer /select,`, Linux the file manager's D-Bus ShowItems, else the
// folder through `xdg-open`; never the file.

import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";

/** Why a path can't be used, for the verb to answer as an expected failure. */
export class PathError extends Error {}

/** What the verbs reach of the machine; tests replace it. */
export const system = {
  platform: process.platform as string,
  home: homedir(),
  env: process.env as Record<string, string | undefined>,
  /** Starts a program with these arguments (no shell) and resolves once it started. */
  spawn: (command: string, args: readonly string[], options: { verbatim?: boolean } = {}) =>
    new Promise<void>((resolve, reject) => {
      const child = spawn(command, args, {
        detached: true,
        stdio: "ignore",
        shell: false,
        windowsVerbatimArguments: options.verbatim === true,
      });
      child.once("error", (error) =>
        reject(new PathError(`couldn't start ${command}: ${error.message}`)),
      );
      child.once("spawn", () => {
        child.unref();
        resolve();
      });
    }),
  /**
   * Runs a program (no shell) and resolves with its exit code; a failure to
   * start rejects. One still running after 3 s resolves 0: the D-Bus call was
   * delivered and a file manager is starting cold (dbus-send ends itself on
   * its own reply timeout), so no second window opens beside it.
   */
  run: (command: string, args: readonly string[]) =>
    new Promise<number>((resolve, reject) => {
      const child = spawn(command, args, { stdio: "ignore", shell: false });
      const slow = setTimeout(() => {
        child.unref();
        resolve(0);
      }, 3000);
      child.once("error", (error) => {
        clearTimeout(slow);
        reject(error);
      });
      child.once("exit", (code) => {
        clearTimeout(slow);
        resolve(code ?? 1);
      });
    }),
};

/**
 * Folders where looking at a path can reach another machine (automount of
 * network shares), so a mention's stat would leave this one. Windows UNC and
 * device paths (`\\host\share`, `\\?\`, `\\.\`) are refused the same way.
 */
const NETWORK_ROOTS = ["/net", "/Network", "/afs", "/smb", "/nfs"];

/**
 * An absolute path on this machine from what a chat wrote: `~` is the home
 * folder; a relative path, or one that would reach another machine, is
 * refused (docs/specs/mentions.md 6: nothing about a path leaves the machine).
 */
export function absolutePath(input: string): string {
  if (input.includes("\0")) throw new PathError("a path can't hold a NUL character");
  const home = system.home;
  const expanded =
    input === "~"
      ? home
      : input.startsWith("~/") || input.startsWith("~\\")
        ? nodePath.join(home, input.slice(2))
        : input;
  const win = system.platform === "win32";
  const path = win ? nodePath.win32 : nodePath.posix;
  if (!path.isAbsolute(expanded)) throw new PathError(`"${input}" is not an absolute path`);
  if (win && /^[\\/]{2}/.test(expanded)) {
    throw new PathError("a network or device path (\\\\host\\…) isn't looked at");
  }
  const normal = path.normalize(expanded);
  const shown = win ? normal.replace(/(?<=[^:\\])\\+$/, "") : normal.replace(/(?<=.)\/+$/, "");
  if (!win && NETWORK_ROOTS.some((root) => shown === root || shown.startsWith(`${root}/`))) {
    throw new PathError(`${shown} is under a network folder, which isn't looked at`);
  }
  return shown;
}

export type PathKind = "file" | "dir" | "other";
export type PathInfo = {
  path: string;
  exists: boolean;
  kind: PathKind | null;
  size: number | null;
};

/** Whether a path exists and what it is; reads no content. */
export async function pathInfo(input: string): Promise<PathInfo> {
  const path = absolutePath(input);
  try {
    const s = await stat(path);
    const kind: PathKind = s.isFile() ? "file" : s.isDirectory() ? "dir" : "other";
    return { path, exists: true, kind, size: kind === "file" ? s.size : null };
  } catch {
    return { path, exists: false, kind: null, size: null };
  }
}

export type RevealStep = {
  command: string;
  args: string[];
  /** Windows: the arguments go as written (explorer reads its own quoting). */
  verbatim?: boolean;
  /** Runs to its end; the next step runs when it fails or can't start. */
  check?: boolean;
};

/**
 * The programs that reveal `path` (of `kind`) in this platform's file browser,
 * tried in order. On Linux and the other Unixes, the freedesktop file
 * manager's ShowItems selects the item in its folder (a folder too, as
 * `open -R` does); without one, xdg-open opens a folder (it opens what it is
 * given, so never the file: a file's parent, a folder itself).
 */
export function revealCommands(platform: string, path: string, kind: PathKind): RevealStep[] {
  if (platform === "darwin") return [{ command: "open", args: ["-R", path] }];
  // Windows paths can't hold a double quote, so quoting it here is exact.
  if (platform === "win32") {
    return [{ command: "explorer.exe", args: [`/select,"${path}"`], verbatim: true }];
  }
  // dbus-send splits an array's items on commas, so the URI encodes them too.
  const uri = pathToFileURL(path).href.replaceAll(",", "%2C");
  return [
    {
      command: "dbus-send",
      args: [
        "--session",
        "--print-reply",
        "--dest=org.freedesktop.FileManager1",
        "--type=method_call",
        "/org/freedesktop/FileManager1",
        "org.freedesktop.FileManager1.ShowItems",
        `array:string:${uri}`,
        "string:",
      ],
      check: true,
    },
    { command: "xdg-open", args: [kind === "dir" ? path : nodePath.dirname(path)] },
  ];
}

/** Reveals an existing path in the native file browser; refuses one that doesn't exist. */
export async function reveal(input: string): Promise<PathInfo> {
  const info = await pathInfo(input);
  if (!info.exists || !info.kind) throw new PathError(`${info.path} doesn't exist`);
  const steps = revealCommands(system.platform, info.path, info.kind);
  for (const [i, { command, args, verbatim, check }] of steps.entries()) {
    if (check && i < steps.length - 1) {
      // A missing program or a failed call falls through to the next way.
      if ((await system.run(command, args).catch(() => 1)) === 0) return info;
      continue;
    }
    await system.spawn(command, args, { verbatim });
    return info;
  }
  return info;
}

const inside = (root: string, path: string) =>
  path === root || path.startsWith(root.endsWith(nodePath.sep) ? root : root + nodePath.sep);

/**
 * The real path of `rel` inside the project folder `root`, or a PathError:
 * an absolute path, `..` out of it, or a symlink whose target lies outside.
 */
export async function projectFile(root: string, rel: string): Promise<string> {
  if (rel.includes("\0")) throw new PathError("a path can't hold a NUL character");
  if (nodePath.isAbsolute(rel) || nodePath.win32.isAbsolute(rel)) {
    throw new PathError("give the path relative to the project");
  }
  const joined = nodePath.resolve(root, rel);
  const realRoot = await realpath(root).catch(() => {
    throw new PathError("the project's folder doesn't exist");
  });
  if (!inside(nodePath.resolve(root), joined)) throw new PathError(`${rel} is outside the project`);
  let real: string;
  try {
    real = await realpath(joined);
  } catch {
    throw new PathError(`${rel} doesn't exist in the project`);
  }
  if (!inside(realRoot, real)) throw new PathError(`${rel} leads outside the project`);
  return real;
}

/** The most of a file the preview reads. */
export const PREVIEW_MAX = 256 * 1024;
const SNIFF = 8 * 1024;

export type FileText = { size: number; text: string; truncated: boolean; binary: boolean };

/**
 * Read-only, never following a link put there since, and not waiting: opening a pipe would
 * otherwise block one of Node's few file threads until something writes to it.
 */
const READ = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);

/**
 * Reads at most PREVIEW_MAX bytes of a file, read-only; a NUL in its first 8
 * KB makes it binary. `path` is a real path `projectFile` checked: once open,
 * it must still resolve to itself, so a folder swapped for a symlink between
 * the check and the open is refused.
 */
export async function readText(path: string): Promise<FileText> {
  const handle = await open(path, READ);
  try {
    if ((await realpath(path)) !== path) throw new PathError("the file moved while it was read");
    const s = await handle.stat();
    if (!s.isFile()) throw new PathError("not a file");
    const buffer = Buffer.alloc(Math.min(s.size, PREVIEW_MAX));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const bytes = buffer.subarray(0, bytesRead);
    if (bytes.subarray(0, SNIFF).includes(0)) {
      return { size: s.size, text: "", truncated: false, binary: true };
    }
    const truncated = s.size > bytesRead;
    const text = new TextDecoder("utf-8").decode(bytes);
    return {
      size: s.size,
      // A cut can split a character: its broken end is dropped.
      text: truncated ? text.replace(/\uFFFD+$/, "") : text,
      truncated,
      binary: false,
    };
  } finally {
    await handle.close();
  }
}
