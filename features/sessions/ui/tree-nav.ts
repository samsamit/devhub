// Sessions' own keys on its rows in the sidebar tree, the pure part: mod+Enter
// opens a session on the right, F2 renames a session or group, mod+Backspace
// deletes one. Arrows, Home and End are the shell's, across every row.
// tree-keys.ts reads the focused row from the DOM and carries the action out.

import type { KeyHint } from "@dev-hub/core/client";
import { GROUP, parseNodeId } from "./sidebar.ts";

export type TreeKey = { key: string; mod: boolean; shift: boolean; alt: boolean };

export type TreeAction =
  | { type: "open"; node: string; pane: "center" | "right" }
  | { type: "rename"; node: string }
  | { type: "delete"; node: string };

/** What a key does on sessions' row `node`; null leaves it to the shell and the browser. */
export function sessionKey(node: string, { key, mod, shift, alt }: TreeKey): TreeAction | null {
  const kind = parseNodeId(node)?.kind;
  if (alt || shift || (kind !== "session" && kind !== GROUP)) return null;
  if (mod && key === "Enter" && kind === "session") return { type: "open", node, pane: "right" };
  if (mod && key === "Backspace") return { type: "delete", node };
  if (!mod && key === "F2") return { type: "rename", node };
  return null;
}

/** The keys above, for the shortcuts overlay and the row menus. */
export const TREE_KEYS = {
  open: "enter",
  openRight: "mod+enter",
  rename: "f2",
  delete: "mod+backspace",
} as const;

export const treeKeyHints: KeyHint[] = [
  { group: "Sidebar tree", title: "Next row", shortcut: "arrowdown" },
  { group: "Sidebar tree", title: "Previous row", shortcut: "arrowup" },
  { group: "Sidebar tree", title: "Collapse or go to parent", shortcut: "arrowleft" },
  { group: "Sidebar tree", title: "Expand or go to first child", shortcut: "arrowright" },
  { group: "Sidebar tree", title: "Open", shortcut: TREE_KEYS.open },
  { group: "Sidebar tree", title: "Open on the right", shortcut: TREE_KEYS.openRight },
  { group: "Sidebar tree", title: "Rename", shortcut: TREE_KEYS.rename },
  { group: "Sidebar tree", title: "Delete", shortcut: TREE_KEYS.delete },
];
