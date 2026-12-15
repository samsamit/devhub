// Moving focus into a part of the shell, for the keyboard commands.

import type { FocusOptions } from "@dev-hub/core/client";

/** Runs `fn` after the next paint, once a just-opened panel has its content. */
export const afterPaint = (fn: () => void) =>
  requestAnimationFrame(() => requestAnimationFrame(fn));

const FOCUSABLE =
  'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])';

/**
 * A pane: its view's `[data-pane-focus]` element (e.g. a composer), else the view's
 * own scroller, so the arrow and page keys scroll it (the frame never scrolls down,
 * T-36), else the pane's content.
 */
export function focusInPane(pane: "center" | "right", { field = true }: FocusOptions = {}) {
  const root = document.querySelector<HTMLElement>(`[data-pane="${pane}"]`);
  if (!root) return;
  const target =
    (field ? root.querySelector<HTMLElement>("[data-pane-focus]:not(:disabled)") : null) ??
    viewScroller(root) ??
    root.querySelector<HTMLElement>("[data-pane-content]") ??
    root;
  target.focus({ preventScroll: true });
}

/** The first element in a pane's view that scrolls down, made focusable by script. */
function viewScroller(pane: HTMLElement): HTMLElement | undefined {
  const box = pane.querySelector<HTMLElement>("[data-pane-view]");
  const el = box ? scrollerIn(box) : undefined;
  if (el && !el.hasAttribute("tabindex")) el.tabIndex = -1;
  return el;
}

/**
 * The first element in `box` that scrolls down: a view's one scroller (T-36). A view with
 * regions side by side marks the main one (`data-main-region`, a file beside its tree).
 */
export function scrollerIn(box: HTMLElement): HTMLElement | undefined {
  const main = box.querySelector<HTMLElement>("[data-main-region]") ?? box;
  for (const el of main.querySelectorAll<HTMLElement>("*")) {
    const { overflowY } = getComputedStyle(el);
    if (/^(auto|scroll)$/.test(overflowY) && el.scrollHeight > el.clientHeight) return el;
  }
  return undefined;
}

/**
 * The sidebar: what's open (its `aria-current` row), else the New button (not the search
 * field above it, where two-key shortcuts would stop working), else its first control.
 */
export function focusInSidebar(): boolean {
  const root = document.querySelector<HTMLElement>("[data-shell-sidebar]");
  const target =
    root?.querySelector<HTMLElement>('[aria-current="page"]') ??
    root?.querySelector<HTMLElement>("[data-sidebar-new]") ??
    root?.querySelector<HTMLElement>(FOCUSABLE);
  target?.focus();
  return Boolean(target);
}
