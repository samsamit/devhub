// Files and lines of a file as context items (docs/specs/context-picker.md 4):
// an unranged file goes into a message as its `@path` (Claude Code's own
// mention); lines of a file go as a chip that the server reads at send time.

import {
  formatLineRange,
  type ContextKind,
  type ContextOption,
  type LineRange,
} from "@dev-hub/core/client";
import { FileIcon } from "lucide-react";

/** What a range reads as: `42` for one line, `10–24` (en dash) for more. */
export const rangeText = (range: LineRange) =>
  range.from === range.to ? String(range.from) : `${range.from}–${range.to}`;

/** A path as Claude Code's `@` mention: quoted when it holds a space. */
export const atPath = (path: string) => `@${/\s/.test(path) ? `"${path}"` : path}`;

/** A file in a project: picked, its `@path` goes into the text (only of a composer of that project). */
export const fileOption = (project: string, path: string): ContextOption => ({
  kind: "file",
  target: path,
  params: { project },
  title: path,
  insert: atPath(path),
});

/**
 * Lines of a file as a chip: the ranged path, and the project and, once the
 * browser has the text, a short hash `h` of the lines so the server can say if
 * they changed before the message was sent.
 */
export const lineOption = (
  project: string,
  path: string,
  range: LineRange,
  h?: string,
  projectName?: string,
): ContextOption => ({
  kind: "file",
  target: formatLineRange(path, range),
  params: h ? { project, h } : { project },
  title: `${path}:${rangeText(range)}`,
  // The pick tip names the project the lines are from.
  ...(projectName ? { detail: projectName } : {}),
});

/** The kind the picker knows lines by: their own two modes, no Recent. */
export const filesContext: ContextKind = {
  kind: "file",
  label: "Lines of a file",
  icon: FileIcon,
  // Lines are marked in a file view, not searched; a file's `@path` is the composer's own search.
  search: () => [],
  // A file chip not found in a project (or not an item at all) isn't pickable from its mention.
  fromMention: () => null,
  defaultMode: "full",
  recent: false,
  modes: [
    { mode: "full", label: "Lines", hint: "The lines' text, numbered, read when you send" },
    { mode: "link", label: "Link only", hint: "Just the link, for an agent with dev-hub tools" },
  ],
};

/** The range a projects.file view's params hold: `from` and `to`, or an older `line`. */
export function rangeOfParams(params: Record<string, string>): LineRange | undefined {
  const num = (v: string | undefined) => (v && /^\d+$/.test(v) ? Number(v) : 0);
  const from = num(params.from) || num(params.line);
  if (!from) return undefined;
  const to = num(params.to) || from;
  return { from: Math.min(from, to), to: Math.max(from, to) };
}

const rangeParams = (range?: LineRange): Record<string, string> =>
  !range
    ? {}
    : range.from === range.to
      ? { line: String(range.from) }
      : { from: String(range.from), to: String(range.to) };

/** A file's view: one line keeps `line` (saved views too), lines more than one are `from` and `to`. */
export const fileView = (project: string, path: string, range?: LineRange) => ({
  kind: "projects.file",
  params: { project, path, ...rangeParams(range) } as Record<string, string>,
});

/** The project's files with their tree, at a file when one is given. */
export const filesView = (project: string, path?: string, range?: LineRange) => ({
  kind: "projects.files",
  params: { project, ...(path ? { path, ...rangeParams(range) } : {}) } as Record<string, string>,
});
