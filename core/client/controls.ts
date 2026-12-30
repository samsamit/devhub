// The control one feature offers for its own items in another feature's view
// of them (`FeatureUi.controls`, docs/specs/room-one-chat.md 5.6): a session's
// model and effort, in the room the session works in. The feature that owns the
// items draws it and makes the change; the view only places it. Core never
// names a feature.

import { useSyncExternalStore, type ComponentType } from "react";
import { observable } from "./store.ts";

export type ControlProps = {
  /** The item it shows and changes. */
  id: string;
  /** Whose it is, where the view shows several or not the item itself: "critic", "The lead". It starts a label. */
  whose?: string;
  /**
   * Told why a change failed, and undefined once another is tried, for a view
   * that says so in its own place. Without it the control says it itself, on a
   * line of its own in a row that wraps.
   */
  onError?: (message: string | undefined) => void;
};

/**
 * A compact control that shows what an item of kind `on` (the view refs' kind,
 * e.g. "session") runs on and lets the person change it.
 */
export type ItemControl = { on: string; Control: ComponentType<ControlProps> };

const byKind = observable<ReadonlyMap<string, ItemControl>>(new Map());

/** For the shell: the running features' controls, by item kind (`ShellUi.controls`). */
export const setControls = (next: ReadonlyMap<string, ItemControl>): void => byKind.set(next);

/** The control for items of this kind; undefined while no running feature has one. */
export function useItemControl(on: string): ComponentType<ControlProps> | undefined {
  return useSyncExternalStore(byKind.subscribe, () => byKind.get().get(on))?.Control;
}
