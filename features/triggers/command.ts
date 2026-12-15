// A script action's command (spec 6, ADR 0014): kept outside every project folder, so an agent that
// can write a project can't write what the trigger runs, and pinned by a hash of the executable and
// every file named in the arguments. Checked when the person sets it and again every time a run
// begins.

import { CommandError, commandFiles, commandLineText, devHubHome } from "@dev-hub/core";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import type { Pin } from "./contract.ts";
import { sha } from "./hash.ts";

/** What a pin leaves out, said whenever a command is set (and in the editor). */
export const WARNINGS = [
  "Imports aren't pinned: only the executable and the files named in the arguments are. What a " +
    "script imports or loads can change after you approve it.",
  "A named file must not change by itself: pass an output folder, not a file the script writes, " +
    "or the pin will show it as changed.",
  "Don't put secrets in arguments: agents can read them.",
  "Text a shell or interpreter runs from an argument (sh -c '...') isn't checked: name a script file instead.",
];

/** A file's hash, read as a stream; a CommandError when it can't be read. */
async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  try {
    for await (const chunk of createReadStream(path)) hash.update(chunk);
  } catch {
    throw new CommandError(`${path} can't be read`);
  }
  return hash.digest("hex");
}

/** The folder a trigger's scripts run in: dev-hub's own, never a project's. */
export const workDir = (triggerId: string) => join(devHubHome(), "triggers", triggerId);

/**
 * Pins a command: an absolute, executable file, kept with everything it names outside every
 * project folder in `folders` (core's `commandFiles`), each file by its hash. A CommandError says
 * what is wrong.
 */
export async function pinOf(
  command: string,
  args: readonly string[],
  folders: readonly string[],
  cwd: string,
): Promise<Pin> {
  const files = await commandFiles(command, args, folders, cwd);
  const pinned = await Promise.all(
    files.map(async (path) => ({ path, sha: await hashFile(path) })),
  );
  return {
    command,
    args: [...args],
    files: pinned,
    fingerprint: sha(JSON.stringify([commandLineText(command, args), pinned])),
  };
}

/** Why a pin no longer holds, naming the files that differ, or undefined. */
export async function pinProblem(
  pin: Pin,
  folders: readonly string[],
  cwd: string,
): Promise<string | undefined> {
  let now: Pin;
  try {
    now = await pinOf(pin.command, pin.args, folders, cwd);
  } catch (error) {
    if (error instanceof CommandError) return error.message;
    throw error;
  }
  if (now.fingerprint === pin.fingerprint) return undefined;
  const was = new Map(pin.files.map((f) => [f.path, f.sha]));
  const paths = [
    ...now.files.filter((f) => was.get(f.path) !== f.sha).map((f) => f.path),
    ...pin.files.filter((f) => !now.files.some((n) => n.path === f.path)).map((f) => f.path),
  ];
  return `${paths.join(", ") || "the command"} changed since you pinned it: read it before confirming`;
}
