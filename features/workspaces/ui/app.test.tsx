// @vitest-environment happy-dom
// A workspace's app in the browser (workspace-app.md 3, 4): one store per
// ticket fed by workspaces.app and its event, one poller while a chip is on
// screen, and the chip in the header, the Work tab and on a card; verbs faked.

import type { HubEvent } from "@dev-hub/core/client";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { AppReading, WorkspaceApp } from "../contract.ts";

const hub = vi.hoisted(() => ({
  calls: [] as { name: string; input: any }[],
  readings: [] as unknown[],
  listeners: new Set<(e: HubEvent) => void>(),
  reconnect: null as (() => void) | null,
  fail: null as string | null,
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string, input: any) => {
      hub.calls.push({ name, input });
      if (name === "workspaces.app" && hub.fail) {
        const message = hub.fail;
        hub.fail = null;
        throw new Error(message);
      }
      if (name === "workspaces.app") return { projects: [{ id: "p1", apps: hub.readings }] };
      return {};
    },
    listenToHub: (l: { onEvent: (e: HubEvent) => void; onReconnect?: () => void }) => {
      hub.listeners.add(l.onEvent);
      hub.reconnect = l.onReconnect ?? null;
      return () => hub.listeners.delete(l.onEvent);
    },
  };
});

const { applyApp, appStore, mergeReadings } = await import("./app-data.ts");
const { AppHeaderChip, AppLine, AppPart, appActions } = await import("./AppChip.tsx");

function reading(app: Partial<WorkspaceApp> | null, over: Partial<AppReading> = {}): AppReading {
  return {
    projectId: "p1",
    workspaceId: "w1",
    ticketId: "t1",
    app: app && { state: "running", detail: null, urls: [], ...app },
    checkedAt: new Date().toISOString(),
    current: true,
    error: null,
    ...over,
  };
}
const RUNNING = {
  state: "running" as const,
  urls: [{ url: "https://acme-1.localhost", label: "App" }],
};
const appCalls = () => hub.calls.filter((c) => c.name === "workspaces.app");
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  hub.calls = [];
  hub.readings = [reading(RUNNING)];
  appStore.reset({ items: new Map(), ids: [] });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("keeps a ticket's item when only its check time changed; drops it with its workspace", () => {
  const first = mergeReadings(appStore.getState(), [reading(RUNNING)]);
  const again = mergeReadings(first, [reading(RUNNING, { checkedAt: "2026-12-18T11:01:00Z" })]);
  expect(again.items.get("t1")).toBe(first.items.get("t1"));
  const failed = applyApp(again, { type: "workspaces.app", ...reading({ state: "failed" }) });
  expect(failed.items.get("t1")?.app?.state).toBe("failed");
  const gone = applyApp(failed, {
    type: "workspaces.removed",
    projectId: "p1",
    workspaceId: "w1",
    ticketId: "t1",
  });
  expect(gone.items.has("t1")).toBe(false);
  expect(applyApp(failed, { type: "projects.removed", id: "p1" }).items.has("t1")).toBe(false);
  // Every project's answer is the whole: a ticket missing from it goes.
  expect(mergeReadings(failed, [reading(RUNNING, { ticketId: "t2" })], true).ids).toEqual(["t2"]);
  expect(applyApp(failed, { type: "workspaces.setting", projectId: "p1" }).items.has("t1")).toBe(
    false,
  );
});

it("a running app's header chip opens its URL; any other checks again", async () => {
  render(<AppHeaderChip id="t1" passive={false} />);
  await settle();
  const link = screen.getByRole("link", { name: /App running/ });
  expect(link.getAttribute("href")).toBe("https://acme-1.localhost");
  expect(link.getAttribute("target")).toBe("_blank");
  expect(link.getAttribute("rel")).toContain("noreferrer");
  expect(link.getAttribute("title")).toMatch(/acme-1\.localhost/);

  act(() => {
    for (const l of hub.listeners)
      l({ type: "workspaces.app", ...reading({ state: "starting", detail: "deploying 3m" }) });
    appStore.flush();
  });
  const check = screen.getByRole("button", { name: /App starting.*check again/i });
  expect(check.getAttribute("title")).toMatch(/deploying 3m/);
  fireEvent.click(check);
  expect(appCalls().at(-1)?.input).toEqual({ projectId: "p1", ticketId: "t1", refresh: true });
});

it("never links a URL that isn't http(s), and says when the state isn't current", async () => {
  hub.readings = [
    reading(
      { state: "running", urls: [{ url: "javascript:alert(1)", label: null }] },
      { current: false, error: "docker is down" },
    ),
  ];
  render(<AppHeaderChip id="t1" passive={false} />);
  await settle();
  expect(screen.queryByRole("link")).toBeNull();
  const chip = screen.getByRole("button", { name: /App running \(last known\)/ });
  expect(chip.getAttribute("title")).toMatch(/docker is down/);
});

