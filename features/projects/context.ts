// Lines of a project file as context (docs/specs/context-picker.md 4): the
// person marked them in a file view and attached them to a message. The server
// reads the file itself at send time, through the project's containment; the
// browser's copy is never trusted. The `h` param is a fingerprint of the lines
// as the person saw them, so a change since is said, not hidden.

import {
  linesHash,
  numberedLines,
  splitLineRange,
  splitLines,
  visible,
  type ContextProvider,
  type VerbContext,
} from "@dev-hub/core";
import { PathError, projectFile, readText } from "./paths.ts";
import type { ProjectRow } from "./project.ts";

const folderOf = (named: string | undefined, { db }: VerbContext) => {
  if (!named) return undefined;
  return db
    .prepare("SELECT name, path FROM projects_folders WHERE id = ? OR name = ? LIMIT 1")
    .get(named, named) as Pick<ProjectRow, "name" | "path"> | undefined;
};

const span = (from: number, to: number) => (from === to ? String(from) : `${from}–${to}`);
const noun = (from: number, to: number) => (from === to ? "Line" : "Lines");

export const fileContext: ContextProvider = {
  kind: "file",
  read: async ({ target, params }, _mode, ctx) => {
    const project = folderOf(params.project, ctx);
    if (!project) return null;
    const { base: path, range } = splitLineRange(target);
    let file;
    try {
      file = await readText(await projectFile(project.path, path));
    } catch (error) {
      if (error instanceof PathError || (error as NodeJS.ErrnoException).code) return null;
      throw error;
    }
    if (file.binary) return null;
    const all = splitLines(file.text);
    const from = range?.from ?? 1;
    const to = range?.to ?? all.length;
    const shown = all.slice(from - 1, to);
    const last = from + shown.length - 1;
    const where = visible(path);
    const notes: string[] = [];
    if (to > all.length) {
      const missing = Math.max(from, all.length + 1);
      notes.push(
        `The ${file.truncated ? "part read has" : "file has"} ${all.length} ${all.length === 1 ? "line" : "lines"}, so ${noun(missing, to).toLowerCase()} ${span(missing, to)} ${missing === to ? "isn't" : "aren't"} in it.`,
      );
    }
    if (range && params.h && shown.length > 0 && params.h !== linesHash(shown)) {
      notes.push(
        `These lines changed since the person picked them: this is what lines ${span(from, last)} hold now.`,
      );
    }
    const head = `${noun(from, to)} ${span(from, to)} of ${where} in project ${visible(project.name)}`;
    return {
      title: `${where}${range ? `:${span(from, to)}` : ""}`,
      text: [head, ...notes, ...(shown.length > 0 ? [numberedLines(from, shown)] : [])].join("\n"),
    };
  },
};
