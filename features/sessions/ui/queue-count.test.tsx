// @vitest-environment happy-dom
// The sidebar's Needs you row (T-1): there only while something waits for the
// user, with its count; its shortcut in the tooltip, not as key caps.

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";

const waiting = vi.hoisted(() => {
  let count = 0;
  const listeners = new Set<() => void>();
  return {
    get: () => count,
    set: (next: number) => {
      count = next;
      for (const l of listeners) l();
    },
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
  };
});

vi.mock(import("./notifications.ts"), async (load) => {
  const { useSyncExternalStore } = await import("react");
  return {
    ...(await load()),
    useAttentionCount: () => useSyncExternalStore(waiting.subscribe, waiting.get, waiting.get),
  };
});

const { QueueCount } = await import("./NeedsYou.tsx");

afterEach(() => {
  cleanup();
  act(() => waiting.set(0));
});

const row = () => screen.queryByRole("button", { name: /^Needs you/ });

it("hides Needs you while nothing waits", () => {
  render(<QueueCount />);
  expect(row()).toBeNull();
});

it("shows Needs you with its count once a session waits, and hides it again when answered", () => {
  render(<QueueCount />);
  act(() => waiting.set(2));
  expect(row()?.getAttribute("aria-label")).toBe("Needs you: 2 sessions need you");
  expect(row()?.dataset.slot).toBe("sidebar-button");
  expect(row()?.querySelector("[data-queue-count]")?.textContent).toBe("2");
  act(() => waiting.set(0));
  expect(row()).toBeNull();
});

it("keeps its shortcut in the tooltip, without key caps", () => {
  act(() => waiting.set(1));
  render(<QueueCount />);
  const button = row()!;
  expect(button.getAttribute("title")).toMatch(/^Needs you \(.+\)$/);
  expect(button.querySelector("kbd")).toBeNull();
});
