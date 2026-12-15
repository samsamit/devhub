import { describe, expect, it } from "vite-plus/test";
import type { Run } from "../contract.ts";
import { conditionText, diffOf, sentenceOf } from "./apply.ts";
import { sessionMark, ticketMark } from "./marks.ts";

const NOW = Date.parse("2026-12-14T12:00:00Z");
const run = (id: string, at: string, over: Partial<Run> = {}): Run => ({
  id,
  triggerId: "t1",
  projectId: "p1",
  at,
  itemKind: "ticket",
  itemId: "tk1",
  itemLabel: "T-1 x",
  depth: 0,
  outcome: "done",
  note: "",
  actions: [],
  ...over,
});
const acted = (type: string, sessionIds: string[], outcome = "done") =>
  ({ type, outcome, note: "ok", sessionIds }) as Run["actions"][number];

describe("session marks", () => {
  const runs = [
    run("r2", "2026-12-13T00:00:00Z", { actions: [acted("stopSessions", ["s1"])] }),
    run("r1", "2026-12-12T00:00:00Z", { actions: [acted("archiveSessions", ["s1", "s2"])] }),
  ];
  it("names the latest run that stopped or archived the session", () => {
    expect(sessionMark(runs, "s1", NOW)).toMatchObject({ runId: "r2", verb: "Stopped" });
    expect(sessionMark(runs, "s2", NOW)).toMatchObject({ runId: "r1", verb: "Archived" });
    expect(sessionMark(runs, "s3", NOW)).toBeUndefined();
  });
  it("names the trigger that started a session", () => {
    const started = run("r3", "2026-12-13T06:00:00Z", {
      actions: [acted("startSession", ["job1"])],
    });
    expect(sessionMark([started], "job1", NOW)).toMatchObject({ runId: "r3", verb: "Started" });
  });
  it("lets a mark go after a week", () => {
    expect(sessionMark(runs, "s2", NOW + 8 * 86_400_000)).toBeUndefined();
  });
});

describe("ticket marks", () => {
  it("shows a run that acted on the ticket in the last week", () => {
    const r = run("r1", "2026-12-10T00:00:00Z", { actions: [acted("stopSessions", [])] });
    expect(ticketMark([r], "tk1", NOW)?.id).toBe("r1");
    expect(ticketMark([r], "other", NOW)).toBeUndefined();
    expect(ticketMark([r], "tk1", NOW + 5 * 86_400_000)).toBeUndefined();
    expect(
      ticketMark(
        [run("r3", "2026-12-13T00:00:00Z", { actions: [acted("stopSessions", [], "skipped")] })],
        "tk1",
        NOW,
      ),
    ).toBeUndefined();
  });
});

describe("the session kind in words", () => {
  it("reads as a sentence about the session itself", () => {
    const t = {
      kind: "session",
      heldForMin: 240,
      conditions: [
        { on: "status", is: "idle" },
        { on: "who", is: "project session" },
      ],
      actions: [{ type: "stopSessions" as const }],
    };
    expect(sentenceOf(t)).toBe(
      "When a session has been idle and has been project session for 4 hours, stop it.",
    );
    expect(
      sentenceOf({ ...t, actions: [{ type: "archiveSessions" as const, includeWaiting: true }] }),
    ).toMatch(/archive it, even if it waits for me/);
    expect(conditionText({ on: "status", is: "idle" }, {}, "session")).toBe("Session is idle");
    expect(
      diffOf(null, { kind: "session", actions: [{ type: "archiveSessions" }] }, ["actions"])[0]!
        .now,
    ).toEqual(["Archive it"]);
  });
});
