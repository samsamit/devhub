// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { followViewRequests } from "./view-requests.ts";
import { syncBrowserHistory, urlOf, viewsOfUrl } from "./browser-history.ts";
import type { PaneId, ViewRef } from "./feature-ui.ts";
import { createLayoutStore, type LayoutStore } from "./layout.ts";
import type { HubListener } from "./shared-events.ts";

const a: ViewRef = { kind: "session", params: { id: "a" } };
const b: ViewRef = { kind: "ticket", params: { id: "T-1", tab: "work" } };
const c: ViewRef = { kind: "pulls.pr", params: { repo: "o/r", number: "7" } };

const d: ViewRef = { kind: "ticket", params: { id: "T-2" } };

/**
 * The session history as browsers keep it: happy-dom's drops the entries ahead
 * on `replaceState`. A traversal takes a task; one past the ends does nothing.
 */
const page = window.history;
function fakeHistory() {
  const entries = [{ state: null as unknown, url: location.href }];
  let index = 0;
  const show = () => page.replaceState(null, "", entries[index]!.url);
  const at = (url: string) => new URL(url, location.href).href;
  return {
    get state() {
      return entries[index]!.state;
    },
    get length() {
      return entries.length;
    },
    pushState(state: unknown, _: string, url: string) {
      entries.splice(++index, Infinity, { state, url: at(url) });
      show();
    },
    replaceState(state: unknown, _: string, url: string) {
      entries[index] = { state, url: at(url) };
      show();
    },
    go(by: number) {
      setTimeout(() => {
        if (!entries[index + by]) return;
        index += by;
        show();
        window.dispatchEvent(new PopStateEvent("popstate", { state: entries[index]!.state }));
      });
    },
  };
}
const visit = (url: string) => page.replaceState(null, "", url);

const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 20));
/** A press of the browser's Back or Forward (or a jump over several entries). */
const browser = async (by: number) => {
  history.go(by);
  await settled();
};

let focused: PaneId = "center";
let stop = () => {};
beforeEach(() => vi.stubGlobal("history", fakeHistory()));
afterEach(() => {
  stop();
  focused = "center";
  vi.unstubAllGlobals();
  visit("/");
});

describe("the URL", () => {
  it("round-trips both panes' views", () => {
    const url = urlOf({ center: a, right: c }, "");
    expect(url).toBe("?c=session&c.id=a&r=pulls.pr&r.repo=o%2Fr&r.number=7");
    expect(viewsOfUrl(url)).toEqual({ center: a, right: c });
  });

  it("holds an empty pane as no keys, and keeps other query keys", () => {
    const url = urlOf({ center: null, right: b }, "?x=1&c=old&c.id=gone");
    expect(url).toBe("?x=1&r=ticket&r.id=T-1&r.tab=work");
    expect(viewsOfUrl(url)).toEqual({ center: null, right: b });
  });

  it("names no views when it holds none", () => {
    expect(viewsOfUrl("")).toBe(null);
    expect(viewsOfUrl("?x=1")).toBe(null);
  });
});

