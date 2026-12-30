import { describe, expect, it } from "vite-plus/test";
import type { Mark, SeriesRow } from "../contract.ts";
import { bandBucket, clusterMarks, lanesOf, peakSteps, toQuarters } from "./timeline.ts";

const H = 3_600_000;

describe("peakSteps", () => {
  it("keeps a burst shorter than a bucket at its peak", () => {
    const steps = [
      { at: 0, count: 0 },
      { at: 0.2 * H, count: 3 },
      { at: 0.3 * H, count: 1 },
      { at: 1.5 * H, count: 0 },
    ];
    expect(peakSteps(steps, 0, 3 * H, H)).toEqual([
      { at: 0, count: 3 },
      { at: H, count: 1 },
      { at: 2 * H, count: 0 },
    ]);
  });

  it("does not carry a count that ended exactly where a bucket starts", () => {
    const steps = [
      { at: 0, count: 2 },
      { at: H, count: 0 },
    ];
    expect(peakSteps(steps, 0, 2 * H, H).map((s) => s.count)).toEqual([2, 0]);
  });

  it("merges buckets of one count into one step", () => {
    expect(peakSteps([{ at: 0, count: 1 }], 0, 3 * H, H)).toEqual([{ at: 0, count: 1 }]);
  });

  it("draws a week in buckets of at least 15 minutes, about 240 across", () => {
    expect(bandBucket({ from: 0, to: H })).toBe(15 * 60_000);
    expect(bandBucket({ from: 0, to: 7 * 24 * H })).toBe(45 * 60_000);
  });
});

describe("clusterMarks", () => {
  const mark = (kind: Mark["kind"], at: number, ok = true): Mark => ({
    kind,
    at: new Date(at).toISOString(),
    label: `${kind} at ${at}`,
    ok,
    ref: null,
  });

  it("gathers close marks of one kind into one glyph, and keeps kinds apart", () => {
    const range = { from: 0, to: 120 * H };
    const clusters = clusterMarks(
      [mark("pr", 0.1 * H), mark("pr", 0.5 * H), mark("ticket", 0.4 * H), mark("pr", 50 * H)],
      range,
    );
    expect(clusters.map((c) => [c.kind, c.marks.length])).toEqual([
      ["pr", 2],
      ["ticket", 1],
      ["pr", 1],
    ]);
  });

  it("marks a cluster failed when any mark in it failed", () => {
    const [c] = clusterMarks([mark("run", H), mark("run", H + 1, false)], { from: 0, to: 120 * H });
    expect(c!.ok).toBe(false);
  });
});

describe("lanesOf by session", () => {
  it("scales the whole project's lane on its own, and the sessions' lanes to the busiest session", () => {
    const at = (h: number) => new Date(h * H).toISOString();
    const span = (sessionId: string, from: number, to: number) => ({
      sessionId,
      parentId: null,
      title: sessionId,
      status: "running",
      from: at(from),
      to: at(to),
    });
    const row = {
      id: "p",
      name: "acme",
      spans: [span("a", 1, 3), span("b", 1, 3), span("c", 1, 3), span("d", 5, 6)],
      cost: [],
      sessionsStarted: [],
      ticketsOpened: null,
      ticketsDone: null,
      prsMerged: null,
      marks: [],
      unavailable: [],
    } as unknown as SeriesRow;
    const { lanes, yMax } = lanesOf([row], "sessions", { from: 0, to: 24 * H }, 24 * H);
    expect(lanes[0]!.scale).toBe(3);
    expect(yMax).toBe(1);
  });
});

it("widens a dragged stretch to the quarters cost is kept in", () => {
  const t = (time: string) => Date.parse(`2026-12-20T${time}:00.000Z`);
  expect(toQuarters(t("08:07"), t("09:31"))).toEqual({ from: t("08:00"), to: t("09:45") });
});
