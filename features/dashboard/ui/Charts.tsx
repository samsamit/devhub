// The two charts under the timeline: estimated cost per bucket stacked by
// project (each project its colour by its place in the selection, the top
// four plus Other beyond five), and work moving (PRs merged, tickets done,
// sessions started) as lines in foreground and muted tones, so a chart colour
// never means a project in one panel and a metric in the next.

import {
  Bar,
  BarChart,
  CartesianGrid,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  Line,
  LineChart,
  XAxis,
  YAxis,
  type ChartConfig,
} from "@dev-hub/core/ui";
import { useMemo } from "react";
import {
  bucketsOf,
  costPerBucket,
  countPerBucket,
  covered,
  known,
  totals,
  type Bucket,
} from "../aggregate.ts";
import type { SeriesRow, Sources } from "../contract.ts";
import { tick, usd, when } from "./format.ts";

const COLOURS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
];
const OTHER = "var(--muted-foreground)";

/** Each project's colour by its place in the list given: the same in every chart. */
export function projectColours(ids: readonly string[]): Map<string, string> {
  return new Map(ids.map((id, i) => [id, COLOURS[i % COLOURS.length]!]));
}

function Panel({
  title,
  note,
  children,
}: {
  title: string;
  note?: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-label={title} className="min-w-0 rounded-lg border bg-card">
      <header className="flex flex-wrap items-baseline justify-between gap-x-2 border-b px-3 py-2">
        <h3 className="text-sm font-medium">{title}</h3>
        {note && <span className="text-xs text-muted-foreground">{note}</span>}
      </header>
      <div className="px-2 pt-3 pb-1">{children}</div>
    </section>
  );
}

function axis(buckets: readonly Bucket[]) {
  const hourly = buckets.length > 0 && buckets[0]!.end - buckets[0]!.start <= 3_600_000 + 1;
  const days =
    buckets.length > 0 ? (buckets[buckets.length - 1]!.end - buckets[0]!.start) / 86_400_000 : 0;
  return { hourly, days };
}

/** "since 12:45" for a history that began inside the range; empty when it covers it. */
const sinceNote = (since: number | null, range: { from: number }, now: number) =>
  since !== null && since > range.from ? `since ${when(since, now)}` : "";

export function CostChart({
  rows,
  range,
  now,
}: {
  rows: readonly SeriesRow[];
  range: { from: number; to: number };
  now: number;
}) {
  const { sessionsSince } = totals(rows, range.from, range.to, now);
  const since = sinceNote(sessionsSince, range, now);
  const recorded = covered(range.from, Math.min(range.to, now), sessionsSince) !== "none";
  const buckets = useMemo(() => bucketsOf(range), [range]);
  const { hourly, days } = axis(buckets);
  const { data, config, total } = useMemo(() => {
    const per = rows.map((r) => ({ row: r, sums: costPerBucket(r.cost, buckets) }));
    const totalOf = (sums: number[]) => sums.reduce((a, b) => a + b, 0);
    // Top four by cost keep their colour; beyond five, the rest is one "Other".
    const ranked = per
      .filter((p) => totalOf(p.sums) > 0)
      .sort((a, b) => totalOf(b.sums) - totalOf(a.sums));
    const named = ranked.length > 5 ? ranked.slice(0, 4) : ranked;
    const rest = ranked.length > 5 ? ranked.slice(4) : [];
    const colours = projectColours(rows.map((r) => r.id));
    const config: ChartConfig = {};
    for (const p of named)
      config[`p${rows.indexOf(p.row)}`] = { label: p.row.name, color: colours.get(p.row.id)! };
    if (rest.length) config.other = { label: `Other (${rest.length})`, color: OTHER };
    const seen = named.map((p) => known(p.sums, buckets, now, sessionsSince));
    const others = known(
      buckets.map((_, i) => rest.reduce((n, p) => n + p.sums[i]!, 0)),
      buckets,
      now,
      sessionsSince,
    );
    const data = buckets.map((b, i) => {
      const point: Record<string, number | null> = { t: b.start };
      named.forEach((p, k) => {
        point[`p${rows.indexOf(p.row)}`] = seen[k]![i]!;
      });
      if (rest.length) point.other = others[i]!;
      return point;
    });
    return { data, config, total: per.reduce((n, p) => n + totalOf(p.sums), 0) };
  }, [rows, buckets, now, sessionsSince]);
  const keys = Object.keys(config);

  return (
    <Panel
      title={hourly ? "Estimated cost per hour" : "Estimated cost per day"}
      note={[recorded ? `${usd(total)} in all` : "", since && `recorded ${since}`]
        .filter(Boolean)
        .join(" · ")}
    >
      {total === 0 ? (
        <Nothing
          text={
            recorded ? "No cost recorded in this range." : "Cost wasn't recorded in this range."
          }
        />
      ) : (
        <ChartContainer config={config} className="aspect-auto h-48 w-full">
          <BarChart
            data={data}
            margin={{ top: 4, right: 4, bottom: 0, left: 4 }}
            accessibilityLayer
          >
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="t"
              tickLine={false}
              axisLine={false}
              minTickGap={24}
              tickFormatter={(t: number) => tick(t, hourly, days)}
            />
            <YAxis
              width={44}
              tickLine={false}
              axisLine={false}
              tickFormatter={(v: number) => usd(v)}
            />
            <ChartTooltip
              content={
                <ChartTooltipContent
                  labelFormatter={(_, payload) => {
                    const t = payload?.[0]?.payload?.t as number | undefined;
                    return t === undefined ? "" : when(t, Date.now());
                  }}
                  formatter={(value, name) => (
                    <span className="flex w-full justify-between gap-3">
                      <span className="text-muted-foreground">{config[String(name)]?.label}</span>
                      <span className="font-medium tabular-nums">{usd(Number(value))}</span>
                    </span>
                  )}
                />
              }
            />
            {keys.length > 1 && <ChartLegend content={<ChartLegendContent />} />}
            {keys.map((k, i) => (
              <Bar
                key={k}
                dataKey={k}
                stackId="cost"
                fill={`var(--color-${k})`}
                radius={i === keys.length - 1 ? [3, 3, 0, 0] : 0}
                isAnimationActive={false}
              />
            ))}
          </BarChart>
        </ChartContainer>
      )}
    </Panel>
  );
}