describe("the browser's timeline", () => {
  const start = () => {
    const store = createLayoutStore(null);
    stop = syncBrowserHistory(store, () => focused);
    return store;
  };
  const views = (store: LayoutStore) => store.getState().views;

  it("steps the focused pane alone, back and forward", async () => {
    const store = start();
    store.openView(a);
    store.openView(c, "right");
    store.openView(b);
    store.openView(d, "right");
    expect(viewsOfUrl(location.search)).toEqual({ center: b, right: d });

    await browser(-1);
    expect(views(store)).toEqual({ center: a, right: d });
    focused = "right";
    await browser(-1);
    expect(views(store)).toEqual({ center: a, right: c });
    expect(viewsOfUrl(location.search)).toEqual({ center: a, right: c });
    await browser(1);
    expect(views(store)).toEqual({ center: a, right: d });
    focused = "center";
    await browser(1);
    expect(views(store)).toEqual({ center: b, right: d });
  });

  it("agrees with a pane's own buttons: back after them goes on back", async () => {
    const store = start();
    for (const view of [a, b, c]) store.openView(view);
    store.back("center");
    await settled();
    expect(viewsOfUrl(location.search)?.center).toEqual(b);
    await browser(-1);
    expect(views(store).center).toEqual(a);
    store.forward("center");
    await settled();
    await browser(1);
    expect(views(store).center).toEqual(c);
  });

  it("does nothing at the focused pane's start, and keeps the other pane's steps", async () => {
    const store = start();
    store.openView(a);
    store.openView(b);
    store.openView(c, "right");
    focused = "right";
    await browser(-1);
    expect(views(store)).toEqual({ center: b, right: c });
    expect(viewsOfUrl(location.search)).toEqual({ center: b, right: c });
    focused = "center";
    await browser(-1);
    expect(views(store)).toEqual({ center: a, right: c });
  });

  it("asks again at once when a press made the browser drop its correction", async () => {
    const store = start();
    for (const view of [a, b, c]) store.openView(view);
    store.openView(d, "right");
    focused = "right";
    history.go(-1);
    history.go(-1);
    vi.spyOn(history, "go").mockImplementationOnce(() => {});
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect((history.state as { at: number }).at).toBe(2);
    expect(views(store)).toEqual({ center: c, right: d });
  });

  it("steps through a view opened more than once, each time it was", async () => {
    const store = start();
    for (const view of [a, b, a, b]) store.openView(view);
    for (const view of [a, b, a]) {
      await browser(-1);
      expect(views(store).center).toEqual(view);
    }
    expect((history.state as { at: number }).at).toBe(0);
    await browser(1);
    expect(views(store).center).toEqual(b);
  });

  it("takes a jump over entries (one the person did nothing on) as one step", async () => {
    const store = start();
    for (const view of [a, b, c, d]) store.openView(view);
    await browser(-2);
    expect(views(store).center).toEqual(c);
    await browser(-1);
    expect(views(store).center).toEqual(b);
  });

  it("handles steps faster than the browser moves", async () => {
    const store = start();
    for (const view of [a, b, c]) store.openView(view);
    store.back("center");
    store.back("center");
    store.openView(d);
    await settled();
    expect(viewsOfUrl(location.search)?.center).toEqual(d);
    await browser(1);
    expect(views(store).center).toEqual(d);
    await browser(-1);
    expect(views(store).center).toEqual(a);
  });

  it("goes on when the browser has no entry where it was sent", async () => {
    vi.useFakeTimers();
    try {
      const store = start();
      store.openView(a);
      store.openView(b);
      vi.spyOn(history, "go").mockImplementationOnce(() => {});
      store.back("center");
      store.openView(c);
      await vi.advanceTimersByTimeAsync(5000);
      expect(viewsOfUrl(location.search)?.center).toEqual(c);
      history.go(-1);
      await vi.advanceTimersByTimeAsync(20);
      expect(views(store).center).toEqual(a);
      // That entry was there after all: nothing is left behind, and Back may leave.
      expect((history.state as { at: number }).at).toBe(store.getBackCount());
    } finally {
      vi.useRealTimers();
    }
  });

  it("a forward step the browser has no entry for still leaves one to go back by", async () => {
    const store = start();
    store.openView(c, "right");
    store.openView(d, "right");
    store.openView(a);
    store.back("right");
    await settled();
    store.openView(b); // drops the browser's entry ahead, not the right pane's
    store.forward("right");
    await settled();
    expect(views(store)).toEqual({ center: b, right: d });
    await browser(-1);
    expect(views(store)).toEqual({ center: a, right: d });
    focused = "right";
    await browser(-1);
    expect(views(store)).toEqual({ center: a, right: c });
  });

  it("adds no entry for a replacing open or close", () => {
    const store = start();
    store.openView(a);
    store.openView(b);
    const before = history.length;
    store.openView(c, "center", { replace: true });
    expect(viewsOfUrl(location.search)?.center).toEqual(c);
    store.closeView("center", { replace: true });
    expect(history.length).toBe(before);
    expect(location.search).toBe("");
  });

  it("opens the link's views with nothing behind them, whatever another tab saved", () => {
    const saved = {
      getItem: () => JSON.stringify({ views: { center: a, right: null } }),
      setItem: () => {},
    };
    visit("/?c=ticket&c.id=T-1&c.tab=work&r=ticket&r.id=T-1&r.tab=work");
    const store = createLayoutStore(saved);
    // One view named twice (a hand-made link) stays in the center.
    expect(views(store)).toEqual({ center: b, right: null });
    expect(store.getSteps("center").back).toEqual([]);
    visit("/");
    const own = createLayoutStore(saved);
    stop = syncBrowserHistory(own, () => focused);
    expect(location.search).toBe("?c=session&c.id=a");
  });

  it("goes on after a reload, with the entry's stacks", async () => {
    const before = start();
    before.openView(a);
    before.openView(b);
    before.openView(c);
    before.back("center");
    await settled();
    stop();

    const store = start();
    expect(views(store).center).toEqual(b);
    await browser(1);
    expect(views(store).center).toEqual(c);
    await browser(-1);
    await browser(-1);
    expect(views(store).center).toEqual(a);
  });

  it("drops a stack that doesn't stand at the view its URL names, and goes on from there", async () => {
    const other = { entries: [a, d], index: 1 };
    history.replaceState(
      { at: 3, panes: { center: other, right: null } },
      "",
      urlOf({ center: b, right: null }, ""),
    );
    const store = start();
    expect(store.getSteps("center").back).toEqual([]);
    store.openView(c);
    await browser(-1);
    expect(views(store).center).toEqual(b);
  });

  it("trusts no entries ahead after another page was shown in the tab", async () => {
    const store = start();
    store.openView(a);
    store.openView(b);
    await browser(-1);
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    const go = vi.spyOn(history, "go");
    store.forward("center");
    expect(go).not.toHaveBeenCalled();
    expect(viewsOfUrl(location.search)?.center).toEqual(b);
  });

  it("counts no steps of a pane that is covered (a phone)", async () => {
    const store = start();
    store.openView(a);
    store.openView(c, "right");
    store.openView(d, "right");
    expect((history.state as { at: number }).at).toBe(1);
    store.setCovered("right");
    await settled();
    expect((history.state as { at: number }).at).toBe(0);
    store.setCovered(null);
    await settled();
    expect((history.state as { at: number }).at).toBe(1);
  });

  it("trusts no stacks on an entry it didn't write: a typed address starts anew", async () => {
    const before = start();
    for (const view of [a, b, c]) before.openView(view);
    stop();
    history.pushState(null, "", location.href);
    const store = start();
    expect(store.getSteps("center").back).toEqual([]);
    expect((history.state as { at: number }).at).toBe(0);
  });

  it("reloads two closed panes as closed, whatever another tab saved", () => {
    const store = start();
    store.openView(a);
    store.closeView("center");
    stop();
    const saved = JSON.stringify({ views: { center: c, right: null } });
    const again = createLayoutStore({ getItem: () => saved, setItem: () => {} });
    expect(views(again)).toEqual({ center: null, right: null });
  });

  it("leaves dev-hub once only a closed right pane has a history", async () => {
    const store = start();
    store.openView(a);
    store.openView(b, "right");
    store.openView(c, "right");
    store.closeView("right");
    await settled();
    expect((history.state as { at: number }).at).toBe(0);
    store.back("right"); // reopened
    await settled();
    focused = "right";
    await browser(-1);
    expect(views(store)).toEqual({ center: a, right: b });
  });

  it("two quick backs at a pane's start leave both panes as they are", async () => {
    const store = start();
    for (const view of [a, b, c]) store.openView(view);
    focused = "right";
    store.openView(d, "right");
    history.go(-1);
    history.go(-1);
    await settled();
    expect(views(store)).toEqual({ center: c, right: d });
    focused = "center";
    await browser(-1);
    expect(views(store).center).toEqual(b);
  });

  it("keeps an address's hash, also one followed while running", async () => {
    visit("/#pair=x");
    const store = start();
    expect(location.hash).toBe("#pair=x");
    store.openView(a);
    store.openView(b);
    history.pushState(null, "", "#note");
    window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
    await settled();
    expect(views(store).center).toEqual(b);
    expect(location.hash).toBe("#note");
  });

  it("goes back from a view an agent opened on the right", async () => {
    const store = start();
    let listener: HubListener | undefined;
    const unfollow = followViewRequests((l) => {
      listener = l;
      return () => {};
    }, store);
    store.openView(a, "right");
    listener?.onEvent?.({ type: "hub.openView", kind: b.kind, params: b.params });
    expect(views(store).right).toEqual(b);
    focused = "right";
    await browser(-1);
    expect(views(store).right).toEqual(a);
    unfollow();
  });
});
