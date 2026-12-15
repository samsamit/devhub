// Where each view was scrolled (T-60): going back or forward to a view puts
// its scroller where it was. A new open starts at the view's own default (the
// top, or a transcript's end), and so does a view left at its end, which then
// keeps following what arrives.

import { layoutStore, type PaneId } from "@dev-hub/core/client";
import { useEffect, type RefObject } from "react";
import { afterPaint, focusInPane, scrollerIn } from "./focus.ts";

/** Positions kept, the oldest dropped first. */
const LIMIT = 200;
const saved = new Map<string, number>();

const keep = (key: string, top: number | null) => {
  saved.delete(key);
  if (top === null) return;
  saved.set(key, top);
  if (saved.size > LIMIT) saved.delete(saved.keys().next().value!);
};

/** The saved position for a pane's view, for tests. */
export const savedScroll = (pane: PaneId, key: string) => saved.get(`${pane}\n${key}`);

const handled: Record<PaneId, number> = { center: 0, right: 0 };

/** How many frames a restore waits for the view's content to arrive. */
const TRIES = 30;

/**
 * Remembers `key`'s scroll position in `box` while it is shown and restores
 * it when a history step brings the view back. A step also moves focus into
 * the pane when the focused element went with the old view.
 */
export function useScrollMemory(
  pane: PaneId,
  key: string | null,
  box: RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    const root = box.current;
    if (!root || key === null) return;
    const id = `${pane}\n${key}`;
    const onScroll = (event: Event) => {
      const el = event.target;
      if (!(el instanceof HTMLElement) || el !== scrollerIn(root)) return;
      const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 4;
      keep(id, atEnd ? null : el.scrollTop);
    };
    root.addEventListener("scroll", onScroll, { capture: true, passive: true });

    // Each arrival once: a pane mounting again (the narrow shell's cover) doesn't restore.
    const arrival = layoutStore.getArrival(pane);
    const fresh = arrival.seq > handled[pane];
    handled[pane] = Math.max(handled[pane], arrival.seq);
    let cancelled = false;
    if (fresh && arrival.how === "step") {
      const top = saved.get(id);
      let tries = 0;
      const restore = () => {
        if (cancelled || top === undefined) return;
        const el = scrollerIn(root);
        if (el && el.scrollHeight - el.clientHeight >= top) {
          el.scrollTop = top;
          return;
        }
        if (++tries < TRIES) requestAnimationFrame(restore);
        else if (el) el.scrollTop = top;
      };
      afterPaint(() => {
        if (cancelled) return;
        if (document.activeElement === document.body || document.activeElement === null)
          focusInPane(pane);
        restore();
      });
    }
    return () => {
      cancelled = true;
      root.removeEventListener("scroll", onScroll, { capture: true });
    };
  }, [pane, key, box]);
}
