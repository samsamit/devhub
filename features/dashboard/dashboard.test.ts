import { describe, expect, it } from "vite-plus/test";
import type { NowRow, SeriesRow, Sources } from "./contract.ts";
import { hub, manualClock, type World } from "./fakes.test-helpers.ts";
import { MAX_WAIT_MS, QUIET_MS } from "./live.ts";
import { seriesVerb } from "./verbs/series.ts";

type Now = { projects: NowRow[]; sources: Sources; accounts: { windows: unknown[] }[] };
type Series = { projects: SeriesRow[]; sources: Sources };

const ALL = ["projects", "sessions", "tickets", "pulls", "hiring", "schedules"];

const world = (): World => ({
  projects: [
    { id: "web", name: "acme-web" },
    { id: "api", name: "acme-api" },
    { id: "own", name: "lead", hidden: true },
  ],
  sessions: [
    { id: "s1", projectId: "web", status: "running" },
    { id: "s1a", projectId: "web", parentId: "s1", status: "running" },
    { id: "s2", projectId: "web", status: "waiting" },
    { id: "s3", projectId: "web", status: "idle", unread: true },
    { id: "s4", projectId: "api", status: "error" },
    { id: "s5", projectId: "api", status: "waiting" },
    { id: "s5a", projectId: "api", parentId: "s5", status: "waiting" },
  ],
  tickets: [
    { projectId: "web", state: "Doing" },
    { projectId: "web", state: "To do" },
    { projectId: "web", state: "Doing" },
  ],
  prs: {
    web: [
      { number: 1, state: "open", checks: "failing" },
      { number: 2, state: "draft" },
    ],
  },
  toReview: { web: 1 },
  candidates: { api: 2 },
  schedules: [
    { projectId: "api", id: "n", name: "nightly", on: true, nextAt: "2026-12-22T02:00:00.000Z" },
    { projectId: "api", id: "w", name: "weekly", on: true, nextAt: "2026-12-26T02:00:00.000Z" },
  ],
});

