// The dashboard view's params. Core keeps view params as strings (the saved
// layout, the URL, hub.openView), so the selection is "all" or the project ids
// sorted and joined by commas (sorted, so the same selection is the same
// view), and the range a key with ISO `from`/`to` for a custom one.

import type { RangeKey } from "../aggregate.ts";

export const DASHBOARD = "dashboard";

export type Selection = "all" | readonly string[];

export type DashboardParams = {
  projects: Selection;
  range: RangeKey;
  /** For a custom range: a local date (YYYY-MM-DD) or an ISO time. */
  from?: string;
  to?: string;
};

const RANGES: readonly RangeKey[] = ["today", "7d", "30d", "custom"];

export function readParams(params: Record<string, string>): DashboardParams {
  const ids =
    (params.projects ?? "all") === "all" ? [] : params.projects!.split(",").filter(Boolean);
  const range = RANGES.includes(params.range as RangeKey) ? (params.range as RangeKey) : "7d";
  const custom = range === "custom" && params.from && params.to;
  return {
    projects: ids.length === 0 ? "all" : ids,
    range: custom ? "custom" : range === "custom" ? "7d" : range,
    ...(custom ? { from: params.from, to: params.to } : {}),
  };
}

export function writeParams(p: DashboardParams): Record<string, string> {
  const out: Record<string, string> = {
    projects: p.projects === "all" ? "all" : [...p.projects].sort().join(","),
    range: p.range,
  };
  if (p.range === "custom" && p.from && p.to) {
    out.from = p.from;
    out.to = p.to;
  }
  return out;
}

export const dashboardView = (p: Partial<DashboardParams> = {}) => ({
  kind: DASHBOARD,
  params: writeParams({ projects: "all", range: "7d", ...p }),
});
