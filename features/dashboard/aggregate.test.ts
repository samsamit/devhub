import { describe, expect, it, vi } from "vite-plus/test";
import {
  agentHours,
  allMarks,
  before,
  bucketsOf,
  comparedTo,
  concurrency,
  countPerBucket,
  known,
  peak,
  peakPerBucket,
  rangeOf,
  totals,
} from "./aggregate.ts";
import type { SeriesRow } from "./contract.ts";

const t = (iso: string) => Date.parse(iso);
const span = (sessionId: string, from: string, to: string | null) => ({
  sessionId,
  from: `2026-12-20T${from}:00.000Z`,
  to: to === null ? null : `2026-12-20T${to}:00.000Z`,
});
const FROM = t("2026-12-20T00:00:00.000Z");
const TO = t("2026-12-21T00:00:00.000Z");
const NOW = t("2026-12-20T12:00:00.000Z");

describe("agents at work over time", () => {
  const spans = [
    span("a", "08:00", "10:00"),
    span("b", "09:00", "11:00"),
    span("c", "11:30", null),
  ];

  it("steps up and down as sessions start and end; an open span runs until now", () => {
    expect(concurrency(spans, FROM, TO, NOW).map((s) => s.count)).toEqual([0, 1, 2, 1, 0, 1, 0]);
    expect(peak(concurrency(spans, FROM, TO, NOW))).toEqual({
      count: 2,
      at: t("2026-12-20T09:00:00.000Z"),
    });
  });

  it("adds up hours of work, counting one session's overlapping spans once", () => {
    expect(agentHours(spans, FROM, TO, NOW)).toBeCloseTo(4.5);
    expect(
      agentHours([span("a", "08:00", "10:00"), span("a", "09:00", "10:30")], FROM, TO, NOW),
    ).toBeCloseTo(2.5);
  });

  it("gives each bucket the most at once in it", () => {
    const buckets = bucketsOf({ from: FROM, to: TO }).slice(8, 12);
    expect(peakPerBucket(concurrency(spans, FROM, TO, NOW), buckets)).toEqual([1, 2, 1, 1]);
  });
});

describe("ranges and buckets in the viewer's zone", () => {
  it("makes today hourly and 7 days daily, ending with today", () => {
    const now = new Date(2026, 11, 21, 15, 30).getTime();
    expect(bucketsOf(rangeOf("today", now))).toHaveLength(24);
    const week = rangeOf("7d", now);
    expect(bucketsOf(week)).toHaveLength(7);
    expect(week.to).toBe(new Date(2026, 11, 22).getTime());
  });

  it("counts a custom range's last day in", () => {
    const r = rangeOf("custom", 0, { from: "2026-12-01", to: "2026-12-03" });
    expect(bucketsOf(r)).toHaveLength(3);
  });

  it("cuts a custom range to 62 days, so what is drawn is what is read", () => {
    const r = rangeOf("custom", 0, { from: "2026-01-01", to: "2026-06-30" });
    expect(bucketsOf(r)).toHaveLength(62);
  });

  it("puts each time in its bucket and leaves out times outside", () => {
    const buckets = bucketsOf({ from: FROM, to: TO });
    const counts = countPerBucket(
      ["2026-12-20T08:10:00.000Z", "2026-12-20T08:50:00.000Z", "2026-12-22T08:00:00.000Z"],
      buckets,
    );
    expect(counts[8]).toBe(2);
    expect(counts.reduce((a, b) => a + b)).toBe(2);
  });
});

