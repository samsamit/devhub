// How a narrow row fits its items (T-12, T-19, pure): while they don't fit,
// items shrink to their compact form, lowest priority first (low, normal,
// high; among equals the later first); when every compact form is in use and
// they still don't fit, they hide in the same order. An item to keep never
// shrinks or hides. An item that draws nothing (width 0) takes no room and no gap.

import type { Priority } from "@dev-hub/core/client";

export type Form = "full" | "compact" | "hidden";

/** An item's measured widths in px (`compact` only where it has a compact form), and its priority. */
export type Measured = { full: number; compact?: number; priority?: Priority };

const RANK: Record<Exclude<Priority, "keep">, number> = { low: 0, normal: 1, high: 2 };

/** Each item's form within `budget` px (null: not laid out yet, everything in full). */
export function fit(parts: readonly Measured[], budget: number | null, gap: number): Form[] {
  const forms: Form[] = parts.map(() => "full");
  if (budget === null) return forms;
  const width = (p: Measured, f: Form) =>
    f === "hidden" ? 0 : f === "compact" ? p.compact! : p.full;
  const used = () => {
    const widths = parts.map((p, i) => width(p, forms[i]!)).filter((w) => w > 0);
    return widths.reduce((a, b) => a + b, 0) + gap * Math.max(0, widths.length - 1);
  };
  const order = parts
    .map((p, i) => ({ i, rank: p.priority === "keep" ? -1 : RANK[p.priority ?? "normal"] }))
    .filter((x) => x.rank >= 0)
    .sort((a, b) => a.rank - b.rank || b.i - a.i)
    .map((x) => x.i);
  for (const i of order) {
    if (used() <= budget) break;
    const p = parts[i]!;
    if (p.compact !== undefined && p.compact < p.full) forms[i] = "compact";
  }
  for (const i of order) {
    if (used() <= budget) break;
    if (parts[i]!.full > 0) forms[i] = "hidden";
  }
  return forms;
}
