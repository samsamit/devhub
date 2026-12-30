// The dashboard view (T-116 proposal 2): a toolbar (projects, range), then in
// one scroller the Now strip, the range tiles, the timeline, the two charts
// and recent activity. It lays out by its own width (@container/dash), never
// by the pane it's in. Only what the running features can give is shown.

import {
  openSettings,
  openView,
  SETTINGS_FEATURES,
  SETTINGS_PROJECTS,
  SETTINGS_PROJECTS_ADD,
  type PaneId,
} from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Skeleton,
  Spinner,
  cn,
} from "@dev-hub/core/ui";
import { ChevronRightIcon, FolderPlusIcon, InfoIcon, RotateCwIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  atWork,
  agentHours,
  before,
  bucketsOf,
  concurrency,
  costPerBucket,
  countPerBucket,
  dayKey,
  peakPerBucket,
  rangeOf,
  totals,
  type Totals,
} from "../aggregate.ts";
import type { NowRow, SeriesRow, Source, Sources } from "../contract.ts";
import { Activity } from "./Activity.tsx";
import { CostChart, WorkChart } from "./Charts.tsx";
import {
  retryDashboard,
  useAccounts,
  useDashboardLoad,
  useProjects,
  useRows,
  useSelectedIds,
  useSeries,
  useSources,
} from "./data.ts";
import { change, hours, shortDate, usd, when } from "./format.ts";
import { NowStrip, Tiles, type TileData } from "./Overview.tsx";
import { DASHBOARD, readParams, writeParams, type DashboardParams } from "./params.ts";
import { ProjectFilter } from "./ProjectFilter.tsx";
import { RangePicker } from "./RangePicker.tsx";
import { Timeline } from "./Timeline.tsx";

/** Below this width the view stacks: rows for tiles, charts folded, activity open. */
const NARROW_PX = 640;

const SOURCE_WORDS: Record<Source, string> = {
  tickets: "tickets",
  pulls: "pull requests",
  hiring: "hiring",
  schedules: "schedules",
  triggers: "triggers",
};

