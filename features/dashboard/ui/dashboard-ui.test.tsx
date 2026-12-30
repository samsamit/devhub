// @vitest-environment happy-dom
// What the range's tiles say of time dev-hub didn't record: never a 0, never a trend against it.

import { TooltipProvider } from "@dev-hub/core/ui";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { NowRow, SeriesRow } from "../contract.ts";

const NOW = new Date(2026, 11, 23, 13, 15).getTime();
const at = (day: number, hour: number) => new Date(2026, 11, day, hour).toISOString();

const hub = vi.hoisted(() => ({ since: "", prsReadTo: null as string | null }));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  const project = { id: "web", name: "acme-web", hidden: false };
  const now: NowRow = {
    id: "web",
    name: "acme-web",
    sessions: { running: 1, subagents: 0, needsYou: 0, unread: 2, failed: 0, open: 1 },
    tickets: null,
    pulls: null,
    hiring: null,
    schedules: null,
    unavailable: [],
  };
  const row = (from: string, to: string): SeriesRow => {
    const within = (iso: string) => iso >= from && iso < to;
    const work = [
      { from: at(22, 9), to: at(22, 11) },
      { from: at(22, 20), to: at(22, 22) },
      { from: at(23, 12), to: at(23, 13) },
    ];
    return {
      id: "web",
      name: "acme-web",
      sessionsSince: hub.since,
      spans: work
        .filter((w) => within(w.from) && w.from >= hub.since)
        .map((w) => ({ sessionId: "s", parentId: null, title: "S", status: "running", ...w })),
      cost: [],
      sessionsStarted: [at(22, 9), at(22, 20), at(23, 12)].filter(within),
      ticketsOpened: null,
      ticketsDone: null,
      ticketsSince: null,
      prsMerged: hub.prsReadTo && within(at(22, 9)) ? [{ key: "acme/web#1", at: at(22, 9) }] : [],
      prsReadTo: hub.prsReadTo,
      marks: [],
      runsSince: null,
      unavailable: [],
    };
  };
  const off = "off";
  const answers: Record<string, (input: any) => unknown> = {
    "projects.list": () => ({ projects: [project, { id: "own", name: "helper", hidden: true }] }),
    "dashboard.now": () => ({
      projects: [now],
      sources: { tickets: off, pulls: "on", hiring: off, schedules: off, triggers: off },
      accounts: [],
    }),
    "dashboard.series": ({ from, to }) => ({ projects: [row(from, to)] }),
  };
  return {
    ...real,
    callVerb: async (name: string, input: unknown) => answers[name]!(input),
    listenToHub: () => () => {},
  };
});

const { DashboardView } = await import("./DashboardView.tsx");
const { NowStrip } = await import("./Overview.tsx");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  // happy-dom lays nothing out; the charts need only that it exists.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  hub.prsReadTo = null;
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function tile(params: Record<string, string>, label: string) {
  render(
    <TooltipProvider>
      <DashboardView params={params} pane="center" />
    </TooltipProvider>,
  );
  const name = await waitFor(() => screen.getByText(label));
  return within(name.parentElement!);
}

it("counts since recording began inside the range, and says so instead of comparing", async () => {
  hub.since = at(23, 11);
  const hours = await tile({ range: "today" }, "Agent hours");
  expect(hours.getByText("1.0 h")).toBeTruthy();
  expect(hours.getByText(/^Since /)).toBeTruthy();
  const limits = within(screen.getByRole("list", { name: "What these numbers leave out" }));
  expect(limits.getByText(/recorded since .* nothing before that is counted/)).toBeTruthy();
  expect(limits.getByText(/hidden project helper/)).toBeTruthy();
});

it("shows a dash, not 0, for a range before recording began", async () => {
  hub.since = at(23, 11);
  const hours = await tile(
    { range: "custom", from: "2026-12-22", to: "2026-12-22" },
    "Agent hours",
  );
  expect(hours.getByText("–")).toBeTruthy();
  expect(hours.getByText("Not recorded then")).toBeTruthy();
});

it("compares today with yesterday up to the same time", async () => {
  hub.since = at(1, 0);
  // Yesterday by 13:15: 2 h of work and one session; its evening isn't compared.
  const hours = await tile({ range: "today" }, "Agent hours");
  expect(hours.getByText("down 50% from 2.0 h")).toBeTruthy();
  const started = within(screen.getByText("Sessions started").parentElement!);
  expect(started.getByText("same as before")).toBeTruthy();
});

it("says merges may be missing after a repo was last read, and gives no trend", async () => {
  hub.since = at(1, 0);
  hub.prsReadTo = at(22, 12);
  const prs = await tile({ range: "today" }, "PRs merged");
  expect(prs.getByText("Some may be missing")).toBeTruthy();
  expect(screen.getByText(/acme-web's PRs were last read up to/)).toBeTruthy();
});

it("counts a repo two projects share once, and leaves out a usage window past its reset", () => {
  const pulls = {
    repo: "acme/web",
    open: 3,
    draft: 0,
    failing: 1,
    checksUnread: 0,
    toReview: 0,
    checkedAt: null,
    current: true,
  };
  const row = (id: string): NowRow => ({
    id,
    name: id,
    sessions: { running: 0, subagents: 0, needsYou: 0, unread: 0, failed: 0, open: 0 },
    tickets: null,
    pulls,
    hiring: null,
    schedules: null,
    unavailable: [],
  });
  const windows = [
    { label: "5-hour", utilization: 90, resetsAt: at(23, 12) },
    { label: "Weekly", utilization: 20, resetsAt: at(25, 12) },
  ];
  render(
    <TooltipProvider>
      <NowStrip
        rows={[row("a"), row("b")]}
        sources={{ tickets: "off", pulls: "on", hiring: "off", schedules: "off", triggers: "off" }}
        accounts={[{ id: "own", name: "Main", default: true, windows }]}
        all={false}
      />
    </TooltipProvider>,
  );
  const strip = within(screen.getByRole("region", { name: "Now" }));
  expect(strip.getByText(/^3 open/)).toBeTruthy();
  expect(strip.getByText("1 failing checks")).toBeTruthy();
  expect(strip.getByText("20%")).toBeTruthy();
});
