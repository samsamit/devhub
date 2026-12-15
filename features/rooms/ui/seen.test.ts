// @vitest-environment happy-dom
// What the person saw of a room, shared by its log and its sidebar row (room-view.md 8).

import { beforeEach, expect, it } from "vite-plus/test";
import { renderHook, act } from "@testing-library/react";
import { markSeen, seenOf, unreadForYou, useSeen } from "./seen.ts";

beforeEach(() => localStorage.clear());

it("keeps the last seq seen per room, and tells its readers when it moves", () => {
  const { result } = renderHook(() => useSeen("r1"));
  expect(result.current).toBeNull();
  act(() => markSeen("r1", 4));
  expect(result.current).toBe(4);
  expect(seenOf("r1")).toBe(4);
  expect(seenOf("r2")).toBeNull();
});

it("marks a message for the person after what they saw, also in a room they never opened", () => {
  expect(unreadForYou(null, null)).toBe(false);
  expect(unreadForYou(3, null)).toBe(true);
  expect(unreadForYou(3, 2)).toBe(true);
  expect(unreadForYou(3, 3)).toBe(false);
  expect(unreadForYou(3, 9)).toBe(false);
});