describe("the period before", () => {
  it("is compared up to the same moment while the range runs, and in full once it is over", () => {
    const now = new Date(2026, 11, 23, 11, 15).getTime();
    const today = rangeOf("today", now);
    expect(before(today).from).toBe(new Date(2026, 11, 22).getTime());
    expect(comparedTo(today, now)).toBe(new Date(2026, 11, 22, 11, 15).getTime());
    expect(comparedTo(rangeOf("7d", now), now)).toBe(new Date(2026, 11, 16, 11, 15).getTime());
    const past = rangeOf("custom", now, { from: "2026-12-10", to: "2026-12-11" });
    expect(comparedTo(past, now)).toBe(past.from);
  });

  it("starts at local midnight across a clock change", () => {
    vi.stubEnv("TZ", "Europe/Helsinki");
    try {
      // 30 days back from here crosses the end of summer time, 25 October.
      const range = rangeOf("30d", new Date(2026, 10, 10, 12).getTime());
      expect(before(range).from).toBe(new Date(2026, 8, 12).getTime());
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

it("gives no number for a bucket to come, before recording began, or after what was read", () => {
  const buckets = bucketsOf({ from: FROM, to: TO }).slice(0, 6);
  const hour = (n: number) => FROM + n * 3_600_000;
  // Recorded from 01:30, read up to 03:30, now 04:30.
  expect(known([0, 1, 2, 3, 4, 5], buckets, hour(4.5), hour(1.5), hour(3.5))).toEqual([
    null,
    1,
    2,
    3,
    null,
    null,
  ]);
});

describe("totals of several projects", () => {
  const row = (id: string, over: Partial<SeriesRow> = {}): SeriesRow => ({
    id,
    name: id,
    spans: [],
    sessionsSince: "2026-12-01T00:00:00.000Z",
    cost: [],
    sessionsStarted: [],
    ticketsOpened: [],
    ticketsDone: [],
    ticketsSince: "2026-12-01T00:00:00.000Z",
    prsMerged: [],
    prsReadTo: null,
    marks: [],
    runsSince: null,
    unavailable: [],
    ...over,
  });
  const pr = { key: "acme/web#7", at: "2026-12-20T10:00:00.000Z" };
  const mark = {
    kind: "pr" as const,
    at: pr.at,
    label: "#7",
    ok: true,
    ref: { kind: "pr" as const, id: "u7" },
  };

  it("counts a PR in a repo two projects share once", () => {
    const rows = [
      row("a", { prsMerged: [pr], marks: [mark] }),
      row("b", { prsMerged: [pr], marks: [mark] }),
    ];
    expect(totals(rows, FROM, TO, NOW).prsMerged).toBe(1);
    expect(allMarks(rows)).toHaveLength(1);
  });

  it("counts agents at once across projects together", () => {
    const at = (sessionId: string) => ({
      ...span(sessionId, "08:00", "09:00"),
      parentId: null,
      title: null,
      status: "running",
    });
    const rows = [row("a", { spans: [at("x")] }), row("b", { spans: [at("y")] })];
    expect(totals(rows, FROM, TO, NOW).peak?.count).toBe(2);
  });

  it("counts only what falls in the time asked for, though the rows hold more", () => {
    const at = (hour: string) => `2026-12-20T${hour}:00:00.000Z`;
    const rows = [
      row("a", {
        sessionsStarted: [at("08"), at("20")],
        ticketsDone: [at("08"), at("20")],
        prsMerged: [
          { key: "acme/web#1", at: at("08") },
          { key: "acme/web#2", at: at("20") },
        ],
        cost: [
          { bucket: at("08"), provider: null, usd: 1 },
          { bucket: at("20"), provider: null, usd: 5 },
        ],
      }),
    ];
    expect(totals(rows, FROM, t(at("12")), NOW)).toMatchObject({
      sessionsStarted: 1,
      ticketsDone: 1,
      prsMerged: 1,
      costUsd: 1,
    });
    // A cut inside a 15-minute cost bucket takes its share of it.
    expect(totals(rows, FROM, t("2026-12-20T08:05:00.000Z"), NOW).costUsd).toBeCloseTo(1 / 3);
  });

  it("counts a session that failed twice once, and a subagent's failure not at all", () => {
    const error = (sessionId: string, from: string, parentId: string | null = null) => ({
      ...span(sessionId, from, null),
      parentId,
      title: null,
      status: "error",
    });
    const spans = [error("a", "08:00"), error("a", "09:00"), error("a1", "09:00", "a")];
    expect(totals([row("p", { spans })], FROM, TO, NOW).failed).toBe(1);
  });

  it("is null for a series no project has (its feature is off)", () => {
    const rows = [row("a", { ticketsDone: null, prsMerged: null })];
    expect(totals(rows, FROM, TO, NOW)).toMatchObject({ ticketsDone: null, prsMerged: null });
  });
});
