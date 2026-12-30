// Pure arithmetic over dashboard.series rows (T-116): agents at work over time,
// buckets in the viewer's time zone, totals of several projects. Shared by the
// view and the verbs' short replies to agents; no React, no I/O.

import type { Mark, SeriesRow, Span } from "./contract.ts";

/** A session counts as at work while starting or running. */
export const atWork = (s: Pick<Span, "status">) =>
  s.status === "running" || s.status === "starting";

const ms = (iso: string) => Date.parse(iso);

/** The part of [from, to) a span covers, in epoch ms; null when none. `now` ends an open span. */
export function clip(span: Pick<Span, "from" | "to">, from: number, to: number, now: number) {
  const start = Math.max(ms(span.from), from);
  const end = Math.min(span.to === null ? now : ms(span.to), to);
  return end > start ? { start, end } : null;
}

export type Step = { at: number; count: number };

/**
 * How many of the spans run at each moment of [from, to): a step function as
 * the times it changes, starting at `from`. Spans are counted per session, so
 * two overlapping spans of one session (they shouldn't exist) count once.
 */
export function concurrency(
  spans: readonly Pick<Span, "sessionId" | "from" | "to">[],
  from: number,
  to: number,
  now: number,
): Step[] {
  const edges: { at: number; d: number }[] = [];
  const bySession = new Map<string, { start: number; end: number }[]>();
  for (const s of spans) {
    const c = clip(s, from, to, now);
    if (!c) continue;
    const list = bySession.get(s.sessionId) ?? [];
    list.push(c);
    bySession.set(s.sessionId, list);
  }
  for (const list of bySession.values()) {
    for (const { start, end } of merge(list)) edges.push({ at: start, d: 1 }, { at: end, d: -1 });
  }
  edges.sort((a, b) => a.at - b.at || a.d - b.d);
  const steps: Step[] = [{ at: from, count: 0 }];
  let count = 0;
  for (const e of edges) {
    count += e.d;
    const last = steps[steps.length - 1]!;
    if (last.at === e.at) last.count = count;
    else steps.push({ at: e.at, count });
  }
  return steps.filter((s, i) => i === 0 || s.count !== steps[i - 1]!.count);
}

function merge(list: { start: number; end: number }[]) {
  const sorted = list.toSorted((a, b) => a.start - b.start);
  const out: { start: number; end: number }[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
    else out.push({ ...r });
  }
  return out;
}

/** The most at once and when that first happened; null when none ran. */
export function peak(steps: readonly Step[]): { count: number; at: number } | null {
  let best: Step | null = null;
  for (const s of steps) if (s.count > (best?.count ?? 0)) best = s;
  return best && { count: best.count, at: best.at };
}

/** Hours of work: the sum over sessions of the time each was at work. */
export function agentHours(
  spans: readonly Pick<Span, "sessionId" | "from" | "to">[],
  from: number,
  to: number,
  now: number,
): number {
  let total = 0;
  const steps = concurrency(spans, from, to, now);
  for (let i = 0; i < steps.length; i++) {
    const end = i + 1 < steps.length ? steps[i + 1]!.at : Math.min(to, now);
    total += steps[i]!.count * Math.max(0, end - steps[i]!.at);
  }
  return total / 3_600_000;
}

/** The highest count each bucket reaches. */
export function peakPerBucket(steps: readonly Step[], buckets: readonly Bucket[]): number[] {
  return buckets.map((b) => {
    let best = 0;
    for (let i = 0; i < steps.length; i++) {
      const end = i + 1 < steps.length ? steps[i + 1]!.at : Infinity;
      if (steps[i]!.at < b.end && end > b.start) best = Math.max(best, steps[i]!.count);
    }
    return best;
  });
}

export type Bucket = { start: number; end: number };

export type RangeKey = "today" | "7d" | "30d" | "custom";

/**
 * The range a key means in the viewer's time zone (`now` decides "today"):
 * today from local midnight; 7 and 30 days end at the next local midnight, so
 * today is the last day. Custom keeps the dates given (local days, `to` included).
 */
/** The longest range one read takes, in days: the history kept is about 60 days. */
export const MAX_RANGE_DAYS = 62;
/** The same in milliseconds, an hour over, so 62 local days across a clock change still fit. */
export const MAX_RANGE_MS = MAX_RANGE_DAYS * 86_400_000 + 3_600_000;

