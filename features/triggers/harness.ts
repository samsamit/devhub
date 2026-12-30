// The stand-ins and the boot shared by the triggers tests. Triggers at the verb seam (docs/specs/triggers.md): the other features are
// stand-ins that answer the verbs triggers calls and emit the events it hears;
// core's own verbs (hub.customisations, hub.customise) are real, and so is the
// feature runtime, so the manifest's `on` handlers hear the bus as in dev-hub.
// The clock is moved by hand.

import {
  createEventBus,
  createFeatureRuntime,
  createRegistry,
  createVerbContext,
  defineFeature,
  defineVerb,
  openDatabase,
  type Customisation,
  type DatabaseSync,
  type HubEvent,
  type VerbContext,
} from "@dev-hub/core";
import { z } from "zod";
import { createTriggersFeature } from "./manifest.ts";
import { SETTLE_MS } from "./engine.ts";

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const START = Date.parse("2026-12-14T09:00:00.000Z");

export type Ticket = {
  id: string;
  projectId: string;
  key: string;
  title: string;
  state: string;
  category: "open" | "done";
  sessionIds: string[];
  roomIds: string[];
  fields: Record<string, string>;
  commentCount: number;
};
export type Session = {
  id: string;
  projectId: string;
  parentId: string | null;
  title: string;
  status: string;
  unread?: boolean;
  archivedAt?: string | null;
  role?: string | null;
  permissionMode?: string;
  directory?: string | null;
  live?: boolean;
};

export type Pr = {
  repo: string;
  number: number;
  title: string;
  state: "open" | "draft" | "merged" | "closed";
  checks: { state: "passing" | "failing" | "running" | "none" } | null;
  review: "approved" | "changesRequested" | "reviewRequested" | "none" | null;
  attention: "reviewRequested" | "changesRequested" | "checksFailing" | "readyToMerge" | "none";
};
export type Workspace = {
  id: string;
  projectId: string;
  ticketId: string;
  ticketKey: string;
  kind: "worktree" | "custom";
  path: string;
  branch: string | null;
  status: "ok" | "missing" | "broken";
  changes: number | null;
  commits: number | null;
  merged: boolean | null;
  pull: "merged" | "closed" | "open" | "draft" | "none" | null;
  mergeOk: boolean;
  session: { id: string; title: string } | null;
  ready: boolean;
  ticket: { key: string; title: string; state: string; category: "open" | "done" } | null;
};

/** What the stand-ins hold; it outlives a restart of the feature, as the other features' data does. */
export function world() {
  return {
    projects: [
      { id: "p1", name: "app", path: "/work/app", hidden: false },
      { id: "p2", name: "api", path: "/work/api", hidden: false },
    ],
    tickets: [] as Ticket[],
    sessions: [] as Session[],
    rooms: [] as {
      id: string;
      projectId: string;
      status: string;
      members: { sessionId: string | null }[];
    }[],
    /** What the stand-ins were asked, by whom. */
    stops: [] as { id: string; caller?: string; session?: string }[],
    archives: [] as { id: string; caller?: string }[],
    comments: [] as { input: Record<string, unknown>; from?: string; caller?: string }[],
    reports: [] as Record<string, unknown>[],
    /** The jobs started (the verb, its input, who asked) and the modes set after. */
    starts: [] as { verb: string; input: Record<string, any>; caller?: string; session?: string }[],
    /** The ticket has a room open already (T-97): tickets.start in a room answers it. */
    openRoom: false,
    modes: [] as { id: string; mode: string; caller?: string }[],
    moves: [] as { ticketId: string; state: string; from?: string; trigger?: string }[],
    /** pulls: each project's PRs and which ticket shows which. */
    prs: [] as (Pr & { projectId: string })[],
    prMatches: [] as { projectId: string; ticketId: string; prs: number[] }[],
    failPulls: false,
    /** The repo pulls.forProject says it reads; null as the real verb answers for a project with none. */
    prRepo: "o/app" as string | null,
    /** PR numbers outside the newest-50 window the list shows (matched ones still show). */
    prWindow: new Set<number>(),
    pullLists: 0,
    /** workspaces: what list answers, how often it was asked, and what remove was asked. */
    workspaces: [] as Workspace[],
    workspaceLists: 0,
    removals: [] as { workspaceId: string; requireMerged?: boolean; caller?: string }[],
    refuseRemove: null as string | null,
    /** The removals that were put to the person instead (a workspace with changes, asked). */
    asks: [] as { workspaceId: string; askedBy?: string }[],
    /** The person kept these changes: the verb answers that and asks nothing. */
    keptChanges: false,
    /** A usage limit that holds until this time (ISO), or null. */
    resets: null as string | null,
    failModes: false,
    lead: { sessionId: null as string | null, projectId: "p-lead" },
    leadReportTold: true,
    failStops: false,
    failLead: false,
    failComments: false,
    /** Run inside the stand-ins' list verbs, once armed: a window for a change in the middle of a check. */
    hooks: {} as {
      tickets?: () => unknown;
      sessions?: () => unknown;
      comment?: () => unknown;
      /** Inside sessions.stop, before it looks at the session. */
      stop?: () => unknown;
      /** Inside workspaces.remove, once the workspace is gone. */
      removed?: () => unknown;
    },
  };
}
export type World = ReturnType<typeof world>;

