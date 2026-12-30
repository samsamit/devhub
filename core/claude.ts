// The person's own Claude Code (D6): which `claude` dev-hub runs and its version.
// The one place that looks for it, so nothing runs another one, such as the copy
// the Agent SDK bundles. A provider may name a program of its own instead
// (docs/specs/providers.md 2).

import { execFile, spawnSync } from "node:child_process";
import {
  accessSync,
  closeSync,
  constants,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join, sep } from "node:path";
import { VerbFailure } from "./verbs.ts";

type Env = Record<string, string | undefined>;

const LOGIN_WAIT_MS = 3_000;
const LOGIN_AGAIN_MS = 30_000;
const MARK = "__dev_hub_path__";
const VERSION_WAIT_MS = 5_000;

function runs(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** The first `claude` on `PATH`. pnpm puts node_modules/.bin first: a package's isn't the person's. */
const claudeOn = (PATH: string | null | undefined): string | undefined =>
  (PATH ?? "")
    .split(delimiter)
    .filter((dir) => isAbsolute(dir) && !dir.includes(`${sep}node_modules${sep}.bin`))
    .map((dir) => join(dir, "claude"))
    .find(runs);

let login: { path: string | null; at: number } | undefined;
/**
 * PATH as the person's login shell sets it, for a dev-hub started outside a terminal. Asked only
 * when dev-hub's own PATH has no `claude`, and at most every LOGIN_AGAIN_MS: an installer may have
 * added a folder since.
 */
function readLoginPath(): string | null {
  if (login && Date.now() - login.at < LOGIN_AGAIN_MS) return login.path;
  // Into a file, not a pipe: a start-up file's own children would hold a pipe open past the timeout.
  const dir = mkdtempSync(join(tmpdir(), "dev-hub-path-"));
  const file = join(dir, "path");
  let path: string | null = null;
  try {
    const out = openSync(file, "w");
    try {
      // Marked, since a shell's start-up files may print too.
      spawnSync(process.env.SHELL || "/bin/sh", ["-lic", `printf '${MARK}%s${MARK}' "$PATH"`], {
        timeout: LOGIN_WAIT_MS,
        killSignal: "SIGKILL",
        stdio: ["ignore", out, "ignore"],
      });
    } finally {
      closeSync(out);
    }
    path = readFileSync(file, "utf8").split(MARK)[1] ?? null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  login = { path, at: Date.now() };
  return path;
}

/**
 * The `claude` the person runs in a terminal: DEV_HUB_CLAUDE_PATH, else the first on PATH, else
 * the first on their login shell's PATH. Looked up each time, so an install or a move needs no
 * restart. A VerbFailure when there is none: dev-hub never runs another one in its place.
 */
export function findClaude(
  env: Env = process.env,
  readLogin: () => string | null = readLoginPath,
): string {
  const chosen = env.DEV_HUB_CLAUDE_PATH;
  if (chosen) {
    if (runs(chosen)) return chosen;
    throw new VerbFailure(
      `DEV_HUB_CLAUDE_PATH names ${chosen}, which isn't a program dev-hub can run`,
    );
  }
  const found = claudeOn(env.PATH) ?? claudeOn(readLogin());
  if (found) return found;
  throw new VerbFailure(
    "Claude Code (`claude`) is not on PATH: install Claude Code, or set DEV_HUB_CLAUDE_PATH to it",
  );
}

/**
 * The version `claude` at `path` is now, or null when it doesn't say. Asked of the program, not
 * read from its file: behind a wrapper script or a version manager the file stays the same
 * through an update. `cwd`: where it would run, since a version manager may pick by folder.
 */
export function claudeVersion(
  path: string,
  env: Env = process.env,
  cwd?: string,
): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      path,
      ["--version"],
      { env, cwd, timeout: VERSION_WAIT_MS, encoding: "utf8" },
      (error, stdout) =>
        resolve(error ? null : (/(\d+\.\d+\.\d+\S*) \(Claude Code\)/.exec(stdout)?.[1] ?? null)),
    );
  });
}
