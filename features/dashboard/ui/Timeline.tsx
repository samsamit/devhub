// The timeline (T-116 proposal 2): lanes of agents at work, the band's height
// how many at once, with marks for what happened (PR merged, ticket done,
// failed, a schedule or trigger ran). Hover or focus shows what is at that
// moment in the readout line; a click or Enter opens the mark there; dragging
// across a stretch zooms the dashboard to it. Each lane is one focus stop:
// Left and Right move along it, Up and Down between lanes, Enter opens.

import {
  Area,
  Button,
  ChartContainer,
  ComposedChart,
  Scatter,
  ToggleGroup,
  ToggleGroupItem,
  XAxis,
  YAxis,
  cn,
  type ChartConfig,
} from "@dev-hub/core/ui";
import { ChevronDownIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { covered } from "../aggregate.ts";
import type { Mark } from "../contract.ts";
import { clock, tick, when } from "./format.ts";
import { canOpen, openRef } from "./open.ts";
import {
  bandBucket,
  clusterMarks,
  countAt,
  lanesOf,
  peakSteps,
  ticksOf,
  toQuarters,
  type Lane,
  type LaneMode,
} from "./timeline.ts";
import type { SeriesRow } from "../contract.ts";

/** Room at either end so a mark at the range's edge isn't cut. */
const PAD = 6;
const LANE_H = 36;

const config = { v: { label: "Agents at work", color: "var(--chart-1)" } } satisfies ChartConfig;

const MARK_WORDS: Record<Mark["kind"], string> = {
  pr: "PR merged",
  ticket: "Ticket done",
  failed: "Failed",
  run: "Ran",
};

export function MarkGlyph({
  kind,
  ok,
  x = 6,
  y = 6,
  size = 5,
}: {
  kind: Mark["kind"];
  ok: boolean;
  x?: number;
  y?: number;
  size?: number;
}) {
  const s = size;
  const outline = { stroke: "var(--card)", strokeWidth: 1.5 };
  if (kind === "pr")
    return (
      <path
        d={`M${x} ${y - s - 1} L${x + s + 1} ${y} L${x} ${y + s + 1} L${x - s - 1} ${y}Z`}
        fill="var(--status-success)"
        {...outline}
      />
    );
  if (kind === "ticket")
    return (
      <rect
        x={x - s}
        y={y - s}
        width={s * 2}
        height={s * 2}
        rx={1}
        fill="var(--status-info)"
        {...outline}
      />
    );
  if (kind === "failed")
    return (
      <g>
        <path
          d={`M${x - s} ${y - s} L${x + s} ${y + s} M${x + s} ${y - s} L${x - s} ${y + s}`}
          stroke="var(--card)"
          strokeWidth={5}
        />
        <path
          d={`M${x - s} ${y - s} L${x + s} ${y + s} M${x + s} ${y - s} L${x - s} ${y + s}`}
          stroke="var(--status-danger)"
          strokeWidth={2.5}
          strokeLinecap="round"
        />
      </g>
    );
  return (
    <path
      d={`M${x} ${y - s - 1} L${x + s + 1} ${y + s} L${x - s - 1} ${y + s}Z`}
      fill={ok ? "var(--muted-foreground)" : "var(--status-danger)"}
      {...outline}
    />
  );
}

export function MarkLegend({ unrecorded }: { unrecorded: boolean }) {
  const items: { kind: Mark["kind"]; ok: boolean; label: string }[] = [
    { kind: "pr", ok: true, label: "PR merged" },
    { kind: "ticket", ok: true, label: "Ticket done" },
    { kind: "failed", ok: false, label: "Session failed" },
    { kind: "run", ok: true, label: "Schedule or trigger ran" },
  ];
  return (
    <ul
      className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground"
      aria-label="Legend"
    >
      <li className="flex items-center gap-1.5">
        <span className="h-2 w-3 rounded-xs bg-chart-1" aria-hidden />
        Band height: agents at once
      </li>
      {unrecorded && (
        <li className="flex items-center gap-1.5">
          <span className="h-2 w-3 rounded-xs border bg-muted" aria-hidden />
          Agents at work not recorded
        </li>
      )}
      {items.map((i) => (
        <li key={i.kind} className="flex items-center gap-1.5">
          <svg viewBox="0 0 12 12" className="size-3" aria-hidden>
            <MarkGlyph kind={i.kind} ok={i.ok} size={4} />
          </svg>
          {i.label}
        </li>
      ))}
    </ul>
  );
}

type Cursor = { lane: number; t: number } | null;

export function Timeline({
  rows,
  range,
  now,
  since,
  onZoom,
}: {
  rows: readonly SeriesRow[];
  range: { from: number; to: number };
  now: number;
  /** Since when agents at work are recorded; the lanes are shaded before it. */
  since: number | null;
  onZoom: (from: number, to: number) => void;
}) {
  const single = rows.length === 1;
  const [mode, setMode] = useState<LaneMode>("sessions");
  const effective: LaneMode = single ? mode : "projects";
  const { lanes, quiet, yMax } = useMemo(
    () => lanesOf(rows, effective, range, now),
    [rows, effective, range, now],
  );
  const unknown = covered(range.from, Math.min(now, range.to), since) === "none";
  const [showQuiet, setShowQuiet] = useState(false);
  const shown = showQuiet ? [...lanes, ...quiet] : lanes;
  const [cursor, setCursor] = useState<Cursor>(null);
  const [drag, setDrag] = useState<{ x0: number; x1: number } | null>(null);
  const plot = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const hourly = range.to - range.from <= 2 * 86_400_000 + 3_600_000;
  const days = Math.round((range.to - range.from) / 86_400_000);
  const span = range.to - range.from;
  const step = hourly ? 15 * 60_000 : 60 * 60_000;
  // The axis's width, so ticks are thinned to fit (about 64px each) and none sits under "now".
  const [axisWidth, setAxisWidth] = useState(600);
  const axis = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = axis.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setAxisWidth(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const ticks = (() => {
    const all = ticksOf(range);
    const every = Math.max(1, Math.ceil((all.length * 64) / Math.max(1, axisWidth)));
    const nowShown = now > range.from && now < range.to;
    return all.filter(
      (t, i) => i % every === 0 && !(nowShown && (Math.abs(t - now) / span) * axisWidth < 56),
    );
  })();

  const toT = (clientX: number) => {
    const box = plot.current?.getBoundingClientRect();
    if (!box) return range.from;
    const x = Math.min(Math.max(clientX - box.left - PAD, 0), box.width - 2 * PAD);
    return range.from + (x / Math.max(1, box.width - 2 * PAD)) * span;
  };
  const pct = (t: number) => `calc(${PAD}px + (100% - ${2 * PAD}px) * ${(t - range.from) / span})`;
  const near = (laneMarks: readonly Mark[], t: number) => {
    const box = plot.current?.getBoundingClientRect();
    // At least half a cluster's slot, so pointing at a glyph finds every mark it holds.
    const slack = Math.max((box ? 8 / Math.max(1, box.width - 2 * PAD) : 0.01) * span, span / 120);
    return laneMarks
      .filter((m) => Math.abs(Date.parse(m.at) - t) <= slack)
      .sort((a, b) => Math.abs(Date.parse(a.at) - t) - Math.abs(Date.parse(b.at) - t));
  };

  const readout = (() => {
    if (!cursor) return null;
    const l = shown[cursor.lane];
    if (!l) return null;
    const count = countAt(l.steps, cursor.t);
    const marks = near(l.marks, cursor.t);
    const at = cursor.t > now ? "later" : when(cursor.t, now);
    const parts = [
      `${l.label} · ${at}`,
      cursor.t > now
        ? ""
        : since !== null && cursor.t < since
          ? "agents at work not recorded yet"
          : `${count} ${count === 1 ? "agent" : "agents"} at work`,
      ...marks
        .slice(0, 2)
        .map((m) => `${MARK_WORDS[m.kind]}${m.ok ? "" : " (failed)"}: ${m.label}`),
      marks.length > 2 ? `${marks.length - 2} more` : "",
    ].filter(Boolean);
    return { text: parts.join(" · "), mark: marks.find((m) => canOpen(m.ref)) ?? null };
  })();

  const onKey = (index: number) => (e: KeyboardEvent) => {
    const t = cursor?.lane === index ? cursor.t : Math.min(now, range.to - 1);
    const markTimes = [...new Set(shown[index]!.marks.map((m) => Date.parse(m.at)))].sort(
      (a, b) => a - b,
    );
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const dir = e.key === "ArrowRight" ? 1 : -1;
      // With Alt, jump to the next mark; else move by one step.
      const next = e.altKey
        ? ((dir > 0 ? markTimes.find((m) => m > t) : [...markTimes].reverse().find((m) => m < t)) ??
          t)
        : t + dir * step;
      setCursor({ lane: index, t: Math.min(Math.max(next, range.from), range.to - 1) });
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const to = index + (e.key === "ArrowDown" ? 1 : -1);
      const el = box.current?.querySelector<HTMLElement>(`[data-lane="${to}"]`);
      if (el) {
        setCursor({ lane: to, t });
        el.focus();
      }
    } else if (e.key === "Enter" && readout?.mark) {
      e.preventDefault();
      openRef(readout.mark.ref);
    } else if (e.key === "Escape") {
      setCursor(null);
    }
  };

  const pointer = {
    onPointerDown: (e: PointerEvent) => {
      if (e.pointerType === "touch" || e.button !== 0) return;
      setDrag({ x0: e.clientX, x1: e.clientX });
    },
    onPointerMove: (e: PointerEvent) => {
      if (drag) setDrag({ ...drag, x1: e.clientX });
    },
    onPointerUp: (e: PointerEvent) => {
      if (!drag) return;
      const moved = Math.abs(drag.x1 - drag.x0) > 8;
      setDrag(null);
      if (moved) {
        const { from: a, to: b } = toQuarters(
          toT(Math.min(drag.x0, drag.x1)),
          toT(Math.max(drag.x0, drag.x1)),
        );
        if (b - a >= 15 * 60_000) onZoom(a, b);
        e.preventDefault();
      }
    },
  };

  return (
    <section aria-label="Timeline" className="rounded-lg border bg-card">
      <header className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <h3 className="min-w-0 flex-1 text-sm font-medium">Timeline</h3>
        {single && (
          <ToggleGroup
            type="single"
            size="sm"
            variant="outline"
            value={mode}
            onValueChange={(v) => v && setMode(v as LaneMode)}
            aria-label="Lanes"
          >
            <ToggleGroupItem value="sessions" className="px-2 text-xs">
              By session
            </ToggleGroupItem>
            <ToggleGroupItem value="projects" className="px-2 text-xs">
              Whole project
            </ToggleGroupItem>
          </ToggleGroup>
        )}
      </header>
      <div className="px-3 pt-2 pb-3">
        {shown.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {since !== null && since > range.from
              ? `Nothing happened in this range that dev-hub recorded; agents at work are recorded since ${when(since, now)}.`
              : "No agents worked in this range, and nothing else happened."}
          </p>
        ) : (
          <div ref={box} className="relative flex flex-col">
            {shown.map((l, i) => (
              <LaneRow
                key={l.id}
                lane={l}
                index={i}
                yMax={l.scale ?? yMax}
                range={range}
                now={now}
                since={since}
                cursor={cursor?.lane === i ? cursor.t : null}
                pct={pct}
                plotRef={i === 0 ? plot : undefined}
                onHover={(t) => setCursor(t === null ? null : { lane: i, t })}
                onOpenAt={(t) => {
                  const m = near(l.marks, t).find((x) => canOpen(x.ref));
                  if (m) openRef(m.ref);
                }}
                toT={toT}
                onKey={onKey(i)}
                pointer={pointer}
              />
            ))}
            <div className="flex gap-2" aria-hidden>
              <span className="w-28 shrink-0 @2xl/dash:w-40" />
              <div ref={axis} className="relative h-5 min-w-0 flex-1 text-xs text-muted-foreground">
                {ticks.map((t) => (
                  <span
                    key={t}
                    className="absolute top-1 -translate-x-1/2 whitespace-nowrap tabular-nums"
                    style={{ left: pct(t) }}
                  >
                    {tick(t, hourly, days)}
                  </span>
                ))}
                {now > range.from && now < range.to && (
                  <span
                    className="absolute top-1 -translate-x-1/2 font-medium text-foreground"
                    style={{ left: pct(now) }}
                  >
                    now
                  </span>
                )}
              </div>
            </div>
            {drag && Math.abs(drag.x1 - drag.x0) > 8 && (
              <DragBand drag={drag} plot={plot.current} grid={box.current} />
            )}
          </div>
        )}
        {quiet.length > 0 && (
          <Button
            variant="ghost"
            size="xs"
            className="mt-1 text-muted-foreground"
            aria-expanded={showQuiet}
            onClick={() => setShowQuiet((v) => !v)}
          >
            <ChevronDownIcon className={cn("transition-transform", !showQuiet && "-rotate-90")} />
            {showQuiet
              ? "Hide them"
              : unknown
                ? `${quiet.length} ${quiet.length === 1 ? "project" : "projects"} with nothing recorded`
                : `${quiet.length} quiet ${quiet.length === 1 ? "project" : "projects"}`}
          </Button>
        )}
        <p
          aria-live="polite"
          className="mt-2 min-h-4 truncate text-xs text-muted-foreground"
          title={readout?.text}
        >
          {readout?.text ??
            "Point at a lane, or focus it and use the arrow keys. Drag across a stretch to zoom in."}
        </p>
        <div className="mt-2">
          <MarkLegend unrecorded={since !== null && since > range.from} />
        </div>
      </div>
    </section>
  );
}

