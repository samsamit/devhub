// A session's latest git branch read straight from its transcript in a given config folder
// (pr-state.md 6.5, LOCAL-74). The SDK's getSessionInfo reads only the folder of dev-hub's own
// process (CLAUDE_CONFIG_DIR or ~/.claude); a session on a provider with a folder of its own
// keeps its transcript there, so this reads that folder the way Claude Code lays it out:
// `<folder>/projects/<project folder, each non-alphanumeric as "-">/<session id>.jsonl`.

import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { join } from "node:path";

/** How much of the transcript's end is read at a time while looking for the latest branch. */
const CHUNK = 64 * 1024;

/** Claude Code's folder name for a project path (long paths also get a hash; see `find`). */
function folderName(path: string): string {
  return path.replace(/[^a-zA-Z0-9]/g, "-");
}

/** The transcript file of `claudeSessionId` under `configDir`, or null when there is none. */
function find(configDir: string, claudeSessionId: string, dir: string): string | null {
  const projects = join(configDir, "projects");
  const file = `${claudeSessionId}.jsonl`;
  const names = new Set([folderName(dir)]);
  try {
    names.add(folderName(realpathSync.native(dir)));
  } catch {
    // The project folder is gone: its name as given is the only guess.
  }
  for (const name of names) {
    const path = join(projects, name, file);
    if (existsSync(path)) return path;
  }
  // A long path's folder name is truncated with a hash: look in every project folder.
  try {
    for (const entry of readdirSync(projects, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const path = join(projects, entry.name, file);
      if (existsSync(path)) return path;
    }
  } catch {
    // No projects folder in this config folder.
  }
  return null;
}

/** The last `gitBranch` recorded in a JSONL transcript, read from its end; "" when none is. */
function lastBranch(path: string): string {
  const fd = openSync(path, "r");
  try {
    let end = statSync(path).size;
    // Bytes of a line cut by the chunk read before; kept as bytes so a character cut in two
    // is joined whole.
    let carry = Buffer.alloc(0);
    while (end > 0) {
      const start = Math.max(0, end - CHUNK);
      const chunk = Buffer.alloc(end - start);
      readSync(fd, chunk, 0, chunk.length, start);
      let text = Buffer.concat([chunk, carry]);
      const cut = start > 0 ? text.indexOf(0x0a) : -1;
      carry = cut >= 0 ? text.subarray(0, cut) : start > 0 ? text : Buffer.alloc(0);
      text = cut >= 0 ? text.subarray(cut + 1) : start > 0 ? Buffer.alloc(0) : text;
      const lines = text.toString("utf8").split("\n");
      for (let i = lines.length - 1; i >= 0; i--) {
        const branch = branchOf(lines[i]!);
        if (branch !== undefined) return branch;
      }
      end = start;
    }
    return "";
  } finally {
    closeSync(fd);
  }
}

function branchOf(line: string): string | undefined {
  if (!line.includes('"gitBranch"')) return undefined;
  try {
    const entry = JSON.parse(line) as { gitBranch?: unknown };
    return typeof entry.gitBranch === "string" ? entry.gitBranch : undefined;
  } catch {
    return undefined; // A line being written: an older one answers.
  }
}

/**
 * The session's latest branch in `configDir`, shaped as the SDK's getSessionInfo answers:
 * undefined when the transcript isn't there, `gitBranch` unset when it records none.
 */
export async function folderSessionInfo(
  configDir: string,
  claudeSessionId: string,
  options: { dir: string },
): Promise<{ gitBranch?: string } | undefined> {
  const path = find(configDir, claudeSessionId, options.dir);
  if (!path) return undefined;
  const branch = lastBranch(path);
  return branch ? { gitBranch: branch } : {};
}
