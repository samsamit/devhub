// The top of the dashboard: the Now strip (live state, whatever the range)
// and the range tiles, each a number, how it compares with the period before
// and a small trend. Laid out by the view's own width (@container/dash): a
// narrow view gets rows, a wide one a strip and a grid of tiles.

import { useNeedsYouCount } from "@dev-hub/core/client";
import {
  Badge,
  Bar,
  BarChart,
  ChartContainer,
  Progress,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  cn,
  type ChartConfig,
} from "@dev-hub/core/ui";
import { Fragment, type ReactNode } from "react";
import type { Account, NowRow, Sources } from "../contract.ts";
import { fullTime, plural, until, when } from "./format.ts";

// ---- Now ----

function NowItem({
  label,
  children,
  title,
  wrap,
}: {
  label: string;
  children: ReactNode;
  title?: string;
  /** Its parts may take more than one line, for one with many. */
  wrap?: boolean;
}) {
  return (
    <div
      className="flex min-w-0 items-center justify-between gap-3 py-2 @2xl/dash:flex-col @2xl/dash:items-start @2xl/dash:justify-start @2xl/dash:gap-0.5 @2xl/dash:py-0"
      title={title}
    >
      <span className="text-xs text-muted-foreground">{label}</span>
      <span
        className={cn(
          "flex max-w-full min-w-0 items-center gap-1.5 text-sm font-medium whitespace-nowrap tabular-nums",
          wrap && "flex-wrap justify-end @2xl/dash:justify-start",
        )}
      >
        {children}
      </span>
    </div>
  );
}

const quiet = (text: string) => (
  <span className="shrink-0 font-normal whitespace-nowrap text-muted-foreground">{text}</span>
);

