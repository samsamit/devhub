import { describe, expect, it } from "vite-plus/test";
import type { HubEvent } from "../events.ts";
import { createLayoutStore, defaultLayout } from "./layout.ts";
import type { HubListener } from "./shared-events.ts";
import {
  applyViewRequest,
  followViewRequests,
  openedByAgent,
  viewRequestOf,
} from "./view-requests.ts";

const open = (rest: Record<string, unknown>): HubEvent => ({ type: "hub.openView", ...rest });

describe("hub.openView in the browser", () => {
  it("opens the view in the pane the event names, right by default", () => {
    const ref = { kind: "session", params: { id: "s1" } };
    const right = applyViewRequest(defaultLayout, open({ kind: "session", params: { id: "s1" } }));
    expect(right.views).toEqual({ center: null, right: ref });
    const center = applyViewRequest(defaultLayout, open({ ...ref, pane: "center" }));
    expect(center.views).toEqual({ center: ref, right: null });
  });

  it("ignores other events and malformed requests", () => {
    expect(applyViewRequest(defaultLayout, { type: "sessions.item" })).toBe(defaultLayout);
    expect(viewRequestOf(open({ kind: "" }))).toBeNull();
    expect(viewRequestOf(open({ kind: "x", params: { id: 1 } }))).toBeNull();
    expect(viewRequestOf(open({ kind: "x" }))).toEqual({
      ref: { kind: "x", params: {} },
      pane: "right",
    });
  });

  it("applies each request from the event stream to the layout store", () => {
    let listener: HubListener | undefined;
    const store = createLayoutStore(null);
    const stop = followViewRequests((l) => {
      listener = l;
      return () => (listener = undefined);
    }, store);
    listener?.onEvent(open({ kind: "session", params: { id: "s2" } }));
    expect(store.getState().views.right).toEqual({ kind: "session", params: { id: "s2" } });
    stop();
    expect(listener).toBeUndefined();
  });

  it("tells a view an agent opened from one the person opened (T-68)", () => {
    let listener: HubListener | undefined;
    const store = createLayoutStore(null);
    const stop = followViewRequests((l) => {
      listener = l;
      return () => (listener = undefined);
    }, store);
    const s1 = { kind: "session", params: { id: "s1" } };
    const s2 = { kind: "session", params: { id: "s2" } };
    listener?.onEvent(open({ ...s1 }));
    expect(openedByAgent("right", store)).toBe(true);
    expect(openedByAgent("center", store)).toBe(false);
    // The person opens something else there, then goes back: theirs from now on.
    store.openView(s2, "right");
    expect(openedByAgent("right", store)).toBe(false);
    store.back("right");
    expect(store.getState().views.right).toEqual(s1);
    expect(openedByAgent("right", store)).toBe(false);
    // The person's own view stays theirs when an agent asks for the same.
    store.openView(s2, "center");
    listener?.onEvent(open({ ...s2, pane: "center" }));
    expect(openedByAgent("center", store)).toBe(false);
    // Moved by the person: theirs.
    listener?.onEvent(open({ kind: "session", params: { id: "s3" } }));
    expect(openedByAgent("right", store)).toBe(true);
    store.moveView("right", "center");
    expect(openedByAgent("center", store)).toBe(false);
    stop();
  });

  it("counts the views a page loads with as an agent's, and passes a mark on through a redirect", () => {
    const store = createLayoutStore(null);
    const s1 = { kind: "session", params: { id: "s1" } };
    store.openView(s1, "right");
    let listener: HubListener | undefined;
    const stop = followViewRequests((l) => {
      listener = l;
      return () => {};
    }, store);
    expect(openedByAgent("right", store)).toBe(true);
    // A view that hands over to another in its place (the lead's view to its chat).
    listener?.onEvent(open({ kind: "lead", pane: "center" }));
    store.openView({ kind: "session", params: { id: "lead" } }, "center", { replace: true });
    expect(openedByAgent("center", store)).toBe(true);
    stop();
  });
});