/** A clock moved by hand; `after` lets the feature's queue run between steps. */
export function manualClock() {
  let now = START;
  const timers = new Map<number, { at: number; run: () => void }>();
  let seq = 0;
  const clock = {
    now: () => now,
    setTimer: (run: () => void, ms: number) => {
      timers.set(++seq, { at: now + ms, run });
      return seq;
    },
    clearTimer: (timer: unknown) => void timers.delete(timer as number),
  };
  return {
    clock,
    timers,
    after: async () => {},
    async advance(ms: number) {
      const target = now + ms;
      for (let turns = 0; ; turns++) {
        if (turns > 2_000) throw new Error("a timer loop: timers keep coming due");
        const next = [...timers.entries()]
          .filter(([, t]) => t.at <= target)
          .toSorted(([, a], [, b]) => a.at - b.at)[0];
        if (!next) break;
        timers.delete(next[0]);
        now = Math.max(now, next[1].at);
        next[1].run();
        await this.after();
      }
      now = target;
      await this.after();
    },
  };
}

const ticketsCustomisations: Customisation[] = [
  {
    name: "structure",
    description: "States and fields, as the tickets feature has them.",
    schema: {
      states: {
        kind: "records",
        key: "name",
        covers: "category",
        fields: {
          name: { kind: "text", format: "name" },
          category: { kind: "enum", values: ["open", "done"] },
        },
      },
      fields: {
        kind: "records",
        key: "name",
        fields: {
          name: { kind: "text", format: "name" },
          label: { kind: "text" },
          type: { kind: "enum", values: ["markdown", "link", "text", "choice", "comments"] },
          options: { kind: "text" },
        },
      },
    },
    default: {
      states: [
        { name: "todo", category: "open" },
        { name: "review", category: "open" },
        { name: "done", category: "done" },
      ],
      fields: [
        { name: "description", label: "Description", type: "markdown", options: "" },
        { name: "discussion", label: "Discussion", type: "comments", options: "" },
        { name: "area", label: "Area", type: "choice", options: "web, api" },
      ],
    },
  },
  {
    name: "start",
    description: "How tickets start (T-97).",
    schema: { as: { kind: "enum", values: ["session", "room"] } },
    default: { as: "session" },
  },
  {
    name: "sidebar",
    description: "Which tickets the sidebar lists; here it carries the subjects.",
    schema: { show: { kind: "rules" } },
    default: { show: [[]] },
    subjects: {
      fixed: [
        {
          name: "state",
          type: "enum",
          label: "State",
          values: { fromRecords: { customisation: "structure", list: "states", name: "name" } },
        },
        { name: "category", type: "enum", label: "Category", values: ["open", "done"] },
        {
          name: "sessions",
          type: "enum",
          label: "Sessions",
          values: ["needsYou", "error", "running", "idle", "none"],
        },
        { name: "unread", type: "enum", label: "Unread", values: ["yes", "no"] },
      ],
      fromRecords: {
        customisation: "structure",
        list: "fields",
        name: "name",
        label: "label",
        prefix: "field.",
        type: "type",
        options: "options",
        added: true,
        types: {
          text: "text",
          choice: "choice",
          link: "link",
          markdown: "presence",
          comments: "presence",
        },
      },
    },
  },
];

