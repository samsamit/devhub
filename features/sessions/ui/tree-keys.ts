// Sessions' own keys in the sidebar tree (tree-nav.ts decides): read the
// focused row's node from the DOM and act. Runs before the shell's handler,
// which moves between rows; a key handled here doesn't reach it.

import { isMac, isTypingTarget, TREE_NODE } from "@dev-hub/core/client";
import type { KeyboardEvent } from "react";
import { confirming, openSession, renaming } from "./section-state.ts";
import { GROUP, parseNodeId } from "./sidebar.ts";
import { sessionKey } from "./tree-nav.ts";

/** On an element holding sessions' rows: handles keys pressed on their controls. */
export function onTreeKeyDown(event: KeyboardEvent<HTMLElement>) {
  if (event.defaultPrevented || isTypingTarget(event.target)) return;
  const node = (event.target as HTMLElement).closest(`[${TREE_NODE}]`)?.getAttribute(TREE_NODE);
  if (!node) return;
  const action = sessionKey(node, {
    key: event.key,
    mod: isMac ? event.metaKey : event.ctrlKey,
    shift: event.shiftKey,
    alt: event.altKey,
  });
  if (!action) return;
  event.preventDefault();
  const parsed = parseNodeId(action.node);
  switch (action.type) {
    case "open":
      if (parsed?.kind === "session") openSession(parsed.id, action.pane);
      return;
    case "rename":
      renaming.set(action.node);
      return;
    case "delete":
      if (parsed?.kind === "session") confirming.set({ kind: "session", id: parsed.id });
      if (parsed?.kind === GROUP) confirming.set({ kind: "group", id: parsed.id });
  }
}
