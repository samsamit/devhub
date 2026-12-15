// A project's files for @-mentions: what git tracks plus untracked files it
// doesn't ignore, or a bounded walk outside git. Read-only; nothing is cached
// beyond a few seconds, so new files show up.

import { execFile } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { PathError } from "./paths.ts";

const run = promisify(execFile);

/** At most this many files are listed; a bigger project is cut (`truncated`). */
export const FILE_LIMIT = 50_000;
const CACHE_MS = 5000;
/** Never walked into outside git. */
export const SKIP = new Set([
  ".git",
  "node_modules",
  ".hg",
  ".svn",
  "dist",
  "build",
  ".next",
  ".venv",
]);

export type ProjectFile = { path: string; kind: "file" | "dir" };

/** The longest git may take to list a project. */
const GIT_MS = 20_000;

/**
 * A repo's own config (which a session may edit) runs nothing here: no fsmonitor command, no
 * hooks, and no fetch of what a partial clone left out, which runs the remote's command.
 */
const SAFE_GIT = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];

/** Whether the folder is in a git repo, by its files: a git that fails must not read as "no". */
function inRepo(folder: string): boolean {
  for (let at = folder; ; at = dirname(at)) {
    const git = join(at, ".git");
    // A worktree's or submodule's `.git` is a file; a repo's is a folder with a HEAD.
    const s = statSync(git, { throwIfNoEntry: false });
    if (s?.isFile() || (s && existsSync(join(git, "HEAD")))) return true;
    if (dirname(at) === at) return false;
  }
}

/** What git lists, or null outside git. A PathError when git can't say: what it ignores stays unshown. */
async function gitFiles(folder: string): Promise<string[] | null> {
  if (!inRepo(folder)) return null;
  try {
    const { stdout } = await run(
      "git",
      [...SAFE_GIT, "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
      {
        cwd: folder,
        env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
        maxBuffer: 64 * 1024 * 1024,
        timeout: GIT_MS,
        killSignal: "SIGKILL",
      },
    );
    return [...new Set(stdout.split("\0").filter(Boolean))];
  } catch (error) {
    const { killed, stderr, message } = error as Error & { killed?: boolean; stderr?: string };
    const why = killed ? "it took too long" : (stderr || message).trim().split("\n")[0];
    throw new PathError(`git couldn't list the project's files: ${why}`);
  }
}

/** At most this many folders are walked outside git. */
const FOLDER_LIMIT = 20_000;

async function walk(folder: string): Promise<{ files: string[]; truncated: boolean }> {
  const files: string[] = [];
  const queue = [""];
  let next = 0;
  while (next < queue.length && next < FOLDER_LIMIT && files.length < FILE_LIMIT) {
    const dir = queue[next++]!;
    let entries;
    try {
      entries = await readdir(join(folder, dir), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const path = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!SKIP.has(entry.name)) queue.push(path);
      } else if (entry.isFile()) {
        files.push(path);
      }
    }
  }
  return { files, truncated: next < queue.length };
}

/** Files plus the folders that hold them (as `dir/`), the way Claude Code offers both. */
export function withFolders(files: readonly string[]): ProjectFile[] {
  const dirs = new Set<string>();
  for (const file of files) {
    let end = file.lastIndexOf("/");
    while (end > 0) {
      const dir = file.slice(0, end);
      if (dirs.has(dir)) break;
      dirs.add(dir);
      end = dir.lastIndexOf("/");
    }
  }
  return [
    ...[...dirs].map((d) => ({ path: `${d}/`, kind: "dir" as const })),
    // A repo inside the project ends in `/`, and is among the folders.
    ...files.filter((f) => !f.endsWith("/")).map((f) => ({ path: f, kind: "file" as const })),
  ];
}

const baseName = (path: string) => {
  const trimmed = path.endsWith("/") ? path.slice(0, -1) : path;
  return trimmed.slice(trimmed.lastIndexOf("/") + 1);
};

function isSubsequence(query: string, text: string): boolean {
  let i = 0;
  for (const ch of text) if (ch === query[i]) i++;
  return i === query.length;
}

/** How well a path matches; lower is better, undefined for no match. */
function score(path: string, query: string): number | undefined {
  const lower = path.toLowerCase();
  const base = baseName(lower);
  if (base === query) return 0;
  if (base.startsWith(query)) return 1;
  if (base.includes(query)) return 2;
  if (lower.startsWith(query)) return 3;
  if (lower.includes(query)) return 4;
  if (isSubsequence(query, lower)) return 5;
  return undefined;
}

const depth = (path: string) => path.split("/").filter(Boolean).length;

/**
 * The best `limit` matches for `query` (case-insensitive: name before path,
 * then shorter paths). An empty query lists the shallowest entries first.
 */
export function rankFiles(
  entries: readonly ProjectFile[],
  query: string,
  limit: number,
): ProjectFile[] {
  const q = query.trim().toLowerCase();
  const scored: { entry: ProjectFile; score: number }[] = [];
  for (const entry of entries) {
    const s = q ? score(entry.path, q) : depth(entry.path);
    if (s !== undefined) scored.push({ entry, score: s });
  }
  scored.sort(
    (a, b) =>
      a.score - b.score ||
      a.entry.path.length - b.entry.path.length ||
      a.entry.path.localeCompare(b.entry.path),
  );
  return scored.slice(0, limit).map((s) => s.entry);
}

/**
 * Keeps each folder's answer for a few seconds, and one still on its way for as long as it takes,
 * so a slow listing is never started twice. `fresh` passes over an answer already here.
 */
function kept<T>(read: (folder: string) => Promise<T>) {
  const cache = new Map<string, { at: number; settled: boolean; value: Promise<T> }>();
  return (folder: string, fresh = false): Promise<T> => {
    const hit = cache.get(folder);
    if (hit && (!hit.settled || (!fresh && Date.now() - hit.at < CACHE_MS))) return hit.value;
    const entry = { at: Date.now(), settled: false, value: read(folder) };
    cache.set(folder, entry);
    entry.value.then(
      () => (entry.settled = true),
      () => cache.delete(folder),
    );
    return entry.value;
  };
}

/** What git lists in the project (a repo inside it is one entry), or null outside git. */
export const listGit = kept(gitFiles);
const listWalk = kept(walk);

/** The project's files (relative paths), honouring .gitignore inside git; at most FILE_LIMIT. */
export async function listFiles(folder: string): Promise<{ files: string[]; truncated: boolean }> {
  const git = await listGit(folder);
  const { files, truncated } = git ? { files: git, truncated: false } : await listWalk(folder);
  return files.length > FILE_LIMIT
    ? { files: files.slice(0, FILE_LIMIT), truncated: true }
    : { files, truncated };
}

/**
 * The matches as the disk has them: a repo inside the project, one entry to git, is a folder, and
 * a file git still lists but is deleted is left out.
 */
export async function onDisk(root: string, found: readonly ProjectFile[]): Promise<ProjectFile[]> {
  const checked = await Promise.all(
    found.map(async (f): Promise<ProjectFile | null> => {
      if (f.kind === "dir") return f;
      const s = await lstat(join(root, f.path)).catch(() => null);
      if (!s?.isDirectory()) return s && f;
      return { path: f.path.endsWith("/") ? f.path : `${f.path}/`, kind: "dir" };
    }),
  );
  return checked.filter((f) => f !== null);
}