export function WorkChart({
  rows,
  range,
  sources,
  now,
}: {
  rows: readonly SeriesRow[];
  range: { from: number; to: number };
  sources: Sources;
  now: number;
}) {
  const { ticketsSince, prsReadTo } = totals(rows, range.from, range.to, now);
  const buckets = useMemo(() => bucketsOf(range), [range]);
  const { hourly, days } = axis(buckets);
  const series = useMemo(() => {
    const out: {
      key: string;
      label: string;
      counts: (number | null)[];
      dash?: string;
      colour: string;
    }[] = [];
    if (sources.pulls === "on" && rows.some((r) => r.prsMerged !== null)) {
      // A PR merged into a repo two projects share counts once.
      const seen = new Set<string>();
      const times: string[] = [];
      for (const r of rows)
        for (const p of r.prsMerged ?? [])
          if (!seen.has(p.key)) {
            seen.add(p.key);
            times.push(p.at);
          }
      out.push({
        key: "prs",
        label: "PRs merged",
        counts: known(countPerBucket(times, buckets), buckets, now, null, prsReadTo),
        colour: "var(--foreground)",
      });
    }
    if (sources.tickets === "on" && rows.some((r) => r.ticketsDone !== null))
      out.push({
        key: "tickets",
        label: "Tickets done",
        counts: known(
          countPerBucket(
            rows.flatMap((r) => r.ticketsDone ?? []),
            buckets,
          ),
          buckets,
          now,
          ticketsSince,
        ),
        dash: "5 4",
        colour: "var(--muted-foreground)",
      });
    out.push({
      key: "sessions",
      label: "Sessions started",
      counts: known(
        countPerBucket(
          rows.flatMap((r) => r.sessionsStarted),
          buckets,
        ),
        buckets,
        now,
        null,
      ),
      dash: "1 3",
      colour: "var(--muted-foreground)",
    });
    return out;
  }, [rows, buckets, sources, ticketsSince, prsReadTo, now]);
  const config: ChartConfig = Object.fromEntries(
    series.map((s) => [s.key, { label: s.label, color: s.colour }]),
  );
  const data = buckets.map((b, i) => ({
    t: b.start,
    ...Object.fromEntries(series.map((s) => [s.key, s.counts[i]!])),
  }));
  const any = series.some((s) => s.counts.some((c) => c !== null && c > 0));

  return (
    <Panel
      title="Work moving"
      note={[
        hourly ? "per hour" : "per day",
        ticketsSince !== null && ticketsSince > range.from
          ? `tickets done ${sinceNote(ticketsSince, range, now)}`
          : "",
      ]
        .filter(Boolean)
        .join(" · ")}
    >
      {!any ? (
        <Nothing
          text={
            ticketsSince !== null && ticketsSince > range.from
              ? `Nothing merged or started in this range; tickets done are recorded ${sinceNote(ticketsSince, range, now)}.`
              : "Nothing merged, done or started in this range."
          }
        />
      ) : (
        <ChartContainer config={config} className="aspect-auto h-48 w-full">
          <LineChart
            data={data}
            margin={{ top: 4, right: 8, bottom: 0, left: 4 }}
            accessibilityLayer
          >
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="t"
              tickLine={false}
              axisLine={false}
              minTickGap={24}
              tickFormatter={(t: number) => tick(t, hourly, days)}
            />
            <YAxis width={28} tickLine={false} axisLine={false} allowDecimals={false} />
            <ChartTooltip
              content={
                <ChartTooltipContent
                  labelFormatter={(_, payload) => {
                    const t = payload?.[0]?.payload?.t as number | undefined;
                    return t === undefined ? "" : when(t, Date.now());
                  }}
                />
              }
            />
            <ChartLegend content={<ChartLegendContent />} />
            {series.map((s) => (
              <Line
                key={s.key}
                dataKey={s.key}
                type="linear"
                stroke={`var(--color-${s.key})`}
                strokeWidth={2}
                strokeDasharray={s.dash}
                // A line of one point has nothing to draw but the point.
                dot={s.counts.filter((c) => c !== null).length === 1 ? { r: 2.5 } : false}
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ChartContainer>
      )}
    </Panel>
  );
}

function Nothing({ text }: { text: string }) {
  return (
    <p className="flex h-48 items-center justify-center text-sm text-muted-foreground">{text}</p>
  );
}