function DragBand({
  drag,
  plot,
  grid: container,
}: {
  drag: { x0: number; x1: number };
  plot: HTMLDivElement | null;
  grid: HTMLDivElement | null;
}) {
  const box = plot?.getBoundingClientRect();
  const grid = container?.getBoundingClientRect();
  if (!box || !grid) return null;
  const left = Math.max(Math.min(drag.x0, drag.x1), box.left) - grid.left;
  const right = Math.min(Math.max(drag.x0, drag.x1), box.right) - grid.left;
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute top-0 bottom-5 rounded-sm border border-primary/40 bg-primary/10"
      style={{ left, width: Math.max(0, right - left) }}
    />
  );
}

function LaneRow({
  lane,
  index,
  yMax,
  range,
  now,
  since,
  cursor,
  pct,
  plotRef,
  onHover,
  onOpenAt,
  toT,
  onKey,
  pointer,
}: {
  lane: Lane;
  index: number;
  yMax: number;
  range: { from: number; to: number };
  now: number;
  since: number | null;
  cursor: number | null;
  pct: (t: number) => string;
  plotRef?: React.RefObject<HTMLDivElement | null>;
  onHover: (t: number | null) => void;
  onOpenAt: (t: number) => void;
  toT: (clientX: number) => number;
  onKey: (e: KeyboardEvent) => void;
  pointer: {
    onPointerDown: (e: PointerEvent) => void;
    onPointerMove: (e: PointerEvent) => void;
    onPointerUp: (e: PointerEvent) => void;
  };
}) {
  const end = Math.min(now, range.to);
  const data = useMemo(() => {
    if (end <= range.from) return [];
    const points = peakSteps(lane.steps, range.from, end, bandBucket(range)).map((s) => ({
      t: s.at,
      v: s.count,
    }));
    const last = points[points.length - 1];
    if (last && end > last.t) points.push({ t: end, v: last.v });
    return points;
  }, [lane.steps, range, end]);
  const marks = useMemo(
    () =>
      clusterMarks(lane.marks, range, 60).map((c) => ({
        t: c.t,
        y: yMax * 2,
        kind: c.kind,
        ok: c.ok,
        count: c.marks.length,
      })),
    [lane.marks, range, yMax],
  );
  const cover = covered(range.from, end, since);
  const work =
    cover === "none"
      ? "agents at work not recorded in this range"
      : `${hoursText(lane.hours)} of agent time, at most ${lane.peak} at once${
          cover === "part" ? `, recorded since ${when(since!, now)}` : ""
        }`;
  const summary = `${lane.label}: ${work}${
    lane.marks.length
      ? `, ${lane.marks.length} ${lane.marks.length === 1 ? "event" : "events"}`
      : ""
  }`;

  return (
    <div className="flex items-center gap-2">
      <div className="flex h-9 w-28 shrink-0 items-center overflow-hidden @2xl/dash:w-40">
        {lane.ref ? (
          <Button
            variant="link"
            size="xs"
            className="h-auto max-w-full min-w-0 justify-start truncate p-0 text-xs font-normal text-foreground"
            title={lane.label}
            onClick={() => openRef(lane.ref)}
          >
            <span className="truncate">{lane.label}</span>
          </Button>
        ) : (
          <span className="truncate text-xs" title={lane.label}>
            {lane.label}
          </span>
        )}
      </div>
      <div
        ref={plotRef}
        role="group"
        tabIndex={0}
        data-lane={index}
        aria-label={summary}
        className="relative h-9 min-w-0 flex-1 cursor-crosshair touch-pan-y rounded-sm outline-none select-none focus-visible:ring-2 focus-visible:ring-ring"
        onPointerMove={(e) => {
          pointer.onPointerMove(e);
          onHover(toT(e.clientX));
        }}
        onPointerLeave={() => onHover(null)}
        onPointerDown={pointer.onPointerDown}
        onPointerUp={(e) => {
          pointer.onPointerUp(e);
          if (!e.defaultPrevented) onOpenAt(toT(e.clientX));
        }}
        onFocus={() => cursor === null && onHover(Math.min(now, range.to - 1))}
        onKeyDown={onKey}
      >
        <div className="absolute inset-x-0 bottom-px border-b border-border" aria-hidden />
        {since !== null && since > range.from && (
          <div
            aria-hidden
            data-unrecorded
            className="absolute top-2 bottom-px border-r border-muted-foreground bg-muted"
            style={{
              left: PAD,
              width: `calc((100% - ${2 * PAD}px) * ${(Math.min(since, end) - range.from) / (range.to - range.from)})`,
            }}
          />
        )}
        <ChartContainer
          config={config}
          className="aspect-auto size-full"
          initialDimension={{ width: 600, height: LANE_H }}
        >
          <ComposedChart data={data} margin={{ top: 8, right: PAD, bottom: 1, left: PAD }}>
            <XAxis
              dataKey="t"
              type="number"
              domain={[range.from, range.to]}
              hide
              allowDataOverflow
            />
            {/* A square-root scale, so one agent still shows beside a busy moment. */}
            <YAxis type="number" scale="sqrt" domain={[0, yMax * 2]} hide />
            <Area
              dataKey="v"
              type="stepAfter"
              stroke="none"
              fill="var(--color-v)"
              fillOpacity={0.7}
              isAnimationActive={false}
            />
            <Scatter
              data={marks}
              dataKey="y"
              isAnimationActive={false}
              shape={(props: {
                cx?: number;
                cy?: number;
                payload?: { kind: Mark["kind"]; ok: boolean; count: number };
              }) =>
                props.cx === undefined || props.cy === undefined || !props.payload?.kind ? (
                  <g />
                ) : (
                  // A glyph holding several marks is drawn larger; the readout lists them.
                  <MarkGlyph
                    kind={props.payload.kind}
                    ok={props.payload.ok}
                    x={props.cx}
                    y={props.cy}
                    size={props.payload.count > 1 ? 5 : 4}
                  />
                )
              }
            />
          </ComposedChart>
        </ChartContainer>
        {cursor !== null && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-y-0 w-px bg-foreground/60"
            style={{ left: pct(cursor) }}
          />
        )}
      </div>
    </div>
  );
}

const hoursText = (h: number) => (h < 1 ? `${Math.round(h * 60)} min` : `${h.toFixed(1)} h`);

export { clock };