const loose = z.record(z.string(), z.unknown());

export async function boot(options: {
  w?: World;
  db?: DatabaseSync;
  time?: ReturnType<typeof manualClock>;
  lead?: boolean;
  rooms?: boolean;
  /** More features, e.g. the real workspaces for an integration test. */
  extra?: ReturnType<typeof defineFeature>[];
  pulls?: boolean;
  workspaces?: boolean;
}) {
  const w = options.w ?? world();
  const db = options.db ?? openDatabase(":memory:");
  const time = options.time ?? manualClock();
  const bus = createEventBus();
  const events: HubEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const verb = (
    name: string,
    run: (input: Record<string, any>, ctx: VerbContext) => unknown,
    risk: "read" | "write" | "approve" = "read",
  ) =>
    defineVerb({
      name,
      risk,
      scope: "free",
      description: `${name}, faked for the triggers tests.`,
      input: loose,
      output: z.unknown(),
      run: async (input, ctx) => run(input, ctx),
    });
  const upsertTicket = (t: Ticket) => bus.emit({ type: "tickets.upserted", ticket: { ...t } });
  const upsertSession = (s: Session) => bus.emit({ type: "sessions.upserted", session: { ...s } });
  const startJob = (verbName: string, input: Record<string, any>, ctx: VerbContext) => {
    w.starts.push({
      verb: verbName,
      input,
      caller: ctx.caller,
      ...(ctx.session ? { session: ctx.session } : {}),
    });
    const s: Session = {
      id: `job${w.starts.length}`,
      projectId: input.projectId,
      parentId: null,
      title: input.prompt,
      status: "starting",
      permissionMode: input.permissionMode,
    };
    w.sessions.push(s);
    upsertSession(s);
    return s;
  };
  const features = [
    defineFeature({
      name: "projects",
      description: "Projects, faked for the triggers tests.",
      verbs: [verb("projects.list", () => ({ projects: w.projects }))],
    }),
    defineFeature({
      name: "tickets",
      description: "Tickets, faked for the triggers tests.",
      customisations: ticketsCustomisations,
      verbs: [
        verb("tickets.list", async ({ projectId }) => {
          await w.hooks.tickets?.();
          return { tickets: w.tickets.filter((t) => !projectId || t.projectId === projectId) };
        }),
        verb(
          "tickets.update",
          ({ ticketId, state, trigger }, ctx) => {
            const t = w.tickets.find((x) => x.id === ticketId)!;
            // As the real verb: a state the project lacks is refused, `trigger` is the feature's own.
            if (!["todo", "review", "done"].includes(state))
              throw new Error(`there is no state "${state}"`);
            if (trigger !== undefined && ctx.from !== "triggers")
              throw new Error("only the triggers feature");
            w.moves.push({ ticketId, state, from: ctx.from, trigger });
            t.state = state;
            t.category = state === "done" ? "done" : "open";
            upsertTicket(t);
            return { ticket: t };
          },
          "write",
        ),
        verb("tickets.get", ({ ticketId }) => {
          const t = w.tickets.find((x) => x.id === ticketId || x.key === ticketId);
          if (!t) throw new Error("no ticket");
          return { ticket: t };
        }),
        verb(
          "tickets.start",
          ({ ticketId, ...rest }, ctx) => {
            if (rest.permissionMode && !["default", "plan"].includes(rest.permissionMode)) {
              throw new Error("tickets.start takes default or plan");
            }
            const inRoom = { id: "r1", title: "T-1 · Review" };
            if (rest.as === "room" && w.openRoom)
              return { room: { ...inRoom, members: [] }, existing: true };
            const session = startJob("tickets.start", { ticketId, ...rest }, ctx);
            if (rest.as === "room") {
              const members = [{ name: "lead", sessionId: session.id }];
              w.rooms.push({ id: "r1", projectId: "p1", status: "open", members });
              return { room: { ...inRoom, members } };
            }
            w.tickets.find((x) => x.id === ticketId)!.sessionIds.push(session.id);
            upsertTicket(w.tickets.find((x) => x.id === ticketId)!);
            return { session };
          },
          "write",
        ),
        verb(
          "tickets.comment",
          async (input, ctx) => {
            await w.hooks.comment?.();
            if (w.failComments) throw new Error("the project's tickets have no comment thread");
            w.comments.push({ input, from: ctx.from, caller: ctx.caller });
            const t = w.tickets.find((x) => x.id === input.ticketId)!;
            t.commentCount += 1;
            upsertTicket(t);
            return { comment: { seq: t.commentCount } };
          },
          "write",
        ),
      ],
    }),
    defineFeature({
      name: "sessions",
      description: "Sessions, faked for the triggers tests.",
      verbs: [
        verb("sessions.list", async ({ projectId, archived }) => {
          await w.hooks.sessions?.();
          return {
            sessions: w.sessions.filter(
              (s) =>
                (!projectId || s.projectId === projectId) &&
                (archived === undefined || !!s.archivedAt === archived),
            ),
          };
        }),
        verb(
          "sessions.start",
          (input, ctx) => ({ session: startJob("sessions.start", input, ctx) }),
          "write",
        ),
        verb(
          "sessions.setPermissionMode",
          ({ id, mode }, ctx) => {
            if (w.failModes) throw new Error("the session is gone");
            w.modes.push({ id, mode, caller: ctx.caller });
            const s = w.sessions.find((x) => x.id === id)!;
            s.permissionMode = mode;
            return { session: s };
          },
          "approve",
        ),
        verb("sessions.account", () => ({
          limits: { fiveHour: w.resets ? { status: "rejected", resetsAt: w.resets } : null },
        })),
        verb(
          "sessions.archive",
          ({ id, ifIdle }, ctx) => {
            const s = w.sessions.find((x) => x.id === id)!;
            if (ifIdle && (s.status === "running" || s.status === "starting")) {
              return { session: s, refused: "mid-turn" };
            }
            w.archives.push({ id, caller: ctx.caller });
            s.archivedAt = new Date().toISOString();
            upsertSession(s);
            return { session: s };
          },
          "write",
        ),
        verb(
          "sessions.stop",
          ({ id, ifIdle }, ctx) => {
            if (w.failStops) throw new Error("the session is gone");
            w.hooks.stop?.();
            const busy = w.sessions.find((x) => x.id === id)!;
            if (ifIdle && (busy.status === "running" || busy.status === "starting")) {
              return { session: busy, refused: "mid-turn" };
            }
            w.stops.push({
              id,
              caller: ctx.caller,
              ...(ctx.session ? { session: ctx.session } : {}),
            });
            const s = w.sessions.find((x) => x.id === id)!;
            s.status = "stopped";
            upsertSession(s);
            return { session: s };
          },
          "write",
        ),
      ],
    }),
    ...(options.lead
      ? [
          defineFeature({
            name: "lead",
            description: "The lead, faked for the triggers tests.",
            verbs: [
              verb("lead.visible", () => {
                if (w.failLead) throw new Error("the lead is down");
                return { lead: { sessionId: w.lead.sessionId, projectId: w.lead.projectId } };
              }),
              verb(
                "lead.report",
                (input) => {
                  w.reports.push(input);
                  return w.leadReportTold
                    ? { told: true }
                    : { told: false, reason: "the lead doesn't see that project" };
                },
                "write",
              ),
            ],
          }),
        ]
      : []),
    ...(options.pulls
      ? [
          defineFeature({
            name: "pulls",
            description: "Pull requests, faked for the triggers tests.",
            verbs: [
              verb("pulls.forProject", ({ projectId, open }) => {
                if (w.failPulls) throw new Error("GitHub can't be read");
                w.pullLists += 1;
                if (w.prRepo === null)
                  return { status: { repo: null }, prs: [], matches: [], matched: [] };
                const prs = w.prs.filter((p) => p.projectId === projectId);
                const matches = w.prMatches
                  .filter((m) => m.projectId === projectId)
                  .map((m) => ({ on: "ticket", id: m.ticketId, prs: m.prs }));
                const named = new Set(matches.flatMap((m) => m.prs));
                return {
                  status: { repo: w.prRepo },
                  prs: prs.filter(
                    (p) =>
                      !w.prWindow.has(p.number) &&
                      (open === false || p.state === "open" || p.state === "draft"),
                  ),
                  matches,
                  matched: prs.filter((p) => named.has(p.number)),
                };
              }),
            ],
          }),
        ]
      : []),
    ...(options.workspaces
      ? [
          defineFeature({
            name: "workspaces",
            description: "Workspaces, faked for the triggers tests.",
            verbs: [
              verb("workspaces.list", ({ projectId }) => {
                w.workspaceLists += 1;
                return { workspaces: w.workspaces.filter((x) => x.projectId === projectId) };
              }),
              verb(
                "workspaces.remove",
                ({ projectId, workspaceId, requireMerged, ask, askedBy }, ctx) => {
                  const at = w.workspaces.findIndex((x) => x.id === workspaceId);
                  if (ask && w.workspaces[at]?.changes && w.keptChanges) {
                    return {
                      removed: false,
                      asked: false,
                      report: "you chose to keep its changes; it stays until they differ",
                    };
                  }
                  if (ask && w.workspaces[at]?.changes) {
                    w.asks.push({ workspaceId, askedBy });
                    const n = w.workspaces[at]!.changes!;
                    return {
                      removed: false,
                      asked: true,
                      report: `asked you in Needs you: ${n} file${n === 1 ? "" : "s"} with uncommitted changes`,
                    };
                  }
                  w.removals.push({ workspaceId, requireMerged, caller: ctx.caller });
                  if (w.refuseRemove) throw new Error(w.refuseRemove);
                  const [gone] = w.workspaces.splice(at, 1);
                  bus.emit({
                    type: "workspaces.removed",
                    projectId,
                    workspaceId,
                    ticketId: gone!.ticketId,
                  });
                  w.hooks.removed?.();
                  return { removed: true, asked: false, report: `removed worktree ${gone!.path}` };
                },
                "approve",
              ),
            ],
          }),
        ]
      : []),
    ...(options.extra ?? []),
    ...(options.rooms
      ? [
          defineFeature({
            name: "rooms",
            description: "Rooms, faked for the triggers tests.",
            verbs: [
              verb("rooms.list", ({ projectId }) => ({
                rooms: w.rooms.filter((r) => !projectId || r.projectId === projectId),
              })),
            ],
          }),
        ]
      : []),
  ];
  const triggers = createTriggersFeature({ clock: time.clock });
  const registry = createRegistry([]);
  const runtime = createFeatureRuntime({ registry, db, bus });
  await runtime.apply([...features, triggers]);
  const ticks = async () => {
    for (let i = 0; i < 60; i++) await Promise.resolve();
  };
  const settleQueue = async () => {
    // Until the queue stops taking work: each round may enqueue the next.
    for (let i = 0, last; i < 100 && last !== triggers.engine.idle(); i++) {
      last = triggers.engine.idle();
      await ticks();
      await last;
    }
  };
  time.after = settleQueue;
  await settleQueue();
  const ctx = createVerbContext({ registry, db, bus });
  const agent = (session = "agent-session") => ctx.as!("agent", { session });
  const call = async <T = any>(name: string, input: unknown = {}, via: VerbContext = ctx) =>
    (await via.call!(name, input)) as T;
  let n = 0;
  const h = {
    w,
    db,
    time,
    bus,
    events,
    registry,
    runtime,
    features,
    triggers,
    ctx,
    agent,
    call,
    settleQueue,
    ticks,
    /** An event reaches triggers, which waits the settle window and reads the item. */
    async settle() {
      await ticks();
      await time.advance(SETTLE_MS);
    },
    ticket(patch: Partial<Ticket> = {}): Ticket {
      n += 1;
      const t: Ticket = {
        id: `t${n}`,
        projectId: "p1",
        key: `T-${n}`,
        title: `Ticket ${n}`,
        state: "todo",
        category: "open",
        sessionIds: [],
        roomIds: [],
        fields: {},
        commentCount: 0,
        ...patch,
      };
      w.tickets.push(t);
      return t;
    },
    session(patch: Partial<Session> = {}): Session {
      n += 1;
      const s: Session = {
        id: `s${n}`,
        projectId: "p1",
        parentId: null,
        title: `Session ${n}`,
        status: "idle",
        ...patch,
      };
      w.sessions.push(s);
      return s;
    },
    /** A ticket with a linked session. */
    work(status = "idle", patch: Partial<Ticket> = {}) {
      const s = h.session({ status });
      return { ticket: h.ticket({ sessionIds: [s.id], ...patch }), session: s };
    },
    /** Changes a ticket and tells triggers, as the tickets feature would. */
    change(t: Ticket, patch: Partial<Ticket>) {
      Object.assign(t, patch);
      upsertTicket(t);
    },
    pr(patch: Partial<Pr> & { projectId?: string } = {}) {
      n += 1;
      const p = {
        projectId: "p1",
        repo: "o/app",
        number: 100 + n,
        title: `PR ${n}`,
        state: "open" as const,
        checks: { state: "running" as const },
        review: "none" as const,
        attention: "none" as const,
        ...patch,
      };
      w.prs.push(p);
      return p;
    },
    /** Changes a PR and tells triggers, as pulls would. */
    changePr(p: Pr, patch: Partial<Pr>) {
      Object.assign(p, patch);
      bus.emit({ type: "pulls.pr", pr: { ...p } });
    },
    workspace(patch: Partial<Workspace> = {}) {
      n += 1;
      const ticket = patch.ticketId
        ? w.tickets.find((t) => t.id === patch.ticketId)!
        : h.ticket({ category: "done", state: "done" });
      const x: Workspace = {
        id: `w${n}`,
        projectId: "p1",
        ticketId: ticket.id,
        ticketKey: ticket.key,
        kind: "worktree",
        path: `/work/app/.claude/worktrees/${ticket.key}`,
        branch: `${ticket.key}-x`,
        status: "ok",
        changes: 0,
        commits: 1,
        merged: true,
        pull: null,
        mergeOk: true,
        session: null,
        ready: true,
        ticket: {
          key: ticket.key,
          title: ticket.title,
          state: ticket.state,
          category: ticket.category,
        },
        ...patch,
      };
      // As workspaces computes it, unless the test says otherwise.
      if (patch.mergeOk === undefined) {
        x.mergeOk = x.commits === 0 || x.merged === true || x.pull === "merged";
      }
      w.workspaces.push(x);
      return x;
    },
    changeWorkspace(x: Workspace, patch: Partial<Workspace>) {
      Object.assign(x, patch);
      bus.emit({ type: "workspaces.upserted", workspace: { ...x } });
    },
    setStatus(s: Session, status: string) {
      s.status = status;
      upsertSession(s);
    },
    done: (t: Ticket) => h.change(t, { state: "done", category: "done" }),
    create(over: Record<string, unknown> = {}, via: VerbContext = ctx) {
      return call<{ trigger: any }>(
        "triggers.create",
        {
          projectId: "p1",
          name: "Done cleanup",
          kind: "ticket",
          conditions: [{ on: "category", is: "done" }],
          heldForMin: 30,
          actions: [{ type: "stopSessions" }],
          ...over,
        },
        via,
      ).then((r) => r.trigger);
    },
    async switchOn(trigger: { id: string; projectId: string | null }) {
      const { trigger: t, meaningsHash } = await call("triggers.get", {
        projectId: trigger.projectId,
        triggerId: trigger.id,
      });
      return call<{ trigger: any; matching: number }>("triggers.setOn", {
        projectId: trigger.projectId,
        triggerId: trigger.id,
        on: true,
        hash: t.definitionHash,
        meaningsHash,
      });
    },
    /** A trigger made and switched on by the person. */
    async running(over: Record<string, unknown> = {}) {
      const t = await h.create(over);
      await h.switchOn(t);
      await settleQueue();
      return t;
    },
    runs: async (t: { id: string; projectId: string | null }) =>
      (await call<{ runs: any[] }>("triggers.runs", { projectId: t.projectId, triggerId: t.id }))
        .runs,
    get: async (t: { id: string; projectId: string | null }) =>
      (await call<{ trigger: any }>("triggers.get", { projectId: t.projectId, triggerId: t.id }))
        .trigger,
  };
  return h;
}
export type Hub = Awaited<ReturnType<typeof boot>>;