export function rangeOf(
  key: RangeKey,
  now: number,
  custom?: { from: string; to: string },
): { from: number; to: number } {
  const midnight = (t: number, plusDays = 0) => {
    const d = new Date(t);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() + plusDays);
    return d.getTime();
  };
  if (key === "custom" && custom) {
    // An ISO time (a stretch dragged on the timeline) is taken as it is; a date is a whole local day.
    const from = custom.from.includes("T") ? Date.parse(custom.from) : localDate(custom.from);
    const to = custom.to.includes("T") ? Date.parse(custom.to) : midnight(localDate(custom.to), 1);
    if (!Number.isFinite(from) || !Number.isFinite(to)) return rangeOf("7d", now);
    // Cut to the longest range once, here, so the buckets drawn and the range read agree.
    return to > from
      ? {
          from,
          to: Math.min(
            to,
            custom.from.includes("T") ? from + MAX_RANGE_MS : midnight(from, MAX_RANGE_DAYS),
          ),
        }
      : { from, to: midnight(from, 1) };
  }
  if (key === "7d") return { from: midnight(now, -6), to: midnight(now, 1) };
  if (key === "30d") return { from: midnight(now, -29), to: midnight(now, 1) };
  return { from: midnight(now), to: midnight(now, 1) };
}

/** A YYYY-MM-DD date as local midnight. */
export function localDate(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y!, (m ?? 1) - 1, d ?? 1).getTime();
}

/** The local day of a time, as YYYY-MM-DD. */
export function dayKey(t: number): string {
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * The range one length earlier, for "compared with the period before". Whole local days move by
 * the calendar, so a clock change doesn't shift them.
 */
export function before(range: { from: number; to: number }): { from: number; to: number } {
  return { from: earlier(range, range.from), to: range.from };
}

/**
 * Up to when the period before is compared: while the range still runs, the same moment of it
 * (today at 11:00 against yesterday until 11:00), never its whole against a part.
 */
export function comparedTo(range: { from: number; to: number }, now: number): number {
  return now >= range.to ? range.from : Math.min(range.from, earlier(range, now));
}

/** A time moved back by the range's length. */
function earlier(range: { from: number; to: number }, t: number): number {
  const midnight = (x: number) => new Date(x).setHours(0, 0, 0, 0) === x;
  if (!midnight(range.from) || !midnight(range.to)) return t - (range.to - range.from);
  const d = new Date(t);
  d.setDate(d.getDate() - Math.round((range.to - range.from) / 86_400_000));
  return d.getTime();
}

/** How much of [from, to) was recorded, when recording began at `since` (null: never). */
export function covered(from: number, to: number, since: number | null): "all" | "part" | "none" {
  if (since === null || since >= to) return "none";
  return since <= from ? "all" : "part";
}

/** Hours for ranges up to two days, local days otherwise (DST days have 23 or 25 hours). */
export function bucketsOf(range: { from: number; to: number }): Bucket[] {
  const hourly = range.to - range.from <= 2 * 86_400_000 + 3_600_000;
  const out: Bucket[] = [];
  let t = range.from;
  while (t < range.to) {
    const d = new Date(t);
    if (hourly) d.setHours(d.getHours() + 1);
    else d.setDate(d.getDate() + 1);
    const end = Math.min(d.getTime(), range.to);
    out.push({ start: t, end });
    t = end;
  }
  return out;
}

/** How many of `times` fall in each bucket. */
export function countPerBucket(times: readonly string[], buckets: readonly Bucket[]): number[] {
  const counts = buckets.map(() => 0);
  for (const iso of times) {
    const i = indexOf(ms(iso), buckets);
    if (i >= 0) counts[i]!++;
  }
  return counts;
}

/** The sum of the cost rows in each bucket. */
export function costPerBucket(
  cost: readonly { bucket: string; usd: number }[],
  buckets: readonly Bucket[],
): number[] {
  const sums = buckets.map(() => 0);
  for (const c of cost) {
    const i = indexOf(ms(c.bucket), buckets);
    if (i >= 0) sums[i]! += c.usd;
  }
  return sums;
}

/**
 * A bucket's number, or null where there is none to give: it is still to come, ended before
 * recording began (`since`), or starts after what was read ends (`until`).
 */
export const known = (
  counts: readonly number[],
  buckets: readonly Bucket[],
  now: number,
  since: number | null,
  until: number | null = null,
) =>
  counts.map((n, i) => {
    const b = buckets[i]!;
    const missing = b.start > now || (since !== null && b.end <= since);
    return missing || (until !== null && b.start > until) ? null : n;
  });

function indexOf(t: number, buckets: readonly Bucket[]): number {
  let lo = 0;
  let hi = buckets.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const b = buckets[mid]!;
    if (t < b.start) hi = mid - 1;
    else if (t >= b.end) lo = mid + 1;
    else return mid;
  }
  return -1;
}

