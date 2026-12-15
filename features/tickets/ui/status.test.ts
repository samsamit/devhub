// A session's status in the sessions feature's words; sessions and rooms pin the same.

import { expect, it } from "vite-plus/test";
import { SESSION_LABEL } from "./status.tsx";

it("labels session statuses in the sessions feature's words", () => {
  const labels = Object.entries(SESSION_LABEL).map(([status, label]) => `${status}: ${label}`);
  expect(labels.join(", ")).toBe(
    "starting: Starting, running: Running, waiting: Needs you, idle: Idle, stopped: Stopped, error: Error",
  );
});
