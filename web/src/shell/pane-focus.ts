// Which pane is the focused one (docs/specs/pane-history.md 4), from the
// page's own events: a press or focus anywhere in a pane, and what the person
// opens from the sidebar. Back and forward act on it.

import { focusedPane, layoutStore, setActivePane, type PaneId } from "@dev-hub/core/client";
import { useEffect } from "react";

/** A mouse's back and forward buttons: the browser's Back, never a press in a pane. */
const isSideButton = (event: MouseEvent) => event.button === 3 || event.button === 4;

/** Follows the page's events; returns the function that stops. */
export function followPaneFocus(): () => void {
  // Where the person last was: what they open from the sidebar takes focus along. A menu or a
  // dialog is in neither, so what it opens counts as opened from where it was.
  let from: PaneId | "sidebar" = focusedPane();
  const enter = (event: Event) => {
    if (event instanceof MouseEvent && isSideButton(event)) return;
    const el = event.target instanceof Element ? event.target : null;
    const pane = el?.closest("[data-pane]")?.getAttribute("data-pane");
    if (pane === "center" || pane === "right") setActivePane((from = pane));
    else if (el?.closest("[data-shell-sidebar]")) from = "sidebar";
  };
  // The browser acts on the button's release; its press would move focus to what is under it.
  const keepFocus = (event: MouseEvent) => {
    if (isSideButton(event)) event.preventDefault();
  };

  // A page in a frame keeps its presses to itself; the window only sees focus leave.
  // Read after the event: a browser may name the frame as focused only then.
  const enterFrame = () =>
    setTimeout(() => {
      const frame = document.activeElement;
      const pane =
        frame?.tagName === "IFRAME" && frame.closest("[data-pane]")?.getAttribute("data-pane");
      if (pane === "center" || pane === "right") setActivePane((from = pane));
    });

  const onOpen = (pane: PaneId) => {
    if (from === "sidebar") setActivePane(pane);
  };
  // An empty right pane is gone: what opens there next doesn't find it focused.
  const onLayout = () => {
    if (!layoutStore.getState().views.right) setActivePane("center");
  };

  document.addEventListener("pointerdown", enter, true);
  document.addEventListener("focusin", enter);
  document.addEventListener("mousedown", keepFocus, true);
  window.addEventListener("blur", enterFrame);
  const unhear = layoutStore.onPersonOpen(onOpen);
  const unsubscribe = layoutStore.subscribe(onLayout);
  return () => {
    document.removeEventListener("pointerdown", enter, true);
    document.removeEventListener("focusin", enter);
    document.removeEventListener("mousedown", keepFocus, true);
    window.removeEventListener("blur", enterFrame);
    unhear();
    unsubscribe();
  };
}

export const usePaneFocus = () => useEffect(followPaneFocus, []);
