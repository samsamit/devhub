// What the shell does for keyboard work that features may ask for: which pane
// is active (the one focus was last in), focusing a pane or the sidebar, and
// showing a hidden sidebar. The shell installs the implementation; features
// call these from `@dev-hub/core/client`.
//
// Focusing a pane focuses its `[data-pane-focus]` element when it has one
// (a view marks its main field, e.g. a composer), else the pane itself.

import { useSyncExternalStore } from "react";
import type { PaneId } from "./feature-ui.ts";
import { layoutStore } from "./layout.ts";

export type FocusTarget = PaneId | "sidebar";

/** `field: false` leaves the view's main field alone, so two-key shortcuts go on working. */
export type FocusOptions = { field?: boolean };

export type ShellControls = {
  focus: (target: FocusTarget, options?: FocusOptions) => void;
  /** Shows the sidebar if it is hidden (collapsed, or a closed sheet on a narrow screen). */
  revealSidebar: () => void;
  toggleSidebar: () => void;
};

let controls: ShellControls | null = null;
let active: PaneId = "center";
const listeners = new Set<() => void>();

/** For the shell: installs what `focusPane` and the others do; returns the uninstall. */
export function installShell(next: ShellControls): () => void {
  controls = next;
  return () => {
    if (controls === next) controls = null;
  };
}

export const focusPane = (target: FocusTarget, options?: FocusOptions) =>
  controls?.focus(target, options);
export const revealSidebar = () => controls?.revealSidebar();
export const toggleSidebar = () => controls?.toggleSidebar();

export const getActivePane = () => active;

/** The pane back, forward and the pane commands act on: the active one, the one on screen while only one is. */
export function focusedPane(): PaneId {
  if (!layoutStore.getState().views.right || layoutStore.getCovered() === "right") return "center";
  return layoutStore.getCovered() === "center" ? "right" : active;
}

/** For the shell: the pane focus moved into. */
export function setActivePane(pane: PaneId) {
  if (pane === active) return;
  active = pane;
  for (const l of listeners) l();
}

export function useActivePane(): PaneId {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    getActivePane,
    getActivePane,
  );
}
