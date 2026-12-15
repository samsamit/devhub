// Comparing view refs, shared by the layout and the pane history.

import type { ViewRef } from "./feature-ui.ts";

export function sameView(a: ViewRef | null, b: ViewRef | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  const ka = Object.keys(a.params);
  return ka.length === Object.keys(b.params).length && ka.every((k) => a.params[k] === b.params[k]);
}

export const isViewRef = (v: unknown): v is ViewRef => {
  if (typeof v !== "object" || v === null) return false;
  const r = v as ViewRef;
  return (
    typeof r.kind === "string" &&
    typeof r.params === "object" &&
    r.params !== null &&
    Object.values(r.params).every((p) => typeof p === "string")
  );
};
