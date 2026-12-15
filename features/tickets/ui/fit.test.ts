// How a narrow row fits its parts (T-12, T-19): lowest priority first, and
// among equals from the end; parts shrink to their compact form first, then
// hide; keep never does either.

import { describe, expect, it } from "vite-plus/test";
import { fit } from "./fit.ts";

const GAP = 4;

describe("fit", () => {
  it("shows every part in full when they fit", () => {
    expect(fit([{ full: 30 }, { full: 40, compact: 8 }], 100, GAP)).toEqual(["full", "full"]);
  });

  it("shrinks the last part with a compact form first", () => {
    const parts = [
      { full: 40, compact: 20 },
      { full: 40, compact: 8 },
    ];
    // 40 + 4 + 40 = 84 > 60; 40 + 4 + 8 = 52 fits.
    expect(fit(parts, 60, GAP)).toEqual(["full", "compact"]);
  });

  it("shrinks every compactable part before hiding any", () => {
    const parts = [{ full: 30 }, { full: 40, compact: 20 }, { full: 40, compact: 8 }];
    // 30 + 4 + 20 + 4 + 8 = 66.
    expect(fit(parts, 66, GAP)).toEqual(["full", "compact", "compact"]);
  });

  it("then hides parts from the end", () => {
    const parts = [{ full: 30 }, { full: 40, compact: 20 }, { full: 40, compact: 8 }];
    // 30 + 4 + 20 = 54: the last hides, the middle stays compact.
    expect(fit(parts, 55, GAP)).toEqual(["full", "compact", "hidden"]);
    expect(fit(parts, 31, GAP)).toEqual(["full", "hidden", "hidden"]);
    expect(fit(parts, 10, GAP)).toEqual(["hidden", "hidden", "hidden"]);
  });

  it("counts no gap for a part that draws nothing", () => {
    // An empty part (no urgent session, an empty field) takes no room and no gap.
    expect(fit([{ full: 30 }, { full: 0 }, { full: 30 }], 64, GAP)).toEqual([
      "full",
      "full",
      "full",
    ]);
  });

  it("leaves everything in full before the row is laid out", () => {
    expect(fit([{ full: 30 }], null, GAP)).toEqual(["full"]);
  });

  it("hides every part that draws something when there is no room at all", () => {
    expect(fit([{ full: 30, compact: 8 }, { full: 0 }], 0, GAP)).toEqual(["hidden", "full"]);
  });

  it("shrinks and hides the lowest priority first, then from the end among equals", () => {
    const parts = [
      { full: 40, compact: 10, priority: "low" as const },
      { full: 40, compact: 10, priority: "high" as const },
      { full: 40, compact: 10 },
    ];
    // 40 + 4 + 40 + 4 + 40 = 128; the low one shrinks first: 98.
    expect(fit(parts, 100, GAP)).toEqual(["compact", "full", "full"]);
    // Then the normal one (68), then the high one (38).
    expect(fit(parts, 70, GAP)).toEqual(["compact", "full", "compact"]);
    expect(fit(parts, 40, GAP)).toEqual(["compact", "compact", "compact"]);
    // Then hiding in the same order: low, normal, high.
    expect(fit(parts, 24, GAP)).toEqual(["hidden", "compact", "compact"]);
    expect(fit(parts, 12, GAP)).toEqual(["hidden", "compact", "hidden"]);
  });

  it("never shrinks or hides a part to keep", () => {
    const parts = [
      { full: 40, compact: 10, priority: "keep" as const },
      { full: 40, compact: 10 },
    ];
    expect(fit(parts, 20, GAP)).toEqual(["full", "hidden"]);
  });
});
