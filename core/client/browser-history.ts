// The browser's back and forward step the focused pane (T-76,
// docs/specs/pane-history.md 6). The panes' own histories are the truth and
// the browser's timeline is a counter kept in step with them: the tab's
// position is the number of steps back the panes on screen have. So a
// traversal says only which way to go: the focused pane steps once, and the
// timeline is put back where the histories say. Each entry holds its position
// and the histories, for a reload, and its URL both panes' views
// (`?c=<kind>&c.<param>=…&r=…`), for a reload or a link.

import type { PaneId } from "./feature-ui.ts";
import { layoutStore, type LayoutStore, type PaneHistories } from "./layout.ts";
import { readHistories } from "./pane-history.ts";
import { focusedPane } from "./shell.ts";
import { positionOf, urlOf, viewsOfUrl } from "./view-url.ts";

export { urlOf, viewsOfUrl };

/** How long a traversal the page asked for may take before it counts as lost. */
const TRAVERSAL_MS = 2000;
/** The same after the person pressed meanwhile: browsers may drop the page's traversal then. */
const PRESSED_MS = 150;

/**
 * Keeps the browser's history in step with `store`, and steps `focused`'s pane
 * when the browser goes back or forward. Returns the function that stops.
 */
export function syncBrowserHistory(
  store: LayoutStore = layoutStore,
  focused: () => PaneId = focusedPane,
): () => void {
  const saved = positionOf(history.state);
  // An entry not written here (a typed address, a new tab) has none of dev-hub's behind it.
  if (saved !== null) {
    store.restoreHistories(readHistories((history.state as { panes?: unknown }).panes));
  }
  let at = saved ?? store.getBackCount();
  /** The first and the last entry known to be there. What a load finds ahead is unknown. */
  let first = saved === null ? at : 0;
  let last = at;
  /** The position with no step back in any pane: 0 but for entries from before a lost history. */
  let start = Math.max(0, at - store.getBackCount());
  /** The one traversal asked for here that hasn't landed; changes meanwhile wait for it. */
  let going: number | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** A view was opened: what lies ahead in the timeline is to be dropped. */
  let cut = false;
  let written: PaneHistories | null = null;

  const write = (position: number, push: boolean) => {
    const url = `${location.pathname}${urlOf(store.getState().views, location.search)}${location.hash}`;
    at = position;
    written = store.getHistories();
    const entry = { at, panes: written };
    if (push) history.pushState(entry, "", url);
    else history.replaceState(entry, "", url);
  };

  const land = (position: number) => {
    at = position;
    first = Math.min(first, at);
    last = Math.max(last, at);
    // Another tab entry: what it holds is from when it was written.
    written = null;
  };

  /** Puts the timeline where the histories are. */
  const sync = () => {
    if (going !== null) return;
    const want = Math.max(first, start + store.getBackCount());
    if (want > at && (cut || want > last)) {
      while (at < want) write(at + 1, true);
      last = at;
    } else if (want !== at) {
      going = want - at;
      timer = setTimeout(lost, TRAVERSAL_MS);
      history.go(going);
      return;
    } else if (written !== store.getHistories()) {
      write(at, false);
    }
    cut = false;
  };

  /** The browser never reported the traversal: it has no such entry (it keeps about 50). */
  const lost = () => {
    const by = going ?? 0;
    const target = at + by;
    going = null;
    land(positionOf(history.state) ?? at);
    if (at !== target && by < 0) first = at;
    if (at !== target && by > 0) last = at;
    sync();
  };

  /** A press came before the page's own traversal, which the browser may have dropped: ask again. */
  const pressed = () => {
    going = null;
    land(positionOf(history.state) ?? at);
    sync();
  };

  const onPop = (event: PopStateEvent) => {
    const position = positionOf(event.state);
    if (position === null) {
      // A followed #hash: the same place in both panes, with nothing ahead.
      last = at;
      write(at, false);
      return sync();
    }
    const by = position - at;
    land(position);
    if (going !== null && by !== going) {
      clearTimeout(timer);
      timer = setTimeout(pressed, PRESSED_MS);
    }
    if (by === going) {
      going = null;
      clearTimeout(timer);
    } else if (by < 0) {
      // Entries with nothing behind them in either pane lead out of dev-hub.
      if (store.getBackCount() > 0) store.back(focused());
      else if (going === null) start = position;
    } else if (by > 0) {
      store.forward(focused());
    }
    sync();
  };

  const onShow = (event: PageTransitionEvent) => {
    // Back from another page: the entries ahead may be that page's.
    if (event.persisted) last = at;
  };

  const unsubscribe = store.subscribe(() => {
    if (store.getChange() === "open") cut = true;
    sync();
  });
  window.addEventListener("popstate", onPop);
  window.addEventListener("pageshow", onShow);
  sync();
  return () => {
    clearTimeout(timer);
    unsubscribe();
    window.removeEventListener("popstate", onPop);
    window.removeEventListener("pageshow", onShow);
  };
}
