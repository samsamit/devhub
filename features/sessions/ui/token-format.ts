// How a session's token use reads (T-102): the kinds in order, and costs.

import type { TokenUse } from "../token-use.ts";

/** The kinds in the order shown, with their names. */
export const KIND_LABELS = [
  ["input", "Input"],
  ["output", "Output"],
  ["cacheRead", "Cache reads"],
  ["cacheWrite", "Cache writes"],
] as const satisfies readonly (readonly [keyof TokenUse["kinds"], string])[];

/** A cost as shown: cents under $100, whole dollars above, "<$0.01" for a trace. */
export function formatUsd(usd: number): string {
  if (usd > 0 && usd < 0.005) return "<$0.01";
  return usd >= 100 ? `$${Math.round(usd)}` : `$${usd.toFixed(2)}`;
}
