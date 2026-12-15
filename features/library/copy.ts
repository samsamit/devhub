// A skill or agent read whole for copying between the common library, a
// project's personal library and the project's .claude (board layer 4:
// "copying it into a project is a file copy"). Every file is read before
// anything is written, through links only when they stay inside the place the
// item lives in.

import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import { VerbFailure } from "@dev-hub/core";

export type ItemKind = "skill" | "agent";

/** One file of an item: its path inside the item's folder, bytes and permission bits. */
export type ItemFile = { rel: string; bytes: Buffer; mode: number };

/** The most an item may hold to be copied: files and bytes, all of them. */
export const MAX_FILES = 500;
export const MAX_BYTES = 20 * 1024 * 1024;

const inside = (root: string, path: string) => path === root || path.startsWith(root + sep);

/** Where the item lives in a place (a plugin folder or a .claude folder): a skill's folder, or an agent's file. */
export const itemPath = (place: string, kind: ItemKind, name: string) =>
  kind === "skill" ? join(place, "skills", name) : join(place, "agents", `${name}.md`);

/**
 * The item's files in `place` (called `label` in refusals), refused when it
 * is missing, too big, or reaches outside the place through a link (the copy
 * would carry files from elsewhere along). A skill lists SKILL.md first, then
 * the rest by path; an agent is its one file (rel "").
 */
export async function readItem(
  place: string,
  kind: ItemKind,
  name: string,
  label = "the library",
): Promise<ItemFile[]> {
  const root = await realpath(place).catch(() => place);
  const at = itemPath(place, kind, name);
  try {
    await lstat(at);
  } catch {
    throw new VerbFailure(`${label} has no ${kind} named ${name}`);
  }
  const files: ItemFile[] = [];
  let bytes = 0;
  const seen = new Set<string>();

  const add = async (path: string, rel: string) => {
    const real = await realpath(path).catch(() => null);
    if (!real) throw new VerbFailure(`${path} is a broken link; fix it in ${label} first`);
    if (!inside(root, real)) {
      throw new VerbFailure(`${path} links outside ${label}, so it isn't copied`);
    }
    const info = await stat(real);
    if (info.isDirectory()) {
      if (kind === "agent") throw new VerbFailure(`${path} is a folder, not an agent file`);
      if (seen.has(real)) throw new VerbFailure(`${path} links back into a folder already copied`);
      seen.add(real);
      for (const entry of (await readdir(real)).sort()) {
        await add(join(path, entry), rel ? join(rel, entry) : entry);
      }
      return;
    }
    if (!info.isFile()) return;
    bytes += info.size;
    if (files.length >= MAX_FILES || bytes > MAX_BYTES) {
      throw new VerbFailure(
        `${at} holds more than ${MAX_FILES} files or ${MAX_BYTES / 1024 / 1024} MB; ` +
          "copy it by hand",
      );
    }
    files.push({ rel, bytes: await readFile(real), mode: info.mode & 0o777 });
  };

  await add(at, "");
  if (kind === "agent") return files;
  const main = files.findIndex((f) => f.rel === "SKILL.md");
  if (main < 0) throw new VerbFailure(`${at} has no SKILL.md, so it isn't a skill to copy`);
  return [files[main]!, ...files.filter((_, i) => i !== main)];
}
