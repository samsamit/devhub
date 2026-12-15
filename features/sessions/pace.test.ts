import { describe, expect, it } from "vite-plus/test";
import { addReadings, paceOf, type Readings } from "./pace.ts";
import { emptyLimits, type LimitWindow } from "./usage.ts";

const HOUR = 3_600_000;
const START = Date.parse("2026-12-15T09:00:00.000Z");
/** `hours` after the five-hour window started. */
const at = (hours: number) => START + hours * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();
const win = (utilization: number | null, readAt: number, resetsAt = at(5)): LimitWindow => ({
  utilization,
  resetsAt: iso(resetsAt),
  status: "allowed",
  readAt: iso(readAt),
  reset: false,
});
/** The history after five-hour readings of [hours, percent]. */
const history = (...readings: [number, number][]) =>
  readings.reduce<Readings>(
    (all, [h, percent]) => addReadings(all, { ...emptyLimits, fiveHour: win(percent, at(h)) }),
    {},
  );

describe("the pace since a window started", () => {
  it("projects the share at reset, and when it runs out if that is over 100%", () => {
    expect(paceOf("five_hour", win(46, at(2.5)), undefined, at(2.5))?.overall).toEqual({
      percent: 92,
      runsOutAt: null,
    });
    // 68% in 2 h is 34% an hour: the other 32% lasts 0.94 h.
    const over = paceOf("five_hour", win(68, at(2)), undefined, at(2))!.overall;
    expect(over.percent).toBeCloseTo(170);
    expect(over.runsOutAt).toBeCloseTo(at(100 / 34), -1);
    expect(paceOf("five_hour", win(0, at(2)), undefined, at(2))?.overall).toEqual({
      percent: 0,
      runsOutAt: null,
    });
  });

  it("takes any window but the five-hour one as seven days long", () => {
    const start = at(0) - 84 * HOUR;
    const half = win(40, at(0), start + 168 * HOUR);
    expect(paceOf("model:Fable", half, undefined, at(0))?.overall.percent).toBeCloseTo(80);
  });

  it("counts the time gone when it was read, not now", () => {
    const read = win(46, at(2.5));
    expect(paceOf("five_hour", read, undefined, at(2.9))?.overall.percent).toBeCloseTo(92);
  });

  it.each([
    ["just started", win(4, at(0.4)), at(0.4)],
    ["read over a tenth of the window ago", win(46, at(2.5)), at(3.1)],
    ["past its reset", win(46, at(4.9)), at(5.1)],
    ["with no figure", win(null, at(2.5)), at(2.5)],
    ["with no reset time", { ...win(46, at(2.5)), resetsAt: null }, at(2.5)],
    ["with a reset further off than it is long", win(46, at(0), at(6)), at(0)],
  ])("doesn't say for a window %s", (_, window, now) => {
    expect(paceOf("five_hour", window, undefined, now)).toBeNull();
  });
});

describe("the recent pace", () => {
  const recent = (readings: [number, number][], now = readings.at(-1)![0]) => {
    const [h, percent] = readings.at(-1)!;
    return paceOf("five_hour", win(percent, at(h)), history(...readings).five_hour, at(now))!
      .recent;
  };

  it("goes by the readings of the last hour", () => {
    // 10% an hour over the last 45 min, whatever came before it.
    const read = recent([[1, 5], [2.25, 40], [2.6, 43], [3, 47.5]]); // prettier-ignore
    expect(read).toMatchObject({ minutes: 45, runsOutAt: null });
    expect(read!.percent).toBeCloseTo(67.5);
  });

  it("says nothing on readings under half an hour apart, or a latest one half an hour old", () => {
    expect(recent([[2.6, 40], [3, 50]])).toBeNull(); // prettier-ignore
    const week = { ...win(95, at(0), at(5)) };
    const readings = { resetsAt: week.resetsAt!, points: [{ at: iso(at(-1)), percent: 90 }] };
    expect(paceOf("seven_day", week, readings, at(0))!.recent?.percent).toBeCloseTo(120);
    expect(paceOf("seven_day", week, readings, at(0.6))!.recent).toBeNull();
  });
});

describe("the readings kept", () => {
  it("stay about five minutes apart and an hour long, the latest always among them", () => {
    const minutes = Array.from({ length: 91 }, (_, m) => [m / 60, m] as [number, number]);
    const { points } = history(...minutes).five_hour!;
    expect(points.at(-1)!.percent).toBe(90);
    expect(points[0]!.percent).toBe(30);
    expect(points.length).toBeLessThanOrEqual(14);
  });

  it("start over with a new window, and keep their identity when nothing new was read", () => {
    const first = history([4.5, 80]);
    expect(addReadings(first, { ...emptyLimits, fiveHour: win(80, at(4.5)) })).toBe(first);
    const next = addReadings(first, { ...emptyLimits, fiveHour: win(2, at(5.1), at(10)) });
    expect(next.five_hour!.points).toEqual([{ at: iso(at(5.1)), percent: 2 }]);
  });
});
