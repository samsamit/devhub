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

/** The same range one length earlier, for "compared with the period before". */
export function before(range: { from: number; to: number }): { from: number; to: number } {
  return { from: range.from - (range.to - range.from), to: range.from };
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
  failed: number;
  /** The earliest recorded span among the rows, as epoch ms; null when none. */
  recordedSince: number | null;
};

/**
 * The totals of several projects' rows over [from, to). Agents at once are
 * counted over all the rows' spans together; a PR in a repo two projects
 * share counts once, by its key.
 */
export function totals(rows: readonly SeriesRow[], from: number, to: number, now: number): Totals {
  const top = rows.flatMap((r) => r.spans.filter((s) => s.parentId === null && atWork(s)));
  const sum = (pick: (r: SeriesRow) => readonly unknown[] | null) => {
    const lists = rows.map(pick).filter((l): l is readonly unknown[] => l !== null);
    return lists.length === 0 ? null : lists.reduce((n, l) => n + l.length, 0);
  };
  const prs = rows.flatMap((r) => r.prsMerged ?? []);
  const anyPulls = rows.some((r) => r.prsMerged !== null);
  const firsts = rows.flatMap((r) => r.spans.map((s) => ms(s.from)));
  return {
    peak: peak(concurrency(top, from, to, now)),
    agentHours: agentHours(top, from, to, now),
    costUsd: rows.reduce((n, r) => n + r.cost.reduce((m, c) => m + c.usd, 0), 0),
    sessionsStarted: rows.reduce((n, r) => n + r.sessionsStarted.length, 0),
    ticketsOpened: sum((r) => r.ticketsOpened),
    ticketsDone: sum((r) => r.ticketsDone),
    prsMerged: anyPulls ? new Set(prs.map((p) => p.key)).size : null,
    failed: rows.reduce((n, r) => n + r.marks.filter((m) => m.kind === "failed").length, 0),
    recordedSince: firsts.length ? Math.min(...firsts) : null,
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
