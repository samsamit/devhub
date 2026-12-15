// Contrast for a resolved appearance (docs/specs/appearance.md 5, WCAG 2.2):
// every pair that carries text or a focus indicator, in both modes. The
// person may save with failing pairs; an agent's change is refused when it
// makes a pair fail that passed before, or a failing pair worse (`newlyFailing`):
// some of the defaults (GitHub's dark comment colour) fail already, and a
// change that leaves them as they were is fine.

import { MODES, type Mode } from "./catalogue.ts";
import { contrast, parseColour } from "./colour.ts";
import type { Resolved } from "./derive.ts";

export type Pair = { fg: string; bg: string; min: number };

const TONES = ["success", "warning", "danger", "info", "waiting", "neutral"] as const;
const CODE = [
  "code-foreground",
  "code-keyword",
  "code-string",
  "code-string-expression",
  "code-comment",
  "code-function",
  "code-constant",
  "code-parameter",
  "code-punctuation",
  "code-link",
  "code-inserted",
  "code-deleted",
  "code-changed",
];

export const PAIRS: readonly Pair[] = [
  ...[
    ["foreground", "background"],
    ["card-foreground", "card"],
    ["popover-foreground", "popover"],
    ["primary-foreground", "primary"],
    ["secondary-foreground", "secondary"],
    ["accent-foreground", "accent"],
    ["muted-foreground", "background"],
    ["muted-foreground", "muted"],
    ["muted-foreground", "card"],
    ["sidebar-foreground", "sidebar"],
    ["sidebar-primary-foreground", "sidebar-primary"],
    ["sidebar-accent-foreground", "sidebar-accent"],
    ["diff-added-foreground", "diff-added"],
    ["diff-removed-foreground", "diff-removed"],
    ["selection-foreground", "selection"],
    ...TONES.flatMap((t) => [
      [`status-${t}`, "background"],
      [`status-${t}`, "card"],
      [`status-${t}`, `status-${t}-soft`],
    ]),
    // Code blocks sit on the background.
    ...CODE.map((c) => [c, "background"]),
  ].map(([fg, bg]) => ({ fg: fg!, bg: bg!, min: 4.5 })),
  // A focus ring is a non-text indicator: 3:1.
  { fg: "ring", bg: "background", min: 3 },
];

export type PairResult = Pair & { mode: Mode; ratio: number; passes: boolean };

/** Every pair in both modes whose colours are set (a browser default isn't measured). */
export function contrastReport(resolved: Resolved): PairResult[] {
  const out: PairResult[] = [];
  for (const mode of MODES) {
    const values = resolved[mode].values;
    const background = parseColour(values.background!)!;
    for (const pair of PAIRS) {
      // Selected text keeps the page's text colour until its own is set.
      const fg = values[pair.fg] ?? (pair.fg === "selection-foreground" ? values.foreground : null);
      const bg = values[pair.bg];
      if (!fg || !bg) continue;
      const ratio = contrast(parseColour(fg)!, parseColour(bg)!, background);
      const rounded = Math.round(ratio * 100) / 100;
      out.push({ ...pair, mode, ratio: rounded, passes: ratio >= pair.min });
    }
  }
  return out;
}

const key = (p: PairResult) => `${p.mode}:${p.fg}:${p.bg}`;

/** How much worse a pair that failed already may get before it counts. */
const SLACK = 0.1;

/** Pairs failing in `after` that passed in `before`, or fail clearly worse than they did. */
export function newlyFailing(before: PairResult[], after: PairResult[]): PairResult[] {
  const was = new Map(before.map((p) => [key(p), p]));
  return after.filter((p) => {
    if (p.passes) return false;
    const old = was.get(key(p));
    return !old || old.passes || p.ratio < old.ratio - SLACK;
  });
}

/** One line per pair, e.g. "dark: muted-foreground on muted 3.9:1 (needs 4.5)". */
export const describePair = (p: PairResult) =>
  `${p.mode}: ${p.fg} on ${p.bg} ${p.ratio}:1 (needs ${p.min})`;