export function NowStrip({
  rows,
  sources,
  accounts,
  all,
}: {
  rows: readonly NowRow[];
  sources: Sources;
  accounts: readonly Account[];
  /** Every visible project is shown, so what Needs you holds of other features counts too. */
  all: boolean;
}) {
  const items = useNeedsYouCount();
  const sum = (pick: (r: NowRow) => number | null | undefined) =>
    rows.reduce((n, r) => n + (pick(r) ?? 0), 0);
  const running = sum((r) => r.sessions.running);
  const subagents = sum((r) => r.sessions.subagents);
  const sessionsNeed = sum((r) => r.sessions.needsYou);
  const needs = sessionsNeed + (all ? items : 0);
  const unread = sum((r) => r.sessions.unread);
  const failed = sum((r) => r.sessions.failed);
  // Two projects on one repo have the same PRs: each repo counts once (who must act is per project).
  const repos = [
    ...new Map(rows.flatMap((r) => (r.pulls ? [[r.pulls.repo, r.pulls]] : []))).values(),
  ];
  const pulls = {
    open: repos.reduce((n, p) => n + p.open, 0),
    failing: repos.reduce((n, p) => n + p.failing, 0),
    unread: repos.reduce((n, p) => n + p.checksUnread, 0),
    stale: rows.filter((r) => r.pulls && !r.pulls.current).map((r) => r.name),
  };
  const withTickets = rows.filter((r) => r.tickets !== null);
  const one = rows.length === 1 ? rows[0] : undefined;
  const now = Date.now();
  const nextRun = rows
    .flatMap((r) => (r.schedules?.next ? [{ ...r.schedules.next, project: r.name }] : []))
    .toSorted((a, b) => a.at.localeCompare(b.at))[0];
  const waitingCandidates = sum((r) => r.hiring?.waiting);

  return (
    <section
      aria-label="Now"
      className="grid grid-cols-1 divide-y rounded-lg border bg-card px-3 @2xl/dash:flex @2xl/dash:flex-wrap @2xl/dash:gap-x-8 @2xl/dash:gap-y-3 @2xl/dash:divide-y-0 @2xl/dash:py-2.5"
    >
      <NowItem label="Agents at work">
        {running}
        {subagents > 0 && quiet(`+ ${plural(subagents, "subagent")}`)}
      </NowItem>
      <NowItem
        label="Needs you"
        wrap
        title={
          all
            ? `${plural(sessionsNeed, "session")} waiting for you and ${plural(items, "other thing")} in Needs you. Failed and unread sessions are counted apart.`
            : "Sessions in these projects waiting for you. Failed and unread sessions are counted apart."
        }
      >
        {needs > 0 ? (
          <Badge className="bg-status-waiting-soft text-status-waiting">{needs} need you</Badge>
        ) : (
          quiet("Nothing waits")
        )}
        {unread > 0 && quiet(`· ${unread} unread`)}
      </NowItem>
      <NowItem label="Failed sessions">
        {failed > 0 ? (
          <Badge className="bg-status-danger-soft text-status-danger">{failed} failed</Badge>
        ) : (
          quiet("None")
        )}
      </NowItem>
      {sources.pulls === "on" && repos.length > 0 && (
        <NowItem
          label="Pull requests"
          wrap
          title={[
            pulls.unread > 0
              ? `Checks are read on ${pulls.open - pulls.unread} of ${pulls.open} open PRs: those a ticket or session shows, or that need you.`
              : "",
            pulls.stale.length > 0
              ? `Not kept up to date now, so as last read: ${pulls.stale.join(", ")}.`
              : "",
          ]
            .filter(Boolean)
            .join("\n")}
        >
          {pulls.open} open
          {pulls.failing > 0 && (
            <Badge className="bg-status-danger-soft text-status-danger">
              {pulls.failing} failing checks
            </Badge>
          )}
          {pulls.unread > 0 && quiet(`· ${pulls.unread} with checks not read`)}
          {sum((r) => r.pulls?.toReview) > 0 && quiet(`· ${sum((r) => r.pulls?.toReview)} for you`)}
          {pulls.stale.length > 0 &&
            quiet(
              pulls.stale.length === rows.filter((r) => r.pulls).length
                ? "· as last read"
                : "· some as last read",
            )}
        </NowItem>
      )}
      {sources.tickets === "on" && withTickets.length > 0 && (
        <NowItem
          label="Open tickets"
          wrap
          title={one?.tickets?.byState.map((s) => `${s.state}: ${s.count}`).join("\n")}
        >
          {sum((r) => r.tickets?.open)}
          {one?.tickets &&
            one.tickets.byState.length > 0 &&
            one.tickets.byState
              .slice(0, 3)
              .map((s) => (
                <Fragment key={s.state}>{quiet(`· ${s.count} ${s.state.toLowerCase()}`)}</Fragment>
              ))}
          {one?.tickets &&
            one.tickets.byState.length > 3 &&
            quiet(
              `· ${one.tickets.byState.slice(3).reduce((n, s) => n + s.count, 0)} in other states`,
            )}
        </NowItem>
      )}
      {sources.hiring === "on" && waitingCandidates > 0 && (
        <NowItem label="Candidates">{plural(waitingCandidates, "waits", "wait")}</NowItem>
      )}
      {sources.schedules === "on" && nextRun && (
        <NowItem
          label="Next schedule"
          title={`${nextRun.name}, ${fullTime(Date.parse(nextRun.at))}`}
        >
          <span className="min-w-0 truncate">{nextRun.name}</span>
          {quiet(until(Date.parse(nextRun.at), now))}
        </NowItem>
      )}
      {accounts.map((a) => (
        <AccountItem key={a.id} account={a} many={accounts.length > 1} />
      ))}
    </section>
  );
}

