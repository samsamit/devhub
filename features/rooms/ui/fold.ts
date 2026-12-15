// When a room message folds and what its folded form leads with
// (docs/specs/room-view.md 3).

import { plain, summaryLine } from "../summary.ts";

export const FOLD_LINES = 12;
export const FOLD_CHARS = 900;

export type Fold = {
  /** Whether the message is long enough to fold. */
  folds: boolean;
  /** Its line count, for "Show all (N lines)". */
  lines: number;
  /**
   * The summary line to lead the folded form with; null when the message's
   * own first line already says it (a heading or sentence at the top).
   */
  summary: string | null;
};

/** The message's first line as plain text: no heading, list, quote or link marks. */
const plainStart = (text: string) =>
  plain((text.trim().split("\n")[0] ?? "").replace(/^\s{0,3}#{1,6}\s+/, ""));

export function foldOf(text: string): Fold {
  const lines = text.trimEnd().split("\n").length;
  const folds = lines > FOLD_LINES || text.length > FOLD_CHARS;
  if (!folds) return { folds, lines, summary: null };
  const summary = summaryLine(text);
  const bare = summary.replace(/…$/, "");
  return { folds, lines, summary: plainStart(text).startsWith(bare) ? null : summary };
}
