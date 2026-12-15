// The pace estimate (T-89, docs/specs/providers.md 2): where each usage
// window lands at its reset if use goes on as it has. Pure: the host keeps the
// readings (`addReadings`), the browser projects from them (`paceOf`). Only
// the sidebar foot's hover card shows it; no wait, chip or switch reads it.

import { z } from "zod";
import { sameWindow, type LimitWindow, type UsageLimits } from "./usage.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The recent pace goes by readings at most this far back, and at least half of it apart. */
const RECENT_MS = HOUR;
const RECENT_MIN_MS = RECENT_MS / 2;
/** Readings closer than this share one point. */
const SPACING_MS = 5 * MINUTE;
/**
 * Claude reports whole percents. A projection stretches that rounding by the
 * time left over the time measured; past this many points it says nothing.
 */
const MAX_STRETCH = 10;
/** A reading older than this share of its window's length is too old to project from. */
const MAX_AGE_SHARE = 0.1;

export const WindowReadings = z.object({
  resetsAt: z.string().describe("ISO time the window these are of resets."),
  points: z
    .array(z.object({ at: z.string(), percent: z.number() }))
    .describe("Percent used at each ISO time, oldest first."),
});
export type WindowReadings = z.infer<typeof WindowReadings>;

/** Recent readings by window, under the SDK's name for it (five_hour, seven_day, model:<name>…). */
export const Readings = z.record(z.string(), WindowReadings);
export type Readings = z.infer<typeof Readings>;

const windowsOf = (limits: UsageLimits): [string, LimitWindow | null][] => [
  ["five_hour", limits.fiveHour],
  ["seven_day", limits.sevenDay],
  ...limits.scoped.map((w): [string, LimitWindow] => [w.key, w]),
];

/**
 * `readings` with the limits' figures added: an hour of them per window, some
 * five minutes apart. Trimmed only here, by the newest reading, so a provider
 * with nothing new reads the same; the same object when nothing was added.
 */
export function addReadings(readings: Readings, limits: UsageLimits): Readings {
  let next = readings;
  for (const [key, w] of windowsOf(limits)) {
    if (!w?.resetsAt || !w.readAt || w.utilization === null) continue;
    const old = readings[key];
    const points = old && sameWindow(old.resetsAt, w.resetsAt) ? old.points : [];
    const last = points.at(-1);
    if (last?.at === w.readAt) continue;
    const time = Date.parse(w.readAt);
    const before = points.at(-2);
    // The latest reading always shows; it takes the last one's place until that is far enough on.
    const close = before && last && Date.parse(last.at) - Date.parse(before.at) < SPACING_MS;
    const kept = (close ? points.slice(0, -1) : points).filter(
      (p) => time - Date.parse(p.at) <= RECENT_MS,
    );
    next = {
      ...next,
      [key]: {
        resetsAt: w.resetsAt,
        points: [...kept, { at: w.readAt, percent: w.utilization }],
      },
    };
  }
  return next;
}

/** Where a window lands at this pace. */
export type Projection = {
  /** Percent of the limit used at the reset; over 100 when it runs out first. */
  percent: number;
  /** When it runs out (ms), if that is before the reset. */
  runsOutAt: number | null;
};

export type Pace = {
  /** Since the window started. */
  overall: Projection;
  /** Over the last `minutes`, once there are readings enough. */
  recent: (Projection & { minutes: number }) | null;
};

type Point = { at: number; percent: number };

/** The line through two readings, read at `reset`; null when they are too close for that far. */
function project(from: Point, to: Point, reset: number): Projection | null {
  const measured = to.at - from.at;
  if (measured <= 0 || (reset - to.at) / measured > MAX_STRETCH) return null;
  const rate = Math.max(0, to.percent - from.percent) / measured;
  const percent = to.percent + rate * (reset - to.at);
  return { percent, runsOutAt: percent > 100 ? to.at + (100 - to.percent) / rate : null };
}

/**
 * A window's pace as of `nowMs`; null when there isn't enough to say: no
 * figure or reset time, too early in the window, or an old reading. The time
 * gone counts to the reading, not to now, so the estimate doesn't sink while
 * none comes.
 */
export function paceOf(
  key: string,
  w: LimitWindow,
  readings: WindowReadings | undefined,
  nowMs: number,
): Pace | null {
  if (w.utilization === null || !w.resetsAt || !w.readAt) return null;
  const length = key === "five_hour" ? 5 * HOUR : 7 * 24 * HOUR;
  const reset = Date.parse(w.resetsAt);
  const to = { at: Date.parse(w.readAt), percent: w.utilization };
  const age = nowMs - to.at;
  if (reset <= nowMs || age > length * MAX_AGE_SHARE) return null;
  const overall = project({ at: reset - length, percent: 0 }, to, reset);
  if (!overall) return null;
  return { overall, recent: age <= RECENT_MIN_MS ? recentOf(w.resetsAt, to, readings) : null };
}

function recentOf(
  resetsAt: string,
  to: Point,
  readings: WindowReadings | undefined,
): Pace["recent"] {
  if (!readings || !sameWindow(readings.resetsAt, resetsAt)) return null;
  const from = readings.points
    .map((p) => ({ at: Date.parse(p.at), percent: p.percent }))
    .find((p) => to.at - p.at <= RECENT_MS);
  if (!from || to.at - from.at < RECENT_MIN_MS) return null;
  const projection = project(from, to, Date.parse(resetsAt));
  return projection && { ...projection, minutes: Math.round((to.at - from.at) / MINUTE) };
}