const COST_BUCKET_MS = 15 * 60_000;

export type Totals = {
  /** Peak top-level agents at once across the projects, and when. */
  peak: { count: number; at: number } | null;
  agentHours: number;
  costUsd: number;
  sessionsStarted: number;
  /** Null when no project's row has it (the feature is off). */
  ticketsOpened: number | null;
  ticketsDone: number | null;
  prsMerged: number | null;
  /** Top-level sessions that failed, each once however often it did. */
  failed: number;
  /** Since when agents at work, hours, cost and failures are recorded, as epoch ms; null with no rows. */
  sessionsSince: number | null;
  /** Since when done tickets are; null when no project's row has them. */
  ticketsSince: number | null;
  /** Merges after this may be missing: the oldest `prsReadTo` of the rows; null when all are up to date. */
  prsReadTo: number | null;
  /** Schedule and trigger runs before this may be missing; null when none are. */
  runsSince: number | null;
};

/**
 * The totals of several projects' rows over [from, to), of what falls in it only (the rows may
 * hold more: a period compared up to the same moment). Agents at once are
 * counted over all the rows' spans together; a PR in a repo two projects
 * share counts once, by its key.
 */
export function totals(rows: readonly SeriesRow[], from: number, to: number, now: number): Totals {
  const top = rows.flatMap((r) => r.spans.filter((s) => s.parentId === null && atWork(s)));
  /** How much of a cost bucket is before `to`: a cut inside it takes its share. */
  const share = (bucket: string) => Math.min(1, (to - ms(bucket)) / COST_BUCKET_MS);
  const inside = (iso: string) => ms(iso) >= from && ms(iso) < to;
  const sum = (pick: (r: SeriesRow) => readonly string[] | null) => {
    const lists = rows.map(pick).filter((l): l is readonly string[] => l !== null);
    return lists.length === 0 ? null : lists.reduce((n, l) => n + l.filter(inside).length, 0);
  };
  const prs = rows.flatMap((r) => r.prsMerged ?? []).filter((p) => inside(p.at));
  const anyPulls = rows.some((r) => r.prsMerged !== null);
  const failed = rows.flatMap((r) =>
    r.spans.filter((s) => s.parentId === null && s.status === "error" && inside(s.from)),
  );
  const times = (pick: (r: SeriesRow) => string | null) =>
    rows.map(pick).flatMap((iso) => (iso === null ? [] : [ms(iso)]));
  const latest = (list: number[]) => (list.length ? Math.max(...list) : null);
  const readTo = times((r) => r.prsReadTo);
  return {
    peak: peak(concurrency(top, from, to, now)),
    agentHours: agentHours(top, from, to, now),
    costUsd: rows.reduce(
      (n, r) =>
        n + r.cost.reduce((m, c) => m + (inside(c.bucket) ? c.usd * share(c.bucket) : 0), 0),
      0,
    ),
    sessionsStarted: sum((r) => r.sessionsStarted) ?? 0,
    ticketsOpened: sum((r) => r.ticketsOpened),
    ticketsDone: sum((r) => r.ticketsDone),
    prsMerged: anyPulls ? new Set(prs.map((p) => p.key)).size : null,
    failed: new Set(failed.map((s) => s.sessionId)).size,
    sessionsSince: latest(times((r) => r.sessionsSince)),
    ticketsSince: latest(times((r) => r.ticketsSince)),
    prsReadTo: readTo.length ? Math.min(...readTo) : null,
    runsSince: latest(times((r) => r.runsSince)),
  };
}

/** Marks of several rows, oldest first, a PR merged into two projects' repo once. */
export function allMarks(rows: readonly SeriesRow[]): (Mark & { project: string })[] {
  const seen = new Set<string>();
  const out: (Mark & { project: string })[] = [];
  for (const r of rows) {
    for (const m of r.marks) {
      if (m.kind === "pr" && m.ref) {
        if (seen.has(m.ref.id)) continue;
        seen.add(m.ref.id);
      }
      out.push({ ...m, project: r.id });
    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}
