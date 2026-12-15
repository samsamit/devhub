// What a proposal's card and pulls.propose share (docs/specs/pr-proposals.md 1.3, 4): where a
// line comment sits in a diff and whether it moved since. Pure and browser-safe.

import type { DiffLine, StoredComment } from "./proposal-contract.ts";

/** Lines of the diff kept before a line comment's own. */
export const CONTEXT_BEFORE = 3;
/** The most lines one line comment may cover. */
export const RANGE_MAX = 40;

/** A patch's line: its kind, its old and new numbers, and the hunk it is in. */
export type DiffRow = Omit<DiffLine, "marked"> & { hunk: number };

/** A unified diff patch's lines. */
export function diffRows(patch: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let hunk = 0;
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  for (const raw of patch.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (header) {
      oldNo = Number(header[1]);
      newNo = Number(header[2]);
      inHunk = true;
      hunk++;
      continue;
    }
    if (!inHunk || line.startsWith("\\")) continue;
    const text = line.slice(1);
    if (line[0] === "+") rows.push({ kind: "add", old: null, new: newNo++, text, hunk });
    else if (line[0] === "-") rows.push({ kind: "del", old: oldNo++, new: null, text, hunk });
    else if (line[0] === " ") rows.push({ kind: "ctx", old: oldNo++, new: newNo++, text, hunk });
  }
  return rows;
}

const numberOn = (row: DiffRow, side: "left" | "right") => (side === "right" ? row.new : row.old);

/**
 * The diff lines a comment on `start..line` of `side` sits on (every one of them, marked) and
 * up to CONTEXT_BEFORE lines before in the same hunk; null when any of those lines isn't in the patch on that
 * side, which GitHub refuses, or the range is longer than RANGE_MAX.
 */
export function contextOf(
  patch: string | null,
  side: "left" | "right",
  start: number,
  line: number,
): DiffLine[] | null {
  if (!patch || start > line || line - start + 1 > RANGE_MAX) return null;
  const rows = diffRows(patch);
  const at = (n: number) => rows.findIndex((r) => numberOn(r, side) === n);
  const indexes: number[] = [];
  for (let n = start; n <= line; n++) {
    const i = at(n);
    if (i < 0) return null;
    indexes.push(i);
  }
  let first = indexes[0]!;
  const top = Math.max(0, first - CONTEXT_BEFORE);
  while (first > top && rows[first - 1]!.hunk === rows[first]!.hunk) first--;
  const last = indexes.at(-1)!;
  const marked = new Set(indexes);
  return rows.slice(first, last + 1).map((r, k) => ({
    kind: r.kind,
    old: r.old,
    new: r.new,
    text: r.text,
    marked: marked.has(first + k),
  }));
}

/**
 * Whether a line comment's lines, or those kept before them, read otherwise in the PR's diff
 * now (`patch`, null when the file left the diff): the code under it changed or moved since
 * it was proposed. The lines before count too: a lone `}` is at many places.
 */
export function movedSince(comment: StoredComment, patch: string | null): boolean {
  const now = contextOf(patch, comment.side, comment.startLine ?? comment.line, comment.line);
  if (!now) return true;
  // A hunk may start later or earlier now: compared back from the comment's last line.
  const same = Math.max(
    Math.min(now.length, comment.context.length),
    comment.context.filter((l) => l.marked).length,
  );
  const texts = (lines: readonly DiffLine[]) =>
    lines
      .slice(-same)
      .map((l) => `${l.kind}:${l.text}`)
      .join("\n");
  return texts(now) !== texts(comment.context);
}
