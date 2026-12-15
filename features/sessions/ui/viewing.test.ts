// @vitest-environment happy-dom
// A window's own report of what it shows (T-56, notifications.ts): the
// session views in its panes while it has focus, none once it blurs or goes.

import { afterAll, expect, it, vi } from "vite-plus/test";

type Report = { window: string; ids: string[]; byAgent?: string[] };
const calls: { name: string; input: Report }[] = [];
vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string, input: Report) => {
      calls.push({ name, input });
      return {};
    },
  };
});

import type { HubListener } from "@dev-hub/core/client";

const { followViewRequests, layoutStore } = await import("@dev-hub/core/client");
const { startNotifications } = await import("./notifications.ts");

afterAll(() => {
  layoutStore.closeView("center");
  layoutStore.closeView("right");
});

const reports = () => calls.filter((c) => c.name === "sessions.viewing").map((c) => c.input.ids);

it("reports the sessions in its panes while focused, and none when it blurs or goes", () => {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  startNotifications();
  layoutStore.openView({ kind: "session", params: { id: "s1" } }, "center");
  layoutStore.openView({ kind: "session", params: { id: "s2" } }, "right");
  expect(reports().at(-1)).toEqual(["s1", "s2"]);
  // Nothing new to say: no call.
  const before = calls.length;
  window.dispatchEvent(new Event("focus"));
  expect(calls.length).toBe(before);

  focus.mockReturnValue(false);
  window.dispatchEvent(new Event("blur"));
  expect(reports().at(-1)).toEqual([]);

  focus.mockReturnValue(true);
  window.dispatchEvent(new Event("focus"));
  expect(reports().at(-1)).toEqual(["s1", "s2"]);
  window.dispatchEvent(new Event("pagehide"));
  expect(reports().at(-1)).toEqual([]);
  // Every report carries this window's one id.
  expect(new Set(calls.map((c) => c.input.window)).size).toBe(1);
});

it("names the sessions only a view an agent opened shows (T-68)", () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  startNotifications();
  // A page that loads with nothing open.
  layoutStore.closeView("center");
  layoutStore.closeView("right");
  let listener: HubListener | undefined;
  const stop = followViewRequests((l) => {
    listener = l;
    return () => {};
  });
  layoutStore.openView({ kind: "session", params: { id: "s1" } }, "center");
  listener?.onEvent({ type: "hub.openView", kind: "session", params: { id: "s3" } });
  expect(calls.at(-1)?.input).toMatchObject({ ids: ["s1", "s3"], byAgent: ["s3"] });
  // The person opens it in their own pane too: theirs.
  layoutStore.openView({ kind: "session", params: { id: "s3" } }, "center");
  expect(calls.at(-1)?.input).toEqual({ window: expect.any(String), ids: ["s3"] });
  stop();
});
