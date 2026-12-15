// A member's status in the sessions feature's words; sessions and tickets pin the same.

import { expect, it } from "vite-plus/test";
import { SESSION_STATUS } from "./status.ts";

it("labels session statuses in the sessions feature's words", () => {
  const labels = Object.entries(SESSION_STATUS).map(([status, t]) => `${status}: ${t.label}`);
  expect(labels.join(", ")).toBe(
    "starting: Starting, running: Running, waiting: Needs you, idle: Idle, stopped: Stopped, error: Error",
  );
});
