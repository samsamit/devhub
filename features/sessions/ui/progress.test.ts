// What a subagent's row says it is doing (chat.ts SubagentProgress).

import { describe, expect, it } from "vite-plus/test";
import type { SessionSummary } from "../chat.ts";
import { progressDetail, progressLine } from "./progress.tsx";

const progress = {
  summary: null as string | null,
  activity: "Reading a.txt" as string | null,
  lastToolName: "Read",
  totalTokens: 6925,
  toolUses: 3,
  durationMs: 31066,
};
const sub = (patch: Partial<SessionSummary>) =>
  ({ kind: "subagent", status: "running", progress, ...patch }) as SessionSummary;

describe("progressLine", () => {
  it("is Claude Code's written summary when there is one, else what the last tool call does", () => {
    expect(progressLine(sub({}))).toBe("Reading a.txt");
    expect(
      progressLine(sub({ progress: { ...progress, summary: "Checking the auth module" } })),
    ).toBe("Checking the auth module");
  });

  it("is the fresher of the two: a tool call after the written summary shows over it", () => {
    const both = { ...progress, summary: "Checking the auth module" };
    expect(progressLine(sub({ progress: { ...both, latest: "activity" } }))).toBe("Reading a.txt");
    expect(progressLine(sub({ progress: { ...both, latest: "summary" } }))).toBe(
      "Checking the auth module",
    );
    // A tool call with nothing to say leaves the summary.
    expect(progressLine(sub({ progress: { ...both, activity: null, latest: "activity" } }))).toBe(
      "Checking the auth module",
    );
  });

  it("shows only while the subagent works: a finished one's last report is the past", () => {
    for (const status of ["idle", "stopped", "error", "waiting"] as const) {
      expect(progressLine(sub({ status }))).toBeNull();
    }
    expect(progressLine(sub({ status: "starting" }))).toBe("Reading a.txt");
  });

  it("is nothing before the first report, and for a session that isn't loaded", () => {
    expect(progressLine(sub({ progress: null }))).toBeNull();
    expect(progressLine(sub({ progress: undefined }))).toBeNull();
    expect(progressLine(sub({ progress: { ...progress, activity: null } }))).toBeNull();
    expect(progressLine(undefined)).toBeNull();
  });
});

describe("progressDetail", () => {
  it("gives the counts, and the last tool call when the line is the written summary", () => {
    expect(progressDetail(sub({}))).toBe("3 tool calls · 6.9k tokens · 31.1 s");
    expect(
      progressDetail(sub({ progress: { ...progress, summary: "Checking auth", toolUses: 1 } })),
    ).toBe("Now: Reading a.txt\n1 tool call · 6.9k tokens · 31.1 s");
    expect(progressDetail(sub({ progress: null }))).toBe("");
  });

  it("gives the written summary when the line is the fresher tool call", () => {
    expect(
      progressDetail(
        sub({ progress: { ...progress, summary: "Checking auth", latest: "activity" } }),
      ),
    ).toBe("Summary: Checking auth\n3 tool calls · 6.9k tokens · 31.1 s");
  });
});