function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(1024);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => entry && setWidth(entry.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

export function DashboardView({ params, pane }: { params: Record<string, string>; pane: PaneId }) {
  const load = useDashboardLoad();
  const p = readParams(params);
  const { visible, hidden } = useProjects();
  const { ref, width } = useWidth<HTMLDivElement>();
  const narrow = width < NARROW_PX;

  const set = (next: Partial<DashboardParams>) =>
    openView({ kind: DASHBOARD, params: writeParams({ ...p, ...next }) }, pane, { replace: true });

  return (
    <div ref={ref} className="@container/dash flex size-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2">
        <ProjectFilter
          selection={p.projects}
          visible={visible}
          hidden={hidden}
          onChange={(projects) => set({ projects })}
        />
        <Toolbar p={p} set={set} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto" data-dashboard-scroll>
        {load.state === "loading" ? (
          <Loading />
        ) : load.state === "error" ? (
          <div className="p-4">
            <Alert variant="destructive">
              <AlertTitle>The dashboard couldn't be read</AlertTitle>
              <AlertDescription>{load.message}</AlertDescription>
              <Button variant="outline" size="sm" className="mt-2 w-fit" onClick={retryDashboard}>
                <RotateCwIcon />
                Try again
              </Button>
            </Alert>
          </div>
        ) : visible.length === 0 && hidden.length === 0 ? (
          <Empty className="h-full">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <FolderPlusIcon />
              </EmptyMedia>
              <EmptyTitle>No projects yet</EmptyTitle>
              <EmptyDescription>
                Add a project folder, and how its work goes shows here.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button
                size="sm"
                onClick={() => openSettings(SETTINGS_PROJECTS, SETTINGS_PROJECTS_ADD)}
              >
                Add a project
              </Button>
            </EmptyContent>
          </Empty>
        ) : (
          <Body p={p} narrow={narrow} set={set} />
        )}
      </div>
    </div>
  );
}

/** The range control; kept apart so a minute's tick doesn't redraw the project filter. */
function Toolbar({
  p,
  set,
}: {
  p: DashboardParams;
  set: (next: Partial<DashboardParams>) => void;
}) {
  const now = useNow(60_000);
  const day = dayKey(now);
  const range = useMemo(
    () => rangeOf(p.range, Date.now(), p.from && p.to ? { from: p.from, to: p.to } : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [p.range, p.from, p.to, day],
  );
  return (
    <RangePicker
      range={p.range}
      span={range}
      onRange={(key) => set({ range: key, from: undefined, to: undefined })}
      onCustom={(from, to) => set({ range: "custom", from, to })}
    />
  );
}

function Body({
  p,
  narrow,
  set,
}: {
  p: DashboardParams;
  narrow: boolean;
  set: (next: Partial<DashboardParams>) => void;
}) {
  const ids = useSelectedIds(p.projects);
  const rows = useRows(ids);
  const sources = useSources();
  const accounts = useAccounts();
  const now = useNow(60_000);
  const day = dayKey(now);
  const range = useMemo(
    () => rangeOf(p.range, Date.now(), p.from && p.to ? { from: p.from, to: p.to } : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [p.range, p.from, p.to, day],
  );
  const previous = useMemo(() => before(range), [range]);
  const { load: series, retry } = useSeries(ids, range, previous);

  const off = (["tickets", "pulls", "schedules"] as const).filter((s) => sources[s] === "off");
  const unavailable = rows.flatMap((r) => r.unavailable.map((u) => ({ ...u, project: r.name })));

  return (
    <div className="flex flex-col gap-4 p-4">
      {(off.length > 0 || unavailable.length > 0) && <Notes off={off} unavailable={unavailable} />}

      <Group title="Now">
        <NowStrip rows={rows} sources={sources} accounts={accounts} all={p.projects === "all"} />
      </Group>

      <Group
        title={rangeTitle(p, range)}
        note={p.range === "custom" ? undefined : `compared with the ${previousWords(p)}`}
        busy={series.state === "loading"}
      >
        {series.state === "error" ? (
          <Alert variant="destructive">
            <AlertTitle>The range couldn't be read</AlertTitle>
            <AlertDescription>{series.message}</AlertDescription>
            <Button variant="outline" size="sm" className="mt-2 w-fit" onClick={retry}>
              <RotateCwIcon />
              Try again
            </Button>
          </Alert>
        ) : series.state === "loading" ? (
          <TileSkeletons />
        ) : (
          <RangeParts
            rows={series.rows}
            previous={series.previous}
            nowRows={rows}
            range={range}
            previousRange={previous}
            sources={sources}
            narrow={narrow}
            many={ids.length > 1}
            onZoom={(from, to) =>
              set({
                range: "custom",
                from: new Date(from).toISOString(),
                to: new Date(to).toISOString(),
              })
            }
          />
        )}
      </Group>
    </div>
  );
}

function Group({
  title,
  note,
  busy,
  children,
}: {
  title: string;
  note?: string;
  busy?: boolean;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <h2 className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{title}</span>
        {note && <span>· {note}</span>}
        {busy && <Spinner className="size-3" aria-label="Loading" />}
      </h2>
      {children}
    </section>
  );
}

function rangeTitle(p: DashboardParams, range: { from: number; to: number }): string {
  if (p.range === "today") return "Today";
  if (p.range === "7d") return "Last 7 days";
  if (p.range === "30d") return "Last 30 days";
  const exact = p.from?.includes("T");
  return exact
    ? `${when(range.from, range.to)} – ${when(range.to, range.to)}`
    : `${shortDate(range.from)} – ${shortDate(range.to - 1)}`;
}

const previousWords = (p: DashboardParams) =>
  p.range === "today" ? "day before" : p.range === "7d" ? "7 days before" : "30 days before";

function Notes({
  off,
  unavailable,
}: {
  off: readonly Source[];
  unavailable: { source: Source; reason: string; project: string }[];
}) {
  return (
    <div className="flex flex-col gap-1.5">
      {off.length > 0 && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <InfoIcon className="size-3.5 shrink-0" aria-hidden />
          <span>
            {sentence(off.map((s) => SOURCE_WORDS[s]))} {off.length === 1 ? "is" : "are"} off, so{" "}
            {off.length === 1 ? "its" : "their"} numbers aren't shown.
          </span>
          <Button
            variant="link"
            size="xs"
            className="h-auto p-0 text-xs"
            onClick={() => openSettings(SETTINGS_FEATURES)}
          >
            Features in Settings
          </Button>
        </p>
      )}
      {unavailable.map((u) => (
        <p key={`${u.source}-${u.project}`} role="status" className="text-xs text-status-warning">
          {capital(SOURCE_WORDS[u.source])} couldn't be read for {u.project}: {u.reason}
        </p>
      ))}
    </div>
  );
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
function sentence(words: readonly string[]): string {
  const list =
    words.length <= 1 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
  return capital(list);
}

function RangeParts({
  rows,
  previous,
  nowRows,
  range,
  previousRange,
  sources,
  narrow,
  many,
  onZoom,
}: {
  rows: readonly SeriesRow[];
  previous: readonly SeriesRow[] | null;
  nowRows: readonly NowRow[];
  range: { from: number; to: number };
  previousRange: { from: number; to: number };
  sources: Sources;
  narrow: boolean;
  many: boolean;
  onZoom: (from: number, to: number) => void;
}) {
  const now = Date.now();
  const t = useMemo(() => totals(rows, range.from, range.to, now), [rows, range, now]);
  const before = useMemo(
    () => (previous ? totals(previous, previousRange.from, previousRange.to, now) : null),
    [previous, previousRange, now],
  );
  // History-based numbers compare only when recording covered the whole period before.
  const recordedBefore =
    before !== null &&
    before.recordedSince !== null &&
    before.recordedSince <= previousRange.from + 3_600_000;
  const tiles = useMemo(
    () => tilesOf(rows, t, before, recordedBefore, range, sources),
    [rows, t, before, recordedBefore, range, sources],
  );
  const [chartsOpen, setChartsOpen] = useState(false);
  const charts = (
    <div className="grid gap-4 @4xl/dash:grid-cols-2">
      <CostChart rows={rows} range={range} />
      <WorkChart rows={rows} range={range} sources={sources} />
    </div>
  );

  return (
    <div className="flex flex-col gap-4">
      <Tiles tiles={tiles} loading={false} />
      <Recording totals={t} range={range} />
      <Timeline rows={rows} range={range} now={now} onZoom={onZoom} />
      {narrow ? (
        <Collapsible
          open={chartsOpen}
          onOpenChange={setChartsOpen}
          className="rounded-lg border bg-card"
        >
          <CollapsibleTrigger asChild>
            <Button variant="ghost" className="w-full justify-start rounded-lg px-3 font-medium">
              <ChevronRightIcon className={cn("transition-transform", chartsOpen && "rotate-90")} />
              Charts
              <span className="font-normal text-muted-foreground">cost, work moving</span>
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="border-t p-2">{charts}</CollapsibleContent>
        </Collapsible>
      ) : (
        charts
      )}
      <Activity rows={rows} names={many} defaultOpen={narrow} />
      {nowRows.length === 0 && rows.length === 0 && (
        <p className="text-center text-sm text-muted-foreground">No project chosen.</p>
      )}
    </div>
  );
}

function tilesOf(
  rows: readonly SeriesRow[],
  t: Totals,
  b: Totals | null,
  recordedBefore: boolean,
  range: { from: number; to: number },
  sources: Sources,
): TileData[] {
  const now = Date.now();
  // Buckets still to come are left out, so a trend ends at now rather than on a run of zeros.
  const buckets = bucketsOf(range).filter((x) => x.start <= now);
  const top = rows.flatMap((r) => r.spans.filter((s) => s.parentId === null && atWork(s)));
  const steps = concurrency(top, range.from, range.to, now);
  const sumBuckets = (lists: number[][]) =>
    buckets.map((_, i) => lists.reduce((n, l) => n + l[i]!, 0));
  const hist = (n: number | undefined | null) =>
    recordedBefore && n !== undefined ? (n ?? null) : null;
  const count = (n: number) => String(n);
  const tiles: TileData[] = [
    {
      id: "peak",
      label: "Peak agents at once",
      value: t.peak ? String(t.peak.count) : "0",
      detail:
        change(t.peak?.count ?? 0, hist(b?.peak?.count ?? 0), count) ??
        (t.peak ? when(t.peak.at, now) : "None at work"),
      trend: peakPerBucket(steps, buckets),
    },
    {
      id: "hours",
      label: "Agent hours",
      value: hours(t.agentHours),
      detail: change(t.agentHours, hist(b?.agentHours), hours),
      trend: buckets.map((x) => agentHours(top, x.start, x.end, now)),
    },
    {
      id: "cost",
      label: "Estimated cost",
      value: usd(t.costUsd),
      detail: change(t.costUsd, hist(b?.costUsd), usd) ?? "An estimate, not a bill",
      trend: sumBuckets(rows.map((r) => costPerBucket(r.cost, buckets))),
    },
    {
      id: "sessions",
      label: "Sessions started",
      value: String(t.sessionsStarted),
      detail: change(t.sessionsStarted, b ? b.sessionsStarted : null, count),
      alert: t.failed > 0 ? `${t.failed} failed` : null,
      trend: countPerBucket(
        rows.flatMap((r) => r.sessionsStarted),
        buckets,
      ),
    },
  ];
  if (sources.pulls === "on" && t.prsMerged !== null)
    tiles.push({
      id: "prs",
      label: "PRs merged",
      value: String(t.prsMerged),
      detail: change(t.prsMerged, b?.prsMerged ?? null, count),
      trend: countPerBucket(
        [...new Map(rows.flatMap((r) => r.prsMerged ?? []).map((x) => [x.key, x.at])).values()],
        buckets,
      ),
    });
  if (sources.tickets === "on" && t.ticketsDone !== null)
    tiles.push({
      id: "tickets",
      label: "Tickets done",
      value: String(t.ticketsDone),
      detail: t.ticketsOpened !== null ? `${t.ticketsOpened} opened` : null,
      trend: countPerBucket(
        rows.flatMap((r) => r.ticketsDone ?? []),
        buckets,
      ),
    });
  return tiles;
}

/** Says from when agents and cost are counted, when recording began inside the range. */
function Recording({ totals: t, range }: { totals: Totals; range: { from: number; to: number } }) {
  if (t.recordedSince === null && t.costUsd === 0 && t.agentHours === 0) {
    return (
      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <InfoIcon className="size-3.5 shrink-0" aria-hidden />
        Agents at work, agent hours and cost are counted from when dev-hub began recording them;
        nothing is recorded in this range yet.
      </p>
    );
  }
  if (t.recordedSince !== null && t.recordedSince > range.from + 3_600_000) {
    return (
      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <InfoIcon className="size-3.5 shrink-0" aria-hidden />
        Agents at work and cost counted since {when(t.recordedSince, Date.now())}, when recording
        began.
      </p>
    );
  }
  return null;
}

function TileSkeletons() {
  return (
    <div className="flex flex-col gap-4" aria-busy>
      <div className="grid grid-cols-1 gap-2 @md/dash:grid-cols-2 @3xl/dash:grid-cols-3 @6xl/dash:grid-cols-6">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-20 rounded-lg" />
        ))}
      </div>
      <Skeleton className="h-40 rounded-lg" />
    </div>
  );
}

function Loading() {
  return (
    <div className="flex flex-col gap-4 p-4" aria-busy aria-label="Loading the dashboard">
      <Skeleton className="h-14 rounded-lg" />
      <TileSkeletons />
    </div>
  );
}
