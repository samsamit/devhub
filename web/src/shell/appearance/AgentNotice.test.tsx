// @vitest-environment happy-dom
// Every window says when an agent changed the appearance, with Undo (ADR 0010).

import {
  closeSettings,
  DEFAULT_APPEARANCE,
  latestAppearance,
  openSettings,
  SETTINGS_APPEARANCE,
  type AppearanceEvent,
} from "@dev-hub/core/client";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { AgentAppearanceNotice, dismissNotice, NOTICE_MS } from "./AgentNotice.tsx";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  latestAppearance.set(null);
  dismissNotice();
});

const change = (revision: number, by: AppearanceEvent["by"]): AppearanceEvent => ({
  type: "hub.appearance",
  revision,
  appearance: { ...DEFAULT_APPEARANCE, mode: "dark" },
  by,
  at: "2026-12-11T10:00:00.000Z",
});

it("tells of an agent's change and undoes exactly that one", async () => {
  const fetch = vi.fn(async () =>
    Response.json({
      ok: true,
      output: { revision: 8, appearance: DEFAULT_APPEARANCE, changed: true, failing: [] },
    }),
  );
  vi.stubGlobal("fetch", fetch);
  render(<AgentAppearanceNotice />);
  act(() => latestAppearance.set(change(7, { kind: "agent", session: "s-1" })));
  expect(screen.getByRole("status").textContent).toContain("An agent changed the appearance");
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe("/api/verbs/hub.undoAppearance");
  expect(JSON.parse(init.body as string)).toEqual({ revision: 6, current: 7 });
});

it("says nothing of the person's own change, and goes after a while", () => {
  vi.useFakeTimers();
  render(<AgentAppearanceNotice />);
  act(() => latestAppearance.set(change(3, { kind: "person" })));
  expect(screen.queryByRole("status")).toBeNull();
  act(() => latestAppearance.set(change(4, { kind: "agent", session: null })));
  expect(screen.getByRole("status")).toBeTruthy();
  act(() => {
    vi.advanceTimersByTime(NOTICE_MS + 1);
  });
  expect(screen.queryByRole("status")).toBeNull();
});

it("names the refusal when the appearance changed since", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({ ok: false, error: "the appearance changed since revision 5 (now 6)" }),
    ),
  );
  render(<AgentAppearanceNotice />);
  act(() => latestAppearance.set(change(5, { kind: "agent", session: null })));
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(await screen.findByText(/changed since revision 5/)).toBeTruthy();
});

it("undoes an agent's run of changes back to before its first", async () => {
  const fetch = vi.fn(async () =>
    Response.json({
      ok: true,
      output: { revision: 9, appearance: DEFAULT_APPEARANCE, changed: true, failing: [] },
    }),
  );
  vi.stubGlobal("fetch", fetch);
  render(<AgentAppearanceNotice />);
  act(() => latestAppearance.set(change(5, { kind: "agent", session: null })));
  act(() => latestAppearance.set(change(6, { kind: "agent", session: null })));
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  expect(JSON.parse(init.body as string)).toEqual({ revision: 4, current: 6 });
});

it("shows a new agent change again after Keep it", () => {
  render(<AgentAppearanceNotice />);
  act(() => latestAppearance.set(change(2, { kind: "agent", session: null })));
  fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
  expect(screen.queryByRole("status")).toBeNull();
  act(() => latestAppearance.set(change(3, { kind: "agent", session: null })));
  expect(screen.getByRole("status")).toBeTruthy();
});

it("draws inside Settings while it is open, and not outside", () => {
  openSettings(SETTINGS_APPEARANCE);
  try {
    render(
      <>
        <AgentAppearanceNotice />
        <AgentAppearanceNotice place="settings" />
      </>,
    );
    act(() => latestAppearance.set(change(2, { kind: "agent", session: null })));
    expect(screen.getAllByRole("status")).toHaveLength(1);
    // Open Appearance is for the shell's copy only: Settings is open already.
    expect(screen.queryByRole("button", { name: "Open Appearance" })).toBeNull();
  } finally {
    act(() => closeSettings({ discard: true }));
  }
});
