// One folder of a project's files, for the files view's tree (docs/specs/file-view.md 5). The disk
// says what is there and git what belongs: an entry shows when git lists it (tracked, or untracked
// and not ignored) or lists something in it. Outside git, and in a repo inside the project, every
// entry but those never walked into. A link is shown, and followed only to a file in the project.

import { readdir, realpath, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { listGit, SKIP } from "./files.ts";
import { PathError, projectFile } from "./paths.ts";

/** At most this many entries of a folder are listed; the name filter finds the rest. */
export const FOLDER_ENTRIES = 1000;

export type TreeEntry = {
  name: string;
  /** Relative to the project, `/` between folders. */
  path: string;
  kind: "file" | "dir" | "link";
};

/** One spelling of accents: git and a Mac's disk may each use another. */
const spelled = (name: string) => name.normalize("NFC");

/** What git lists directly in `folder` (its names), or null when git doesn't say what is in it. */
async function listed(
  root: string,
  folder: string,
  fresh: boolean,
): Promise<ReadonlySet<string> | null> {
  const files = await listGit(root, fresh);
  if (!files) return null;
  const prefix = folder && `${folder}/`;
  const names = new Set<string>();
  for (const each of files) {
    const file = spelled(each);
    // A repo inside this one is a single entry: `vendor/` untracked, `vendor` a submodule.
    const nested = file.endsWith("/") ? file : `${file}/`;
    if (folder && prefix.startsWith(nested)) return null;
    if (!file.startsWith(prefix)) continue;
    const rest = file.slice(prefix.length);
    const end = rest.indexOf("/");
    names.add(end === -1 ? rest : rest.slice(0, end));
  }
  return names;
}

const byName = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

/** The folder's entries, folders first, by name. A PathError for a path that isn't a folder of the project. */
export async function listFolder(
  root: string,
  folder: string,
  fresh = false,
): Promise<{ entries: TreeEntry[]; truncated: boolean }> {
  const real = await projectFile(root, folder || ".");
  const at = relative(root, join(root, folder)).split(sep).join("/");
  // Any case: a Mac's disk takes `.GIT` for `.git`.
  if (at.toLowerCase().split("/").includes(".git"))
    throw new PathError(`${folder} doesn't exist in the project's files`);
  // Through a link, git's list says nothing of what is there: `.git` or an ignored folder may be.
  const realAt = relative(await realpath(root), real)
    .split(sep)
    .join("/");
  if (spelled(realAt) !== spelled(at)) {
    throw new PathError(`${folder} goes through a link, which isn't followed`);
  }
  if (!(await stat(real)).isDirectory()) throw new PathError(`${folder} isn't a folder`);
  const [found, names] = await Promise.all([
    readdir(real, { withFileTypes: true }),
    listed(root, spelled(at), fresh),
  ]);
  const belongs = found.filter((e) =>
    names
      ? names.has(spelled(e.name))
      : !(SKIP.has(e.name) && e.isDirectory()) && e.name !== ".git",
  );
  const entries = await Promise.all(
    belongs.map(async (e): Promise<TreeEntry | null> => {
      const path = at ? `${at}/${e.name}` : e.name;
      if (e.isDirectory()) return { name: e.name, path, kind: "dir" };
      if (e.isFile()) return { name: e.name, path, kind: "file" };
      if (!e.isSymbolicLink()) return null;
      const target = await projectFile(root, path)
        .then((file) => stat(file))
        .catch(() => null);
      return { name: e.name, path, kind: target?.isFile() ? "file" : "link" };
    }),
  );
  const sorted = entries
    .filter((e) => e !== null)
    .sort(
      (a, b) =>
        Number(b.kind === "dir") - Number(a.kind === "dir") || byName.compare(a.name, b.name),
    );
  return {
    entries: sorted.slice(0, FOLDER_ENTRIES),
    truncated: sorted.length > FOLDER_ENTRIES,
  };
}
