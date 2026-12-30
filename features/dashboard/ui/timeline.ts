// The timeline's lanes, pure (T-116): one lane per project, busiest first,
// quiet ones folded; or, for one project, a lane for the whole project then one
// per session (its subagents in its band), the top SESSION_LANES by time at
// work, the rest as "Other sessions".

import { agentHours, atWork, concurrency, peak, type Step } from "../aggregate.ts";
import type { Mark, SeriesRow, Span } from "../contract.ts";

export const SESSION_LANES = 8;

export type LaneMode = "projects" | "sessions";

export type Lane = {
  id: string;
  label: string;
  /** What clicking the lane's name opens, if anything. */
  ref: Mark["ref"];
  steps: Step[];
  marks: Mark[];
  hours: number;
  peak: number;
  /** The count a full band stands for, when the lane is drawn to a scale of its own. */
  scale?: number;
};

export type Lanes = { lanes: Lane[]; quiet: Lane[]; yMax: number };

type Range = { from: number; to: number };

function lane(
  id: string,
  label: string,
  ref: Mark["ref"],
  spans: readonly Span[],
  marks: Mark[],
  range: Range,
  now: number,
): Lane {
  const working = spans.filter(atWork);
  const steps = concurrency(working, range.from, range.to, now);
  return {
    id,
    label,
    ref,
    steps,
    marks,
    hours: agentHours(working, range.from, range.to, now),
    peak: peak(steps)?.count ?? 0,
  };
}

const busiest = (a: Lane, b: Lane) =>
  b.hours - a.hours || b.marks.length - a.marks.length || a.label.localeCompare(b.label);

export function lanesOf(
  rows: readonly SeriesRow[],
  mode: LaneMode,
  range: Range,
  now: number,
): Lanes {
  let lanes: Lane[];
  let quiet: Lane[] = [];
  const one = rows.length === 1 ? rows[0] : undefined;
  if (mode === "sessions" && one) {
    const top = one.spans.filter((s) => s.parentId === null);
    const whole = lane(
      `project:${one.id}`,
      `All of ${one.name}`,
      null,
      top,
      one.marks.filter((m) => m.kind !== "failed"),
      range,
      now,
    );
    const ids = [...new Set(top.map((s) => s.sessionId))];
    const perSession = ids
      .map((id) => {
        const own = one.spans.filter((s) => s.sessionId === id);
        const children = one.spans.filter((s) => s.parentId === id);
        const title = own.find((s) => s.title !== null)?.title ?? null;
        const failed = one.marks.filter(
          (m) =>
            m.kind === "failed" &&
            m.ref?.id !== undefined &&
            (m.ref.id === id || children.some((c) => c.sessionId === m.ref!.id)),
        );
        return lane(
          `session:${id}`,
          title ?? "A deleted session",
          title === null ? null : { kind: "session", id },
          [...own, ...children],
          failed,
          range,
          now,
        );
      })
      .filter((l) => l.hours > 0 || l.marks.length > 0)
      .sort(busiest);
    const shown = perSession.slice(0, SESSION_LANES);
    const rest = perSession.slice(SESSION_LANES);
    // The whole project's lane has its own scale, so the sessions' lanes aren't dwarfed by it.
    lanes = [{ ...whole, scale: Math.max(1, whole.peak) }, ...shown];
    if (rest.length > 0) {
      const restIds = new Set(rest.map((l) => l.id.slice("session:".length)));
      lanes.push(
        lane(
          "other",
          `Other sessions (${rest.length})`,
          null,
          one.spans.filter(
            (s) => restIds.has(s.sessionId) || (s.parentId !== null && restIds.has(s.parentId)),
          ),
          rest.flatMap((l) => l.marks),
          range,
          now,
        ),
      );
    }
  } else {
    const all = rows
      .map((r) =>
        lane(
          `project:${r.id}`,
          r.name,
          null,
          r.spans.filter((s) => s.parentId === null),
          r.marks,
          range,
          now,
        ),
      )
      .sort(busiest);
    lanes = all.filter((l) => l.hours > 0 || l.marks.length > 0);
    quiet = all.filter((l) => l.hours === 0 && l.marks.length === 0);
  }
  const yMax = Math.max(1, ...lanes.filter((l) => l.scale === undefined).map((l) => l.peak));
  return { lanes, quiet, yMax };
}

/** How many run at `t` by a lane's steps. */
export function countAt(steps: readonly Step[], t: number): number {
  let count = 0;
  for (const s of steps) {
    if (s.at > t) break;
    count = s.count;
  }
  return count;
}

/** The ticks of an axis over the range: every 3 hours today, each day for a week, every 5 days beyond. */
export function ticksOf(range: Range): number[] {
  const days = (range.to - range.from) / 86_400_000;
  const out: number[] = [];
  const d = new Date(range.from);
  const stepHours = days <= 1.1 ? 3 : days <= 2.1 ? 6 : 0;
  const stepDays = days <= 8 ? 1 : days <= 16 ? 2 : 5;
  while (d.getTime() < range.to) {
    out.push(d.getTime());
    if (stepHours) d.setHours(d.getHours() + stepHours);
    else d.setDate(d.getDate() + stepDays);
  }
  return out;
}

/** The bucket a lane's band is drawn in: about 240 across the range, at least 15 minutes. */
export function bandBucket(range: Range): number {
  const q = 15 * 60_000;
  return Math.max(q, Math.ceil((range.to - range.from) / 240 / q) * q);
}

/**
 * A lane's steps drawn as the peak in each bucket from `from` to `end`, so a
 * short burst still shows over a long range. `countAt` keeps reading the exact steps.
 */
export function peakSteps(
  steps: readonly Step[],
  from: number,
  end: number,
  bucket: number,
): Step[] {
  const out: Step[] = [];
  let i = 0;
  let current = 0;
  for (let b = from; b < end; b += bucket) {
    while (i < steps.length && steps[i]!.at <= b) current = steps[i++]!.count;
    let top = current;
    const stop = Math.min(b + bucket, end);
    while (i < steps.length && steps[i]!.at < stop) {
      current = steps[i++]!.count;
      top = Math.max(top, current);
    }
    // Runs of one count are one step: fewer points, and no seams drawn along a flat band.
    if (out[out.length - 1]?.count !== top) out.push({ at: b, count: top });
  }
  return out;
}

export type Cluster = { t: number; kind: Mark["kind"]; ok: boolean; marks: Mark[] };

/** A lane's marks gathered per kind into `bins` slots across the range, one glyph per slot. */
export function clusterMarks(marks: readonly Mark[], range: Range, bins = 120): Cluster[] {
  const width = (range.to - range.from) / bins;
  const slots = new Map<string, Cluster>();
  for (const m of marks) {
    const t = Date.parse(m.at);
    const slot = Math.floor((t - range.from) / width);
    const key = `${m.kind}:${slot}`;
    const c = slots.get(key);
    if (c) {
      c.marks.push(m);
      c.ok &&= m.ok;
    } else
      slots.set(key, { t: range.from + (slot + 0.5) * width, kind: m.kind, ok: m.ok, marks: [m] });
  }
  return [...slots.values()].sort((a, b) => a.t - b.t);
}

/** A stretch widened to whole quarters, as cost is kept, so none of the cost in it is left out. */
export function toQuarters(from: number, to: number): Range {
  const quarter = 15 * 60_000;
  return { from: Math.floor(from / quarter) * quarter, to: Math.ceil(to / quarter) * quarter };
}