function AccountItem({ account, many }: { account: Account; many: boolean }) {
  const now = Date.now();
  // A window past its reset has started over: what was read before it no longer holds.
  const known = account.windows.filter(
    (w) => w.utilization !== null && !(w.resetsAt && Date.parse(w.resetsAt) <= now),
  );
  if (known.length === 0) {
    if (account.windows.every((w) => w.utilization === null)) return null;
    return (
      <NowItem label={many ? `${account.name} · all projects` : "Account · all projects"}>
        {quiet("Reset, not read since")}
      </NowItem>
    );
  }
  const top = known.toSorted((a, b) => b.utilization! - a.utilization!)[0]!;
  const pct = Math.round(top.utilization!);
  const high = pct >= 90;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          tabIndex={0}
          className="rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <NowItem label={many ? `${account.name} · all projects` : "Account · all projects"}>
            <Progress
              value={pct}
              aria-label={`${top.label} window ${pct}% used`}
              className={cn("h-1.5 w-16", high && "[&>*]:bg-status-warning")}
            />
            <span className={cn(high && "text-status-warning")}>{pct}%</span>
            {quiet(top.label)}
          </NowItem>
        </div>
      </TooltipTrigger>
      <TooltipContent>
        {known.map((w) => (
          <div key={w.label}>
            {w.label}: {Math.round(w.utilization!)}% used
            {w.resetsAt ? `, resets ${when(Date.parse(w.resetsAt), now)}` : ""}
          </div>
        ))}
      </TooltipContent>
    </Tooltip>
  );
}

// ---- Range tiles ----

export type TileData = {
  id: string;
  label: string;
  value: string;
  /** A second line: how it compares, or detail. */
  detail?: string | null;
  /** The value per bucket, for the trend line. */
  trend?: readonly number[];
  tone?: "danger";
  /** A warning line under the detail, said in words (e.g. "2 failed"). */
  alert?: string | null;
};

const trendConfig = {
  v: { label: "Value", color: "var(--muted-foreground)" },
} satisfies ChartConfig;

export function Tiles({ tiles, loading }: { tiles: readonly TileData[]; loading: boolean }) {
  return (
    <div
      className={cn(
        "grid grid-cols-1 gap-2 @md/dash:grid-cols-2 @3xl/dash:grid-cols-3 @6xl/dash:grid-cols-6",
        loading && "opacity-60",
      )}
      aria-busy={loading}
    >
      {tiles.map((t) => (
        <Tile key={t.id} tile={t} />
      ))}
    </div>
  );
}

function Tile({ tile }: { tile: TileData }) {
  const data = tile.trend?.map((v, i) => ({ i, v }));
  const hasTrend = data !== undefined && data.length > 1 && data.some((d) => d.v > 0);
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-lg border bg-card px-3 py-2.5 @md/dash:flex-col @md/dash:items-stretch @md/dash:gap-1">
      <div className="min-w-0 flex-1">
        <div className="truncate text-xs text-muted-foreground">{tile.label}</div>
        <div
          className={cn(
            "text-base font-medium tabular-nums",
            tile.tone === "danger" && "text-status-danger",
          )}
        >
          {tile.value}
        </div>
        {tile.detail && (
          <div className="truncate text-xs text-muted-foreground" title={tile.detail}>
            {tile.detail}
          </div>
        )}
        {tile.alert && <div className="truncate text-xs text-status-danger">{tile.alert}</div>}
      </div>
      <div aria-hidden className="h-8 w-24 shrink-0 @md/dash:w-full">
        {hasTrend && (
          <ChartContainer
            config={trendConfig}
            className="aspect-auto size-full"
            initialDimension={{ width: 96, height: 32 }}
          >
            <BarChart
              data={data}
              margin={{ top: 2, right: 0, bottom: 0, left: 0 }}
              barCategoryGap={1}
            >
              <Bar
                dataKey="v"
                fill="var(--color-v)"
                fillOpacity={0.45}
                radius={1}
                minPointSize={(v) => (v ? 2 : 0)}
                isAnimationActive={false}
              />
            </BarChart>
          </ChartContainer>
        )}
      </div>
    </div>
  );
}