describe("dashboard.now", () => {
  it("gives each visible project's row from every feature that runs", async () => {
    const { call } = await hub(world(), ALL);
    const out = await call<Now>("dashboard.now", {});
    expect(out.projects.map((p) => p.id)).toEqual(["web", "api"]);
    const [web, api] = out.projects;
    expect(web!.sessions).toEqual({
      running: 1,
      subagents: 1,
      // s2 waits; s3's unread turn is counted apart, as Needs you leaves it out.
      needsYou: 1,
      unread: 1,
      failed: 0,
      open: 3,
    });
    expect(web!.tickets).toEqual({
      open: 3,
      byState: [
        { state: "Doing", count: 2 },
        { state: "To do", count: 1 },
      ],
    });
    // The draft's checks aren't read: said, so 1 failing isn't taken for all of them.
    expect(web!.pulls).toMatchObject({
      open: 2,
      draft: 1,
      failing: 1,
      checksUnread: 1,
      toReview: 1,
      current: true,
    });
    // No GitHub repo: no PRs to count, not 0 open.
    expect(api!.pulls).toBeNull();
    // A request counts once along a subagent's chain; an error isn't waiting.
    expect(api!.sessions).toMatchObject({ needsYou: 1, failed: 1 });
    expect(api!.hiring).toEqual({ waiting: 2 });
    expect(api!.schedules).toEqual({
      on: 2,
      next: { name: "nightly", at: "2026-12-22T02:00:00.000Z" },
    });
    expect(out.sources).toEqual({
      tickets: "on",
      pulls: "on",
      hiring: "on",
      schedules: "on",
      triggers: "off",
    });
    expect(out.accounts[0]!.windows).toHaveLength(1);
  });

  it("leaves a switched-off feature's part null, never 0", async () => {
    const { call } = await hub(world(), ["projects", "sessions"]);
    const out = await call<Now>("dashboard.now", {});
    const [web] = out.projects;
    expect(web!.tickets).toBeNull();
    expect(web!.pulls).toBeNull();
    expect(web!.hiring).toBeNull();
    expect(web!.schedules).toBeNull();
    expect(web!.unavailable).toEqual([]);
    expect(out.sources.tickets).toBe("off");
    expect(out.sources.pulls).toBe("off");
  });

  it("leaves out what the calling agent's switches turn off, as if its feature were off", async () => {
    const { ctx } = await hub(world(), ALL);
    // As core runs an agent's call: the verb asks which verbs that agent has off.
    const agent = { ...ctx, switchedOff: (name: string) => name.startsWith("tickets.") };
    const now = ctx.verb!("dashboard.now")!;
    const out = (await now.run({}, agent)) as Now;
    expect(out.sources.tickets).toBe("off");
    expect(out.projects[0]!.tickets).toBeNull();
    expect(out.projects[0]!.pulls).not.toBeNull();
    const series = ctx.verb!("dashboard.series")!;
    const range = { from: "2026-12-20T00:00:00.000Z", to: "2026-12-22T00:00:00.000Z" };
    const rows = (await series.run(range, agent)) as { projects: SeriesRow[] };
    expect(rows.projects[0]!.ticketsDone).toBeNull();
    // Sessions are what the dashboard is made of: with their reads off, it answers nothing.
    const noSessions = { ...ctx, switchedOff: (name: string) => name.startsWith("sessions.") };
    await expect(now.run({}, noSessions)).rejects.toThrow(/sessions' reads are switched off/);
  });

  it("names a source that runs but fails, and keeps the rest of the row", async () => {
    const { call } = await hub({ ...world(), pullsFails: "gh isn't signed in" }, ALL);
    const [web] = (await call<Now>("dashboard.now", {})).projects;
    expect(web!.pulls).toBeNull();
    expect(web!.unavailable).toEqual([{ source: "pulls", reason: "gh isn't signed in" }]);
    expect(web!.tickets?.open).toBe(3);
  });

  it("counts no PRs of a repo never read in full, and marks ones GitHub can't be asked about", async () => {
    const message = "gh isn't signed in";
    const now = async (pullsRead: World["pullsRead"]) => {
      const { call } = await hub({ ...world(), pullsRead }, ALL);
      return (await call<Now>("dashboard.now", {})).projects[0]!;
    };
    const never = await now({ indexed: false, message });
    expect(never.pulls).toBeNull();
    expect(never.unavailable).toEqual([{ source: "pulls", reason: message }]);
    expect((await now({ message })).pulls).toMatchObject({ open: 2, current: false });
  });

  it("reads only the projects asked for, a hidden one too", async () => {
    const { call } = await hub(world(), ALL);
    const out = await call<Now>("dashboard.now", { projectIds: ["own", "api"] });
    expect(out.projects.map((p) => p.id)).toEqual(["api", "own"]);
  });
});

describe("live rows", () => {
  it("re-reads a changed project after a quiet moment and sends only rows that changed", async () => {
    const w = world();
    const manual = manualClock();
    const { call, ctx, dashboard, emitted } = await hub(w, ALL, manual.clock);
    await call("dashboard.now", {});
    w.sessions.push({ id: "s9", projectId: "api", status: "running" });
    const heard = dashboard.on!["sessions.upserted"]!;
    void heard({ type: "sessions.upserted", session: { id: "s9", projectId: "api" } }, ctx);
    void heard({ type: "sessions.upserted", session: { id: "s1", projectId: "web" } }, ctx);
    expect(emitted("dashboard.changed")).toHaveLength(0);
    manual.advance(QUIET_MS);
    await settle();
    const changed = emitted("dashboard.changed").map((e) => (e.row as NowRow).id);
    // web was marked too, but its row is the same: no event for it.
    expect(changed).toEqual(["api"]);
  });

  it("doesn't wait past the longest delay while events keep coming", async () => {
    const w = world();
    const manual = manualClock();
    const { call, ctx, dashboard, emitted } = await hub(w, ALL, manual.clock);
    await call("dashboard.now", {});
    const heard = dashboard.on!["sessions.upserted"]!;
    w.sessions[0]!.status = "idle";
    for (let t = 0; t < MAX_WAIT_MS; t += 1_000) {
      void heard({ type: "sessions.upserted", session: { id: "s1", projectId: "web" } }, ctx);
      manual.advance(1_000);
    }
    await settle();
    expect(emitted("dashboard.changed")).toHaveLength(1);
  });

  it("re-reads every kept row when a feature is switched, and says which sources run", async () => {
    const manual = manualClock();
    const { call, ctx, dashboard, emitted } = await hub(world(), ALL, manual.clock);
    await call("dashboard.now", {});
    void dashboard.on!["hub.features"]!({ type: "hub.features" }, ctx);
    manual.advance(QUIET_MS);
    await settle();
    expect(emitted("dashboard.sources")).toHaveLength(1);
  });

  it("sends nothing once stopped", async () => {
    const w = world();
    const manual = manualClock();
    const { call, ctx, dashboard, emitted } = await hub(w, ALL, manual.clock);
    await call("dashboard.now", {});
    w.sessions.push({ id: "s9", projectId: "api", status: "running" });
    void dashboard.on!["sessions.upserted"]!(
      { type: "sessions.upserted", session: { id: "s9", projectId: "api" } },
      ctx,
    );
    await dashboard.stop?.("switch");
    manual.advance(QUIET_MS);
    await settle();
    expect(emitted("dashboard.changed")).toHaveLength(0);
  });

  it("sends nothing from a re-read still running when it stops", async () => {
    const w = world();
    const manual = manualClock();
    const { call, ctx, dashboard, emitted } = await hub(w, ALL, manual.clock);
    await call("dashboard.now", {});
    w.sessions.push({ id: "s9", projectId: "api", status: "running" });
    void dashboard.on!["sessions.upserted"]!(
      { type: "sessions.upserted", session: { id: "s9", projectId: "api" } },
      ctx,
    );
    manual.advance(QUIET_MS);
    // A few turns, so the re-read is under way (past its first read) when the feature stops.
    for (let i = 0; i < 4; i++) await Promise.resolve();
    await dashboard.stop?.("switch");
    await settle();
    expect(emitted("dashboard.changed")).toHaveLength(0);
  });
});

describe("dashboard.series", () => {
  const range = { from: "2026-12-20T00:00:00.000Z", to: "2026-12-22T00:00:00.000Z" };
  const historyWorld = (): World => ({
    ...world(),
    sessions: [
      { id: "s1", projectId: "web", status: "idle", createdAt: "2026-12-20T08:00:00.000Z" },
      { id: "old", projectId: "web", status: "idle", createdAt: "2026-11-01T08:00:00.000Z" },
    ],
    tickets: [
      { projectId: "web", state: "Done", category: "done", createdAt: "2026-12-21T09:00:00.000Z" },
    ],
    prs: {
      web: [
        { number: 7, state: "merged", mergedAt: "2026-12-21T15:00:00.000Z" },
        { number: 3, state: "merged", mergedAt: "2026-12-01T15:00:00.000Z" },
      ],
    },
    schedules: [{ projectId: "web", id: "n", name: "nightly", on: true, nextAt: null }],
    runs: {
      n: [
        { at: "2026-12-21T02:00:00.000Z", outcome: "started" },
        { at: "2026-12-20T02:00:00.000Z", outcome: "failed" },
        { at: "2026-12-19T02:00:00.000Z", outcome: "started" },
      ],
    },
    activity: [
      {
        id: "web",
        spans: [
          {
            sessionId: "s1",
            parentId: null,
            title: "Fix login",
            status: "running",
            from: "2026-12-20T08:00:00.000Z",
            to: "2026-12-20T10:00:00.000Z",
          },
          {
            sessionId: "s1",
            parentId: null,
            title: "Fix login",
            status: "error",
            from: "2026-12-20T10:00:00.000Z",
            to: "2026-12-20T11:00:00.000Z",
          },
        ],
        cost: [{ bucket: "2026-12-20T08:00:00.000Z", provider: "p1", usd: 1.5 }],
      },
    ],
    history: [
      {
        id: "web",
        changes: [
          {
            ticketId: "t1",
            key: "T-31",
            title: "Add search",
            at: "2026-12-21T12:00:00.000Z",
            state: "Done",
            category: "done",
            prevState: "Doing",
            prevCategory: "open",
          },
          {
            ticketId: "t1",
            key: "T-31",
            title: "Add search",
            at: "2026-12-21T13:00:00.000Z",
            state: "Shipped",
            category: "done",
            prevState: "Done",
            prevCategory: "done",
          },
          {
            ticketId: "t2",
            key: "T-32",
            title: "Adopted closed issue",
            at: "2026-12-21T14:00:00.000Z",
            state: "Done",
            category: "done",
            prevState: null,
            prevCategory: null,
          },
        ],
      },
    ],
  });

  it("gathers what happened in the range into marks and counts", async () => {
    const { call } = await hub(historyWorld(), ALL);
    const [web] = (await call<Series>("dashboard.series", { ...range, projectIds: ["web"] }))
      .projects;
    expect(web!.sessionsStarted).toEqual(["2026-12-20T08:00:00.000Z"]);
    expect(web!.ticketsOpened).toEqual(["2026-12-21T09:00:00.000Z"]);
    // Done to another done state isn't a second ticket done, nor is one made (or adopted) done.
    expect(web!.ticketsDone).toEqual(["2026-12-21T12:00:00.000Z"]);
    expect(web!.prsMerged).toEqual([{ key: "acme/web#7", at: "2026-12-21T15:00:00.000Z" }]);
    expect(web!.cost).toHaveLength(1);
    expect(web!.marks.map((m) => [m.kind, m.ok])).toEqual([
      ["run", false],
      ["failed", false],
      ["run", true],
      ["ticket", true],
      ["pr", true],
    ]);
  });

  it("counts a ticket done once, and not one reopened since", async () => {
    const w = historyWorld();
    const move = (ticketId: string, at: string, category: "open" | "done") => ({
      ticketId,
      key: ticketId,
      title: ticketId,
      at: `2026-12-21T${at}:00.000Z`,
      state: category,
      category,
      prevState: "x",
      prevCategory: category === "done" ? "open" : "done",
    });
    w.history![0]!.changes = [
      move("twice", "08:00", "done"),
      move("back", "09:00", "done"),
      move("twice", "10:00", "open"),
      move("back", "11:00", "open"),
      move("twice", "12:00", "done"),
    ];
    const { call } = await hub(w, ALL);
    const [web] = (await call<Series>("dashboard.series", range)).projects;
    expect(web!.ticketsDone).toEqual(["2026-12-21T12:00:00.000Z"]);
    expect(web!.marks.filter((m) => m.kind === "ticket")).toHaveLength(1);
  });

  it("gives no PR count for a project with no repo, or one not read in full, and says why", async () => {
    const { call } = await hub({ ...historyWorld(), pullsRead: { indexed: false } }, ALL);
    const [web, api] = (await call<Series>("dashboard.series", range)).projects;
    expect(web!.prsMerged).toBeNull();
    expect(web!.unavailable).toEqual([
      { source: "pulls", reason: "acme/web's PRs aren't all read yet" },
    ]);
    expect(api!.prsMerged).toBeNull();
    expect(api!.unavailable).toEqual([]);
  });

  it("says up to when merges are known once pulls no longer polls the repo", async () => {
    const readTo = "2026-12-21T16:00:00.000Z";
    const { call } = await hub({ ...historyWorld(), pullsRead: { readTo } }, ALL);
    const [web] = (await call<Series>("dashboard.series", range)).projects;
    expect(web!.prsMerged).toHaveLength(1);
    expect(web!.prsReadTo).toBe(readTo);
  });

  it("tells agents what wasn't recorded as null, never 0, and since when it is", async () => {
    const reply = async (recordedSince: string) => {
      const { call } = await hub(
        { ...historyWorld(), activity: [], history: [], recordedSince },
        ALL,
      );
      const out = await call<Series>("dashboard.series", { ...range, projectIds: ["web"] });
      return (seriesVerb.agentReply!(out as never, {} as never) as { projects: object[] })
        .projects[0];
    };
    expect(await reply("2026-12-22T10:00:00.000Z")).toMatchObject({
      sessionsSince: "2026-12-22T10:00:00.000Z",
      agentHours: null,
      peakAgents: null,
      costUsd: null,
      failed: null,
      ticketsDone: null,
      // These come from the sessions, tickets and PRs themselves.
      sessionsStarted: 1,
      ticketsOpened: 1,
      prsMerged: 1,
    });
    // Recorded for part of the range: what was counted, and since when.
    expect(await reply("2026-12-21T00:00:00.000Z")).toMatchObject({
      sessionsSince: "2026-12-21T00:00:00.000Z",
      agentHours: 0,
      ticketsSince: "2026-12-21T00:00:00.000Z",
      ticketsDone: 0,
    });
  });

  it("says from when runs are whole once more happened than one read gives", async () => {
    const w = historyWorld();
    w.runs!.n = Array.from({ length: 100 }, (_, i) => ({
      at: new Date(Date.parse("2026-12-21T12:00:00.000Z") - i * 60_000).toISOString(),
      outcome: "started",
    }));
    const { call } = await hub(w, ALL);
    const [web] = (await call<Series>("dashboard.series", range)).projects;
    expect(web!.runsSince).toBe("2026-12-21T10:21:00.000Z");
  });

  it("gives agents each project's totals, not its spans", async () => {
    const { call } = await hub(historyWorld(), ALL);
    const out = await call<Series>("dashboard.series", { ...range, projectIds: ["web"] });
    const reply = seriesVerb.agentReply!(
      out as never,
      { ...range, projectIds: ["web"] } as never,
    ) as {
      projects: Record<string, unknown>[];
    };
    expect(reply.projects[0]).toMatchObject({ id: "web", sessionsStarted: 1, ticketsDone: 1 });
    expect(reply.projects[0]).not.toHaveProperty("spans");
  });

  it("leaves switched-off features' series null", async () => {
    const { call } = await hub(historyWorld(), ["projects", "sessions"]);
    const [web] = (await call<Series>("dashboard.series", range)).projects;
    expect(web!.ticketsOpened).toBeNull();
    expect(web!.ticketsDone).toBeNull();
    expect(web!.prsMerged).toBeNull();
    expect(web!.marks.map((m) => m.kind)).toEqual(["failed"]);
  });

  it("refuses a range that ends before it starts or is too long", async () => {
    const { call } = await hub(historyWorld(), ALL);
    await expect(call("dashboard.series", { from: range.to, to: range.from })).rejects.toThrow(
      /before/,
    );
    await expect(
      call("dashboard.series", { from: "2026-01-01T00:00:00Z", to: "2026-12-01T00:00:00Z" }),
    ).rejects.toThrow(/at most/);
  });
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
