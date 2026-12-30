// Opening what a mark points at: a session or ticket in the right pane (its
// own feature's view, by kind), a PR on GitHub. Schedules and triggers open
// nothing here.

import { openView } from "@dev-hub/core/client";
import type { Mark } from "../contract.ts";

export function canOpen(ref: Mark["ref"]): boolean {
  return ref !== null && (ref.kind === "session" || ref.kind === "ticket" || ref.kind === "pr");
}

export function openRef(ref: Mark["ref"], pane: "center" | "right" = "right") {
  if (!ref) return;
  if (ref.kind === "session") openView({ kind: "session", params: { id: ref.id } }, pane);
  else if (ref.kind === "ticket") openView({ kind: "ticket", params: { id: ref.id } }, pane);
  else if (ref.kind === "pr") window.open(ref.id, "_blank", "noopener,noreferrer");
}
