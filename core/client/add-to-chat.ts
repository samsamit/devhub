// "Add to chat" from a view (docs/specs/context-picker.md 4): which chat the
// view's items go to, the add itself and the way back to a chat that was
// replaced in its pane. Core never names a feature; the view builds the item.

import { useMemo, useSyncExternalStore } from "react";
import {
  chatTargetsVersion,
  resolveTarget,
  uncoverPane,
  subscribeChatTargets,
  type ResolvedTarget,
} from "./chat-targets.ts";
import { addToChat, usePicking, type AddResult, type ContextOption } from "./context.ts";
import type { PaneId, ViewRef } from "./feature-ui.ts";
import { layoutStore, openView, paneBack } from "./layout.ts";
import { sameView } from "./view-ref.ts";

/**
 * The chat an add from `view` goes to: the composer picking, the chat whose
 * chip opened the view, the chat shown in the center; null when there is none.
 */
export function useAddTarget(view: ViewRef): ResolvedTarget | null {
  const picking = usePicking();
  const seen = useSyncExternalStore(subscribeChatTargets, chatTargetsVersion, chatTargetsVersion);
  const key = JSON.stringify(view);
  // `seen` stands for the registry and the openers: the target is read again when they change.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => resolveTarget(view, picking), [key, picking, seen]);
}

/** Adds an item to the target chat's draft, in a composer on screen or one that is away. */
export const addToTarget = (target: ResolvedTarget, option: ContextOption): AddResult =>
  addToChat(target.chat, option);

/**
 * Takes the person back to the chat an add went to, when it isn't on screen:
 * one step back in `pane` if that shows the chat again, else the chat's view in
 * the center. False when the chat's view isn't known.
 */
export function backToChat(target: ResolvedTarget, pane: PaneId): boolean {
  // On a phone the right pane covers the chat: showing the chat is uncovering it.
  if (!target.mounted && uncoverPane(target.pane)) return true;
  const view = target.view;
  if (!view) return false;
  const [before] = layoutStore.getSteps(pane).back;
  if (before && sameView(before.view, view)) paneBack(pane);
  else openView(view, "center");
  return true;
}
