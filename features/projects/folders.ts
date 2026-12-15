// Listing a folder's subfolders, for the add-project folder browser
// (projects.browse). Pure over a path module and a few file-system calls, so
// tests run the POSIX and the Windows rules alike (path.posix, path.win32)
// on any machine. Node's fs, path and os only: no native dependency, so a
// folder hidden only by its Windows attribute (AppData) still shows. Every
// call is async so a slow network folder doesn't stall the server.

import { access, readdir, realpath, stat } from "node:fs/promises";
import type { PlatformPath } from "node:path";

/** At most this many subfolders are listed; `truncated` says when more were left out. */
export const FOLDER_LIMIT = 2000;

export type FolderEntry = {
  name: string;
  path: string;
  hidden: boolean;
  /** Has a `.git` (a repo or a worktree). */
  git: boolean;
  /** Already in dev-hub's project list. */
  project: boolean;
};

export type FolderListing = {
  /** The folder listed, absolute; "" is the list of drives (Windows only). */
  path: string;
  /** The folder above, "" for the drives, or null at the top. */
  parent: string | null;
  /** The way down to it from the top, ending with the folder itself, for a breadcrumb. */
  crumbs: { name: string; path: string }[];
  folders: FolderEntry[];
  truncated: boolean;
  /** Why the folder's contents couldn't be read (no permission, a read error); `folders` is then empty. */
  unreadable?: string;
};

type Entry = { name: string; isDirectory(): boolean; isSymbolicLink(): boolean };

/** The few file-system calls a listing needs; `nodeFs` is the real one. */
export type FolderFs = {
  /** Rejects as fs.readdir does (ENOENT, ENOTDIR, EACCES, EPERM, …). */
  readdir(dir: string): Promise<Entry[]>;
  /** Follows links; false when the path is missing or unreadable. */
  isDirectory(path: string): Promise<boolean>;
  exists(path: string): Promise<boolean>;
  /** The real path, or the path itself when it can't be resolved. */
  realpath(path: string): Promise<string>;
};

export const nodeFs: FolderFs = {
  readdir: (dir) => readdir(dir, { withFileTypes: true }),
  isDirectory: (path) =>
    stat(path).then(
      (s) => s.isDirectory(),
      () => false,
    ),
  exists: (path) =>
    access(path).then(
      () => true,
      () => false,
    ),
  realpath: (path) => realpath(path).catch(() => path),
};

export type BrowseOptions = {
  path: PlatformPath;
  fs: FolderFs;
  home: string;
  /** Project folders (as stored: real paths), for marking them. */
  projects: ReadonlySet<string>;
  showHidden?: boolean;
  /**
   * Folders whose insides aren't checked for a `.git`: on macOS, looking into
   * Desktop, Documents or Downloads can raise a permission prompt before the
   * person opened them.
   */
  noPeek?: ReadonlySet<string>;
};

/** Thrown for a path the caller gave that can't be listed; the verb turns it into a VerbFailure. */
export class FolderError extends Error {}

const isWindows = (p: PlatformPath) => p.sep === "\\";

/**
 * The absolute folder a typed path means: "" or undefined is home, `~` and
 * `~/…` expand, a bare drive (`C:`) is its root; "" stays "" on Windows (the
 * drives). Throws FolderError for a relative path.
 */
export function resolveTarget(input: string | undefined, opts: BrowseOptions): string {
  const p = opts.path;
  const trimmed = (input ?? "").trim();
  if (input === undefined || trimmed === "~") return opts.home;
  if (trimmed === "") return isWindows(p) ? "" : opts.home;
  let expanded = trimmed;
  // `~\` only on Windows: elsewhere a backslash is part of a name.
  if (trimmed.startsWith("~/") || (isWindows(p) && trimmed.startsWith("~\\"))) {
    expanded = p.join(opts.home, trimmed.slice(2));
  }
  if (isWindows(p) && /^[a-zA-Z]:$/.test(expanded)) expanded += "\\";
  if (!p.isAbsolute(expanded) || (isWindows(p) && /^[\\/](?![\\/])/.test(expanded))) {
    // On Windows "\foo" is absolute to Node but means "on the current drive".
    throw new FolderError(
      `"${trimmed}" is not an absolute path; give the full path or start with ~`,
    );
  }
  return p.resolve(expanded);
}