it("the Work tab lists the URLs while running, with Check again", async () => {
  hub.readings = [
    reading({
      state: "running",
      detail: "up 2h",
      urls: [
        { url: "https://acme-1.localhost", label: "App" },
        { url: "https://api.acme-1.localhost", label: "API" },
      ],
    }),
  ];
  render(<AppLine ticketId="t1" />);
  await settle();
  expect(screen.getByText("up 2h")).toBeTruthy();
  expect(screen.getByRole("link", { name: "API" }).getAttribute("href")).toBe(
    "https://api.acme-1.localhost",
  );
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  expect(appCalls().at(-1)?.input.refresh).toBe(true);
  await settle();
  hub.fail = "the workspace command's status failed";
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  await settle();
  expect(screen.getByRole("alert").textContent).toMatch(/status failed/);
});

it("a card shows nothing while stopped, and its words for the tooltip", async () => {
  hub.readings = [reading({ state: "stopped" })];
  const { container, rerender } = render(
    <AppPart id="t1" passive form="full" size="xs" tone="auto" />,
  );
  await settle();
  expect(container.textContent).toBe("");
  act(() => {
    appStore.reset(mergeReadings(appStore.getState(), [reading({ state: "failed" })]));
  });
  rerender(<AppPart id="t1" passive form="words" size="xs" tone="auto" />);
  expect(container.textContent).toBe("App failed");
  expect(screen.queryByRole("button")).toBeNull();
});

it("a running app's card chip opens its URL in a new tab, never the ticket (T-111)", async () => {
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const card = vi.fn();
  const keys = vi.fn();
  const menu = vi.fn();
  render(
    <div role="button" onClick={card} onKeyDown={keys} onContextMenu={menu}>
      <AppPart id="t1" passive form="full" size="xs" tone="auto" />
    </div>,
  );
  await settle();
  const link = screen.getByRole("link", { name: /App running: open https:\/\/acme-1\.localhost/ });
  expect(link.tabIndex).toBe(0);
  expect(link.getAttribute("title")).toMatch(/App running\nApp: https:\/\/acme-1\.localhost/);
  fireEvent.click(link);
  expect(open).toHaveBeenCalledWith("https://acme-1.localhost", "_blank", "noopener,noreferrer");
  fireEvent.keyDown(link, { key: "Enter" });
  expect(open).toHaveBeenCalledTimes(2);
  const space = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
  link.dispatchEvent(space);
  expect(space.defaultPrevented).toBe(true);
  expect(card).not.toHaveBeenCalled();
  expect(keys).not.toHaveBeenCalled();
  // The chip has no menu of its own: right-click opens the row's (the ticket's).
  fireEvent.contextMenu(link);
  expect(menu).toHaveBeenCalledTimes(1);

  // Starting or failed has nothing to open: passive, so a click opens the ticket.
  act(() => {
    appStore.reset(mergeReadings(appStore.getState(), [reading({ state: "failed" })]));
  });
  expect(screen.queryByRole("link")).toBeNull();
  fireEvent.click(screen.getByText("App failed"));
  expect(card).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledTimes(2);
});

it("a ticket's menus offer Open app while it runs, for those the chip can't reach (T-111)", () => {
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  appStore.reset(mergeReadings(appStore.getState(), [reading(RUNNING)]));
  const [entry, ...rest] = appActions("t1");
  expect(rest).toEqual([]);
  expect(entry).toMatchObject({ type: "item", label: "Open app (https://acme-1.localhost)" });
  if (entry?.type === "item") entry.onSelect();
  expect(open).toHaveBeenCalledWith("https://acme-1.localhost", "_blank", "noopener,noreferrer");
  appStore.reset(mergeReadings(appStore.getState(), [reading({ state: "starting" })]));
  expect(appActions("t1")).toEqual([]);
  expect(appActions("t-none")).toEqual([]);
});

it("a compact card chip stays a link; a running app with no web URL stays passive", async () => {
  render(<AppPart id="t1" passive form="compact" size="xs" tone="auto" />);
  await settle();
  expect(screen.getByRole("link", { name: /App running: open/ })).toBeTruthy();
  act(() => {
    appStore.reset(
      mergeReadings(appStore.getState(), [
        reading({ state: "running", urls: [{ url: "javascript:alert(1)", label: null }] }),
      ]),
    );
  });
  expect(screen.queryByRole("link")).toBeNull();
});

it("polls every minute while a chip is on screen and the page visible, sooner while starting", async () => {
  // One poller for the tab, however many chips.
  const view = render(
    <>
      <AppPart id="t1" passive form="full" size="xs" tone="auto" />
      <AppPart id="t2" passive form="full" size="xs" tone="auto" />
    </>,
  );
  await settle();
  expect(appCalls()).toHaveLength(1);
  await act(async () => hub.reconnect?.());
  expect(appCalls()).toHaveLength(2);
  hub.calls = [];
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(appCalls()).toHaveLength(1);
  hub.calls = [{ name: "workspaces.app", input: {} }];
  expect(appCalls()[0]!.input).toEqual({});
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(appCalls()).toHaveLength(2);
  Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
  await act(() => vi.advanceTimersByTimeAsync(120_000));
  expect(appCalls()).toHaveLength(2);
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
  expect(appCalls()).toHaveLength(3);
  hub.readings = [reading({ state: "starting" })];
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  await act(() => vi.advanceTimersByTimeAsync(15_000));
  expect(appCalls()).toHaveLength(5);
  view.unmount();
  await act(() => vi.advanceTimersByTimeAsync(120_000));
  expect(appCalls()).toHaveLength(5);
});
