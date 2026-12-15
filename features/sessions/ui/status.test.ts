// A session's status words; rooms and tickets copy them and pin the same.

import { expect, it } from "vite-plus/test";
import { canStopSession, statusLabel } from "./status.tsx";

it("labels every session status", () => {
  const statuses = ["starting", "running", "waiting", "idle", "stopped", "error"] as const;
  expect(statuses.map((status) => `${status}: ${statusLabel(status)}`).join(", ")).toBe(
    "starting: Starting, running: Running, waiting: Needs you, idle: Idle, stopped: Stopped, error: Error",
  );
});

it("offers Stop while a turn runs, and for an idle or failed session whose process still runs", () => {
  expect(canStopSession({ status: "running" })).toBe(true);
  expect(canStopSession({ status: "waiting", live: false })).toBe(true);
  expect(canStopSession({ status: "idle", live: true })).toBe(true);
  expect(canStopSession({ status: "error", live: true })).toBe(true);
  // No process: nothing to stop (after a restart, or before the first message).
  expect(canStopSession({ status: "idle", live: false })).toBe(false);
  expect(canStopSession({ status: "idle" })).toBe(false);
  expect(canStopSession({ status: "stopped", live: false })).toBe(false);
});