/** The folder above `dir`: "" (the drives) above a Windows drive root, null at the top. */
export function parentOf(dir: string, p: PlatformPath): string | null {
  if (dir === "") return null;
  const up = p.dirname(dir);
  if (up !== dir) return up;
  // A drive root ("C:\") has the drives above it; a UNC share root has nothing.
  return isWindows(p) && /^[a-zA-Z]:\\$/.test(dir) ? "" : null;
}

/** Its name in a breadcrumb: the last part, a drive ("C:"), a share, "/" or "Drives". */
function crumbName(dir: string, p: PlatformPath): string {
  if (dir === "") return "Drives";
  if (p.parse(dir).root !== dir) return p.basename(dir);
  return dir.replace(/[\\/]+$/, "") || dir;
}

/** `dir` and the folders above it, top first. */
export function crumbsOf(dir: string, p: PlatformPath): { name: string; path: string }[] {
  const crumbs = [];
  for (let at: string | null = dir; at !== null; at = parentOf(at, p)) {
    crumbs.unshift({ name: crumbName(at, p), path: at });
  }
  return crumbs;
}

const hiddenName = (name: string, windows: boolean) =>
  name.startsWith(".") ||
  (windows && (name.startsWith("$") || name === "System Volume Information"));

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });

/** Whether `path` is a project; Windows paths compare without case. */
function projectCheck(opts: BrowseOptions): (path: string) => boolean {
  if (!isWindows(opts.path)) return (path) => opts.projects.has(path);
  const lower = new Set([...opts.projects].map((p) => p.toLowerCase()));
  return (path) => lower.has(path.toLowerCase());
}

async function drives(opts: BrowseOptions): Promise<FolderListing> {
  const isProject = projectCheck(opts);
  const roots = Array.from({ length: 26 }, (_, i) => `${String.fromCharCode(65 + i)}:\\`);
  const present = await Promise.all(roots.map((root) => opts.fs.exists(root)));
  const folders = roots
    .filter((_, i) => present[i])
    .map((root) => ({
      name: root.slice(0, 2),
      path: root,
      hidden: false,
      git: false,
      project: isProject(root),
    }));
  return { path: "", parent: null, crumbs: crumbsOf("", opts.path), folders, truncated: false };
}

const code = (e: unknown) => (e as { code?: string }).code;

/** Lists the subfolders of the folder `input` means (home by default). */
export async function browseFolders(
  input: string | undefined,
  opts: BrowseOptions,
): Promise<FolderListing> {
  const p = opts.path;
  const windows = isWindows(p);
  const dir = resolveTarget(input, opts);
  if (dir === "") return await drives(opts);
  const parent = parentOf(dir, p);
  const crumbs = crumbsOf(dir, p);

  let entries: Entry[];
  try {
    entries = await opts.fs.readdir(dir);
  } catch (e) {
    const why = code(e);
    if (why === "ENOTDIR") throw new FolderError(`${dir} is not a folder`);
    if (why === "ENOENT") throw new FolderError(`there is no folder at ${dir}`);
    const unreadable =
      why === "EACCES" || why === "EPERM"
        ? `dev-hub isn't allowed to read ${dir}`
        : `dev-hub couldn't read ${dir}${why ? ` (${why})` : ""}`;
    return { path: dir, parent, crumbs, folders: [], truncated: false, unreadable };
  }

  const isProject = projectCheck(opts);
  const real = await opts.fs.realpath(dir);
  const shown = entries.filter((e) => opts.showHidden || !hiddenName(e.name, windows));
  const linkedDirs = await Promise.all(
    shown.map(async (e) =>
      !e.isDirectory() && e.isSymbolicLink() ? opts.fs.isDirectory(p.join(dir, e.name)) : false,
    ),
  );
  const candidates = shown.filter((e, i) => e.isDirectory() || linkedDirs[i]).sort(byName);
  const truncated = candidates.length > FOLDER_LIMIT;
  const folders = await Promise.all(
    candidates.slice(0, FOLDER_LIMIT).map(async (e): Promise<FolderEntry> => {
      const path = p.join(dir, e.name);
      const [git, target] = await Promise.all([
        opts.noPeek?.has(path) ? false : opts.fs.exists(p.join(path, ".git")),
        // A link's own target may be the project.
        e.isSymbolicLink() ? opts.fs.realpath(path) : p.join(real, e.name),
      ]);
      return {
        name: e.name,
        path,
        hidden: hiddenName(e.name, windows),
        git,
        project: isProject(path) || isProject(target),
      };
    }),
  );
  return { path: dir, parent, crumbs, folders, truncated };
}
