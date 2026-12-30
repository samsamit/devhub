// The lead wakes (durable-lead spec, 3): when a session a lead chat started
// moves into idle, waiting or error, dev-hub tells the lead once, in one
// batched turn sent with sessions.send `from: "dev-hub"` when the lead is
// idle. It hears sessions' events through the manifest's `on` map, never polls,
// keeps one row per such session in `lead_reports` (so a restart neither
// repeats nor loses a report), waits for Claude's usage limit to reset, and
// pauses after `pause_after` wakes in a row without the person (`lead_wake`).
// Only what the lead caused reports (T-112): once the person writes in a
// session or posts in a room, it stays theirs until the lead sends there again
// (`lead_drivers`).

import type { DatabaseSync, HubEvent, VerbContext } from "@dev-hub/core";
import { call, createLeadStore, inLeadProject, leadSessionState, listProjects } from "./lead.ts";
import { createRoomLeadStore, type RoomLead } from "./room-lead.ts";

export const wakeMigration = {
  id: "003-lead-wake",
  sql: `CREATE TABLE lead_reports (
      session_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      last_status TEXT NOT NULL,
      report_status TEXT,
      text TEXT NOT NULL DEFAULT '',
      at TEXT,
      told INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE lead_wake (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      is_on INTEGER NOT NULL DEFAULT 1,
      count INTEGER NOT NULL DEFAULT 0,
      pause_after INTEGER NOT NULL DEFAULT 20
    );`,
};

/** The sessions a restart resumed, told in the next wake (docs/specs/restart-resume.md 5). */
export const restartMigration = {
  id: "004-lead-restart",
  sql: `ALTER TABLE lead_wake ADD COLUMN restart_note TEXT;`,
};

/**
 * Who drives a session or a room lead (T-112): `user` once the person wrote in
 * it or posted in its room, `lead` once the lead sent there again. No row is
 * the lead's. `seq` is the room message that set it, so a message delivered
 * late doesn't undo a later one's.
 */
export const driversMigration = {
  id: "007-lead-drivers",
  sql: `CREATE TABLE lead_drivers (
      session_id TEXT PRIMARY KEY,
      driver TEXT NOT NULL,
      seq INTEGER NOT NULL DEFAULT 0
    );`,
};

export type Driver = "lead" | "user";

/** A session dev-hub resumed after a restart (sessions.resumed). */
type Resumed = { id: string; title: string; projectId: string };

/** Statuses that make a report: the turn ended, it needs the person, it failed. */
const SETTLING = new Set(["idle", "waiting", "error"]);
/** Sessions still at work, for the wake's "Still working" line. */
const BUSY = new Set(["starting", "running", "waiting"]);
/**
 * The lead's own statuses in which a wake is sent: its turn is over. Not while
 * it works or its question is open. A failed chat counts: sessions.send resumes
 * it from its transcript, as it does a stopped one, so the next wake recovers it.
 */
const READY = new Set(["idle", "stopped", "error"]);
/**
 * The lead's moves that flush what waits: its turn ended. Failing isn't one:
 * dev-hub doesn't resend into a chat that just failed; the next report,
 * lead.resumeWakes or the person writing sends what it held.
 */
const TURN_ENDED = new Set(["idle", "stopped"]);
/** Sessions finishing together within this make one turn. */
export const SETTLE_MS = 5000;
/** A finished session's last text, cut to this. */
const TEXT_MAX = 1500;
export const PAUSE_AFTER_DEFAULT = 20;
/** The `lead_reports` key of a trigger's report (docs/specs/triggers.md 6): `trigger:<runId>`, no session. */
export const TRIGGER_KEY = "trigger:";
const isTrigger = (r: { session_id: string }) => r.session_id.startsWith(TRIGGER_KEY);

export type WakeState = {
  on: boolean;
  /** Wake turns in a row without a message from the person. */
  count: number;
  pauseAfter: number;
  paused: boolean;
  /** Reports not yet told. */
  held: number;
};

export type WakeEvent = { type: "lead.wakeChanged" } & WakeState;

type Report = {
  session_id: string;
  project_id: string;
  title: string;
  report_status: string;
  text: string;
};

type Summary = {
  id: string;
  projectId: string;
  parentId: string | null;
  title: string;
  status: string;
  startedBy?: string | null;
};

export function createWakeStore(db: DatabaseSync) {
  const row = () =>
    (db.prepare("SELECT is_on, count, pause_after FROM lead_wake WHERE id = 1").get() as
      | { is_on: number; count: number; pause_after: number }
      | undefined) ?? { is_on: 1, count: 0, pause_after: PAUSE_AFTER_DEFAULT };
  const set = (patch: Partial<{ is_on: number; count: number; pause_after: number }>) => {
    const next = { ...row(), ...patch };
    db.prepare(
      `INSERT INTO lead_wake (id, is_on, count, pause_after) VALUES (1, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET is_on = excluded.is_on, count = excluded.count,
         pause_after = excluded.pause_after`,
    ).run(next.is_on, next.count, next.pause_after);
  };
  const untold = () =>
    db
      .prepare(
        "SELECT session_id, project_id, title, report_status, text FROM lead_reports WHERE told = 0 ORDER BY at",
      )
      .all() as Report[];
  return {
    state(): WakeState {
      const r = row();
      // A project un-ticked since is dropped at the flush, so it isn't counted. A question
      // answered since is dropped then too, but counts until that flush looks.
      const held = (
        db
          .prepare(
            "SELECT COUNT(*) AS n FROM lead_reports WHERE told = 0 AND project_id IN (SELECT project_id FROM lead_visible)",
          )
          .get() as { n: number }
      ).n;
      return {
        on: r.is_on === 1,
        count: r.count,
        pauseAfter: r.pause_after,
        paused: r.pause_after > 0 && r.count >= r.pause_after,
        held,
      };
    },
    setOn: (on: boolean) => set({ is_on: on ? 1 : 0 }),
    setCount: (count: number) => set({ count }),
    setPauseAfter: (pauseAfter: number) => set({ pause_after: pauseAfter }),
    lastStatus: (id: string) =>
      (
        db.prepare("SELECT last_status FROM lead_reports WHERE session_id = ?").get(id) as
          | { last_status: string }
          | undefined
      )?.last_status,
    /** Records a session's status; with `report`, a new untold report replacing any untold one. */
    record(s: Summary, report?: { text: string; at: string }) {
      db.prepare(
        `INSERT INTO lead_reports (session_id, project_id, title, last_status) VALUES (?, ?, ?, ?)
         ON CONFLICT (session_id) DO UPDATE SET project_id = excluded.project_id,
           title = excluded.title, last_status = excluded.last_status`,
      ).run(s.id, s.projectId, s.title, s.status);
      if (report) {
        db.prepare(
          "UPDATE lead_reports SET report_status = ?, text = ?, at = ?, told = 0 WHERE session_id = ?",
        ).run(s.status, report.text, report.at, s.id);
      }
    },
    /** A trigger's report (lead.report): kept under `trigger:<runId>`, told in the next wake. */
    addTriggerReport(
      r: { runId: string; projectId: string; title: string; text: string },
      at: string,
    ) {
      db.prepare(
        `INSERT INTO lead_reports (session_id, project_id, title, last_status, report_status, text, at, told)
         VALUES (?, ?, ?, 'trigger', 'trigger', ?, ?, 0)
         ON CONFLICT (session_id) DO UPDATE SET project_id = excluded.project_id,
           title = excluded.title, report_status = 'trigger', text = excluded.text,
           at = excluded.at, told = 0`,
      ).run(`${TRIGGER_KEY}${r.runId}`, r.projectId, r.title, r.text, at);
    },
    untold,
    markTold(ids: readonly string[]) {
      const told = db.prepare("UPDATE lead_reports SET told = 1 WHERE session_id = ?");
      for (const id of ids) told.run(id);
    },
    dropUntold: () => db.exec("UPDATE lead_reports SET told = 1 WHERE told = 0"),
    /** Who drives a session or room lead; undefined before anyone stepped in (the lead's). */
    driver: (id: string) =>
      (
        db.prepare("SELECT driver FROM lead_drivers WHERE session_id = ?").get(id) as
          | { driver: Driver }
          | undefined
      )?.driver,
    /**
     * Sets who drives; false when a room message (`seq`) earlier than the one that
     * last set it comes too late. Without `seq` (a message in the session itself)
     * it always sets, one past the room's last, so no post from before it counts later. The person taking over drops an untold
     * report: they read it where they are.
     */
    setDriver(id: string, driver: Driver, seq?: number): boolean {
      const r = db
        .prepare(
          `INSERT INTO lead_drivers (session_id, driver, seq) VALUES (?, ?, COALESCE(?, 0))
           ON CONFLICT (session_id) DO UPDATE SET driver = excluded.driver,
             seq = COALESCE(?, lead_drivers.seq + 1)
           WHERE ? IS NULL OR ? >= lead_drivers.seq`,
        )
        .run(id, driver, seq ?? null, seq ?? null, seq ?? null, seq ?? null);
      if (r.changes === 0) return false;
      if (driver === "user") {
        db.prepare("UPDATE lead_reports SET told = 1 WHERE session_id = ? AND told = 0").run(id);
      }
      return true;
    },
    /** The sessions a restart resumed, not yet told, or null. */
    restartNote(): Resumed[] | null {
      const r = db.prepare("SELECT restart_note FROM lead_wake WHERE id = 1").get() as
        | { restart_note: string | null }
        | undefined;
      return r?.restart_note ? (JSON.parse(r.restart_note) as Resumed[]) : null;
    },
    setRestartNote(note: Resumed[] | null) {
      set({});
      db.prepare("UPDATE lead_wake SET restart_note = ? WHERE id = 1").run(
        note ? JSON.stringify(note) : null,
      );
    },
  };
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

type Item = {
  id?: string;
  kind: string;
  text?: string;
  status?: string;
  toolName?: string;
  input?: Record<string, unknown>;
  questions?: { question: string }[];
};

/** What an open request asks, as a report words it. */
function askText(item: Item): string {
  // A question's first line is its heading, the rest context (T-114): the report gives headings.
  if (item.kind === "question")
    return (item.questions ?? []).map((q) => q.question.trim().split("\n")[0]!.trim()).join(" ");
  return cut(`permission to use ${item.toolName}: ${JSON.stringify(item.input ?? {})}`, 300);
}

/**
 * What waits for the person right now (sessions.pending), by top-level session:
 * a subagent's request counts as its parent's, whose status it holds at waiting
 * (a forked subagent's doesn't hold it, so it isn't the parent's).
 */
async function openAsks(ctx: VerbContext): Promise<Map<string, string>> {
  const asks = new Map<string, string>();
  const { requests } = await call<{ requests: { sessionId: string; item: Item }[] }>(
    ctx,
    "sessions.pending",
    {},
  );
  if (requests.length === 0) return asks;
  const { sessions } = await call<{ sessions: Summary[] }>(ctx, "sessions.list", {});
  const byId = new Map(sessions.map((s) => [s.id, s]));
  for (const { sessionId, item } of requests) {
    let root = sessionId;
    for (let up = byId.get(root)?.parentId; up; up = byId.get(root)?.parentId) root = up;
    if (byId.get(root)?.status !== "waiting") continue;
    const before = asks.get(root);
    asks.set(root, before ? `${before}; ${askText(item)}` : askText(item));
  }
  return asks;
}

/**
 * What a report says, read from the session's transcript when its status moves.
 * A waiting session's is read at delivery instead (openAsks): it may be answered by then.
 */
async function reportText(ctx: VerbContext, s: Summary): Promise<string> {
  if (s.status === "waiting") return "";
  let items: Item[] = [];
  try {
    items = (await call<{ items: Item[] }>(ctx, "sessions.transcript", { id: s.id })).items;
  } catch {
    // The status alone still makes the report.
  }
  if (s.status === "idle") {
    // Of the turn that just ended only: one that ended without words reports none, not old ones.
    const end = items.findLastIndex((i) => i.kind === "result");
    const before = end < 0 ? items : items.slice(0, end);
    const last = before
      .slice(before.findLastIndex((i) => i.kind === "result") + 1)
      .findLast((i) => i.kind === "assistant" && i.text);
    return last?.text ? cut(last.text.trim(), TEXT_MAX) : "";
  }
  const failure = items.findLast((i) => i.kind === "system" && i.text);
  return failure?.text ? cut(failure.text, TEXT_MAX) : "";
}

/** Whether a user item is its session's first: the prompt it was started with. */
async function isStartPrompt(ctx: VerbContext, id: string, itemId?: string): Promise<boolean> {
  try {
    const { items } = await call<{ items: Item[] }>(ctx, "sessions.transcript", { id });
    return items.find((i) => i.kind === "user")?.id === itemId;
  } catch {
    // Unread, it is taken for the start: the lead keeps hearing, as before T-112.
    return true;
  }
}

const VERB = {
  idle: "finished",
  waiting: "asks the person (still waiting)",
  error: "failed",
  // A room lead's own (docs/specs/room-lead.md).
  closed: "its room closed",
  "took-over": "took over its room's `lead` from you",
} as const;

/** A room lead as a report names it: by its room, whatever its session is called. */
const asReported = (lead: RoomLead, status: string): Summary => ({
  id: lead.sessionId,
  projectId: lead.projectId,
  parentId: null,
  title: `lead · ${lead.title}`,
  status,
});

/** What the main lead is told when a room lead takes over a room it was in (migration). */
export const takeOverText = (lead: { roomId: string; title: string }) =>
  `Room "${lead.title}" (room ${lead.roomId}) has its own lead session now (this one): ` +
  "messages to `lead` in the room go to it, not to you. Read the room with rooms_messages; " +
  "post in it with rooms_post (leave `from` out) and you post as `main-lead`. Leave the " +
  "room's pending messages to `lead` to it: don't answer them in the room yourself.";

function quote(text: string): string {
  return text
    .split("\n")
    .map((l) => `    > ${l}`)
    .join("\n");
}

/** The wake turn's text (spec 3.2). */
export function wakeText(
  reports: readonly (Report & { project: string })[],
  working: readonly { id: string; title: string; project: string; status: string }[],
  lastBeforePause: boolean,
  restarted: readonly { id: string; title: string; project: string }[] = [],
): string {
  const n = reports.length;
  const t = reports.filter(isTrigger).length;
  const r = restarted.length;
  const lines = reports.map((r) => {
    // A trigger's report is worded as the trigger's: it has no session.
    if (isTrigger(r)) return `- Trigger "${r.title}" (project ${r.project}): ${r.text}`;
    // A room lead's took-over notice is kept under a key of its own (`<id>#took-over`).
    const head = `- "${r.title}" (session ${r.session_id.split("#")[0]}, project ${r.project}): ${VERB[r.report_status as keyof typeof VERB] ?? r.report_status}`;
    if (!r.text) return head;
    return r.report_status === "idle" ? `${head}:\n${quote(r.text)}` : `${head}: ${r.text}`;
  });
  const still =
    working.length === 0
      ? "none"
      : working
          .map((w) => `"${w.title}" (session ${w.id}, project ${w.project}): ${w.status}`)
          .join("; ");
  const head = [
    ...(r > 0 ? ["restarted"] : []),
    ...(n - t > 0 || (n === 0 && r === 0)
      ? [`${n - t} session${n - t === 1 ? "" : "s"} reported`]
      : []),
    ...(t > 0 ? [`${t} trigger report${t === 1 ? "" : "s"}`] : []),
    ...(lastBeforePause ? ["wakes pause after this one"] : []),
  ];
  return [
    `[dev-hub · ${head.join(" · ")}]`,
    "",
    ...(r > 0
      ? [
          `dev-hub restarted and is resuming ${r} session${r === 1 ? "" : "s"} its shutdown cut off: ` +
            restarted
              .map((x) => `"${x.title}" (session ${x.id}, project ${x.project})`)
              .join("; ") +
            ".",
          "",
        ]
      : []),
    ...lines,
    ...(n > 0 ? [""] : []),
    `Still working: ${still}.`,
    "",
    "No message from the person. Say in a line or two what this means for them.",
    "Go on only with what they already asked for; anything new waits for them.",
    ...(lastBeforePause
      ? [
          "",
          "This is the last wake in a row without the person: wakes pause until they write " +
            "or press Resume. Tell them so in a line.",
        ]
      : []),
  ].join("\n");
}

type Windows = Record<string, { status: string; resetsAt: string | null } | null>;

/** The latest reset ahead of a rejected window in an account state, or null. */
function heldUntil(state: unknown): string | null {
  const limits = (state as { limits?: Windows } | undefined)?.limits ?? {};
  const ahead = Object.values(limits)
    .filter((w) => w?.status === "rejected" && w.resetsAt && Date.parse(w.resetsAt) > Date.now())
    .map((w) => w!.resetsAt!)
    .toSorted();
  return ahead.at(-1) ?? null;
}

/**
 * The latest reset ahead of a rejected usage-limit window of the lead's own
 * provider (docs/specs/providers.md 6), or null (as rooms' limitResets).
 */
async function limitResets(ctx: VerbContext): Promise<string | null> {
  if (!ctx.verb?.("sessions.account")) return null;
  try {
    const sessionId = createLeadStore(ctx.db).sessionId();
    const input = sessionId ? { sessionId } : {};
    return heldUntil(await call<{ limits: Windows }>(ctx, "sessions.account", input));
  } catch {
    return null;
  }
}

/**
 * The lead's wake, one per feature instance: its `on` handlers, the start and
 * stop hooks' parts, and what the wake verbs call. All work runs one step at
 * a time, so a status heard while a flush sends waits for it.
 */
export function createWake() {
  let queue: Promise<unknown> = Promise.resolve();
  let settle: NodeJS.Timeout | undefined;
  let reset: NodeJS.Timeout | undefined;
  let running = false;
  let base: VerbContext | undefined;

  /** Runs after the work before it; the caller hears this work's failure, the queue goes on. */
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const done = queue.then(work);
    queue = done.catch(() => {});
    return done;
  };
  const logged = (work: Promise<void>) =>
    void work.catch((error: unknown) => console.error("dev-hub: the lead's wake failed", error));
  const asUser = (ctx: VerbContext) => ctx.as?.("user") ?? ctx;
  const changed = (ctx: VerbContext) =>
    ctx.emit({
      type: "lead.wakeChanged",
      ...createWakeStore(ctx.db).state(),
    } satisfies WakeEvent);

  /** Flushes after the settle window; a window already open keeps its time. */
  const schedule = (ctx: VerbContext) => {
    if (!running || settle) return;
    settle = setTimeout(() => {
      settle = undefined;
      logged(flush(base ?? ctx));
    }, SETTLE_MS);
    settle.unref?.();
  };
  const wakeAt = (ctx: VerbContext, iso: string) => {
    clearTimeout(reset);
    // A second past the reset, so the window has turned over. setTimeout holds ~24 days.
    const ms = Math.min(Math.max(Date.parse(iso) - Date.now() + 1000, 0), 2 ** 31 - 1);
    reset = setTimeout(() => {
      reset = undefined;
      logged(flush(base ?? ctx));
    }, ms);
    reset.unref?.();
  };

  const flush = (raw: VerbContext) =>
    serial(async () => {
      if (!running) return;
      const ctx = asUser(raw);
      const wake = createWakeStore(ctx.db);
      const state = wake.state();
      // Wakes off drop a restart note (paused ones keep it, as they keep reports).
      if (!state.on) return wake.setRestartNote(null);
      if (state.paused) return;
      if (wake.untold().length === 0 && !wake.restartNote()) return;
      const lead = await leadSessionState(ctx);
      // No lead chat, or it works or waits for the person: its next turn ending flushes.
      if (!lead || !READY.has(lead.status)) return;
      const resets = await limitResets(ctx);
      if (resets) return wakeAt(ctx, resets);
      const visible = new Set(createLeadStore(ctx.db).visible());
      const pending = wake.untold();
      // A project the person has since un-ticked: dropped, as lead.status leaves it out.
      wake.markTold(pending.filter((r) => !visible.has(r.project_id)).map((r) => r.session_id));
      const seen = pending.filter((r) => visible.has(r.project_id));
      // A question answered, cancelled or stopped since it was recorded: dropped.
      const asks = seen.some((r) => r.report_status === "waiting") ? await openAsks(ctx) : null;
      const settled = (r: Report) => r.report_status === "waiting" && !asks?.has(r.session_id);
      wake.markTold(seen.filter(settled).map((r) => r.session_id));
      const shown = seen
        .filter((r) => !settled(r))
        .map((r) =>
          r.report_status === "waiting" ? { ...r, text: asks?.get(r.session_id) ?? "" } : r,
        );
      const restarted = (wake.restartNote() ?? []).filter((x) => visible.has(x.projectId));
      if (restarted.length === 0) wake.setRestartNote(null);
      if (shown.length === 0 && restarted.length === 0) return changed(ctx);
      const names = new Map((await listProjects(ctx)).map((p) => [p.id, p.name]));
      const reported = new Set(shown.map((r) => r.session_id));
      const { sessions } = await call<{
        sessions: { id: string; title: string; projectId: string; status: string }[];
      }>(ctx, "lead.status", {});
      const working = sessions
        .filter((s) => !reported.has(s.id) && BUSY.has(s.status))
        .map((s) => ({ ...s, project: names.get(s.projectId) ?? s.projectId }));
      const count = state.count + 1;
      const last = state.pauseAfter > 0 && count >= state.pauseAfter;
      const text = wakeText(
        shown.map((r) => ({ ...r, project: names.get(r.project_id) ?? r.project_id })),
        working,
        last,
        restarted.map((x) => ({ ...x, project: names.get(x.projectId) ?? x.projectId })),
      );
      await call(ctx, "sessions.send", { id: lead.id, text, from: "dev-hub" });
      wake.markTold(shown.map((r) => r.session_id));
      wake.setRestartNote(null);
      wake.setCount(count);
      changed(ctx);
    });

  /** A session's status moved: a report when a lead-started session settles; the lead's own turn ending flushes. */
  const upserted = (event: HubEvent, raw: VerbContext) =>
    serial(async () => {
      const ctx = asUser(raw);
      const s = event.session as Summary | undefined;
      if (!s) return;
      const lead = createLeadStore(ctx.db);
      if (s.id === lead.sessionId()) {
        if (TURN_ENDED.has(s.status)) schedule(ctx);
        return;
      }
      const roomLead = createRoomLeadStore(ctx.db).bySession(s.id);
      if (roomLead) return roomLeadMoved(ctx, roomLead, s.status);
      if (s.parentId || !s.startedBy) return;
      const wake = createWakeStore(ctx.db);
      // Settling emits the same status twice: only a change counts.
      if (wake.lastStatus(s.id) === s.status) return;
      if (!(await inLeadProject(ctx, s.startedBy))) return;
      // The person writes in it now: what it does is theirs (T-112).
      const theirs = wake.driver(s.id) === "user";
      if (!SETTLING.has(s.status) || theirs || !wake.state().on) return wake.record(s);
      wake.record(s, { text: await reportText(ctx, s), at: new Date().toISOString() });
      changed(ctx);
      schedule(ctx);
    });

  /**
   * A room lead's status moved: a report when its turn on the main lead's message
   * ends, or when it fails while the person hasn't taken the room over (T-112);
   * its turns on members' and the person's messages stay in the room, and so do
   * its questions: the room's chat and Needs you carry them.
   */
  async function roomLeadMoved(ctx: VerbContext, lead: RoomLead, status: string) {
    // A closed room's lead is the person's to chat with now: nothing more reaches the main lead.
    if (lead.closed) return;
    const wake = createWakeStore(ctx.db);
    if (wake.lastStatus(lead.sessionId) === status) return;
    const s = { ...asReported(lead, status) };
    const theirs = wake.driver(lead.sessionId) === "user";
    const reports = (status === "error" && !theirs) || (status === "idle" && lead.asked);
    // Any end of the turn on the main lead's message settles it: a later turn isn't its.
    if (status === "idle" || status === "error" || status === "stopped") {
      createRoomLeadStore(ctx.db).setAsked(lead.sessionId, false);
    }
    if (!reports || !wake.state().on) return wake.record(s);
    wake.record(s, { text: await reportText(ctx, s), at: new Date().toISOString() });
    changed(ctx);
    schedule(ctx);
  }

  /**
   * A message in a room with a lead (T-112): the person's takes the room over,
   * so nothing of it reports; the main lead's takes it back, and the room lead's
   * turn on it ending is a report.
   */
  const roomMessage = (event: HubEvent, raw: VerbContext) =>
    serial(async () => {
      const ctx = asUser(raw);
      const m = event.message as
        | { seq?: number; from?: string; recipients?: Record<string, string>; change?: unknown }
        | undefined;
      if (m?.from !== "user" && m?.from !== "main-lead") return;
      // Adding or removing a member is no post: the room stays whose it was.
      if (m.change) return;
      const leads = createRoomLeadStore(ctx.db);
      const lead = leads.byRoom(String(event.roomId)).findLast((l) => !l.closed);
      if (!lead) return;
      const wake = createWakeStore(ctx.db);
      const driver = m.from === "user" ? "user" : "lead";
      if (!wake.setDriver(lead.sessionId, driver, m.seq ?? 0)) return;
      if (driver === "user") {
        leads.setAsked(lead.sessionId, false);
        changed(ctx);
      } else if (m.recipients?.lead === "delivered") {
        leads.setAsked(lead.sessionId, true);
      }
    });

  /**
   * A room moved: one the person started is theirs from the start (T-112), one
   * an agent proposed the lead's; a closed one's lead makes its last report,
   * unless the person took the room over.
   */
  const roomUpserted = (event: HubEvent, raw: VerbContext) =>
    serial(async () => {
      const ctx = asUser(raw);
      const room = event.room as { id?: string; status?: string; proposedBy?: string } | undefined;
      if (!room?.id) return;
      const leads = createRoomLeadStore(ctx.db);
      const wake = createWakeStore(ctx.db);
      const open = leads.byRoom(room.id).filter((l) => !l.closed);
      if (room.status !== "closed") {
        for (const lead of open) {
          if (room.proposedBy === "user" && wake.driver(lead.sessionId) === undefined) {
            wake.setDriver(lead.sessionId, "user");
          }
        }
        return;
      }
      for (const lead of open) {
        leads.setClosed(lead.sessionId);
        if (!wake.state().on || wake.driver(lead.sessionId) === "user") continue;
        wake.record(asReported(lead, "closed"), { text: "", at: new Date().toISOString() });
        changed(ctx);
        schedule(ctx);
      }
    });

  /**
   * lead.report: a trigger's report for the lead's next wake, which batches over the
   * settle window and counts toward the wakes in a row like any other. Not kept with
   * wakes off, nor for a project the lead doesn't see.
   */
  const triggerReport = (
    raw: VerbContext,
    report: { runId: string; projectId: string; title: string; text: string },
  ) =>
    serial(async () => {
      const ctx = asUser(raw);
      const wake = createWakeStore(ctx.db);
      if (!wake.state().on) return { told: false, reason: "the lead's wakes are off" };
      if (!createLeadStore(ctx.db).visible().includes(report.projectId)) {
        return { told: false, reason: "the lead doesn't see that project" };
      }
      wake.addTriggerReport(report, new Date().toISOString());
      changed(ctx);
      schedule(ctx);
      return { told: true, reason: undefined };
    });

  /** A room lead took over a room the main lead was in: told once, in the next wake. */
  const tookOver = (raw: VerbContext, lead: RoomLead) =>
    serial(async () => {
      const ctx = asUser(raw);
      const wake = createWakeStore(ctx.db);
      if (!wake.state().on) return;
      const at = new Date().toISOString();
      // Its own key, so a report of the room lead before the wake doesn't replace it.
      const notice = { ...asReported(lead, "took-over"), id: `${lead.sessionId}#took-over` };
      wake.record(notice, { text: takeOverText(lead), at });
      changed(ctx);
      schedule(ctx);
    });

  /** dev-hub restarted and resumed sessions: the lead hears which, in its next wake. */
  const resumed = (event: HubEvent, raw: VerbContext) =>
    serial(async () => {
      const ctx = asUser(raw);
      const wake = createWakeStore(ctx.db);
      if (!wake.state().on) return;
      const own = createLeadStore(ctx.db).sessionId();
      const rooms = createRoomLeadStore(ctx.db);
      // Its own chat, and room leads: what a room does stays in the room.
      const sessions = ((event.sessions ?? []) as Resumed[]).filter(
        (s) => s.id !== own && !rooms.bySession(s.id),
      );
      if (sessions.length === 0) return;
      // A second restart before the wake adds to the first one's list.
      const before = (wake.restartNote() ?? []).filter((x) => !sessions.some((s) => s.id === x.id));
      wake.setRestartNote([...before, ...sessions]);
      schedule(ctx);
    });

  /**
   * A message in a session. The person's in the lead's chat (a user item without
   * `from`): the loop guard starts over. The person's in a session a lead chat
   * started, or in a room lead's: it is theirs from now on (T-112). A lead chat's
   * (labelled with its title) in a session one started: the lead's again.
   */
  const item = (event: HubEvent, raw: VerbContext) =>
    serial(async () => {
      const it = event.item as { id?: string; kind?: string; from?: string } | undefined;
      // Every item of every session comes by here: the kind first, then the database.
      if (it?.kind !== "user") return;
      const ctx = asUser(raw);
      const id = String(event.sessionId);
      const wake = createWakeStore(ctx.db);
      if (id === createLeadStore(ctx.db).sessionId()) {
        if (it.from || wake.state().count === 0) return;
        wake.setCount(0);
        return changed(ctx);
      }
      const rooms = createRoomLeadStore(ctx.db);
      if (rooms.bySession(id)) {
        if (it.from) return;
        wake.setDriver(id, "user");
        rooms.setAsked(id, false);
        return changed(ctx);
      }
      await driverMoved(ctx, id, it);
    });

  /**
   * Who drives a session a lead chat started, after a message in it. Not its
   * subagents': their prompts are user items too, written by the session itself.
   */
  async function driverMoved(ctx: VerbContext, id: string, it: { id?: string; from?: string }) {
    const projectId = createLeadStore(ctx.db).projectId();
    // A subagent's prompt (mapping.ts): not worth a look at the sessions.
    if (!projectId || it.id?.startsWith("prompt:")) return;
    const { sessions } = await call<{ sessions: Summary[] }>(ctx, "sessions.list", {});
    const byId = new Map(sessions.map((s) => [s.id, s]));
    const root = byId.get(id);
    if (root?.parentId) return;
    const starter = root?.startedBy ? byId.get(root.startedBy) : undefined;
    if (!root || !starter || starter.parentId || starter.projectId !== projectId) return;
    const wake = createWakeStore(ctx.db);
    if (it.from !== undefined) {
      // A lead chat's own send: its tools label it with the chat's title.
      const chats = sessions.filter((s) => s.projectId === projectId && !s.parentId);
      if (!chats.some((c) => c.title.trim() === it.from)) return;
      if (wake.driver(root.id) !== "user") return;
      wake.setDriver(root.id, "lead");
      return changed(ctx);
    }
    if (wake.driver(root.id) === "user") return;
    // The session's start prompt is the lead's (its first message), not the person's.
    if (await isStartPrompt(ctx, id, it.id)) return;
    wake.setDriver(root.id, "user");
    changed(ctx);
  }

  /**
   * A provider's usage moved, or a session moved to another provider
   * (`sessions.account`): while reports wait for a limit's reset, ask again
   * about the lead's own provider, and look again now if it has room instead
   * of sleeping to the old reset.
   */
  const accountChanged = async (_event: HubEvent, ctx: VerbContext) => {
    if (!running || !reset) return;
    const until = await limitResets(asUser(base ?? ctx));
    if (!running || !reset) return;
    // Held still (or by its new provider): wait for that reset.
    if (until) return wakeAt(base ?? ctx, until);
    clearTimeout(reset);
    reset = undefined;
    schedule(ctx);
  };

  return {
    on: {
      "sessions.upserted": upserted,
      "sessions.item": item,
      "sessions.resumed": resumed,
      "sessions.account": accountChanged,
      "rooms.message": roomMessage,
      "rooms.upserted": roomUpserted,
    },
    /** The start hook: reports left from a shutdown reach the lead after the settle window. */
    start(ctx: VerbContext) {
      running = true;
      base = ctx;
      schedule(ctx);
    },
    /**
     * The stop hook: ends both timers and sends nothing more. Statuses heard
     * while dev-hub closes (core keeps a feature hearing until every feature
     * has stopped) are still recorded, and the next start sends them.
     */
    stop() {
      running = false;
      clearTimeout(settle);
      clearTimeout(reset);
      settle = undefined;
      reset = undefined;
    },
    /** Sends what is held now (lead.resumeWakes), without the settle window. */
    flush,
    triggerReport,
    tookOver,
    schedule,
    changed,
  };
}

export type Wake = ReturnType<typeof createWake>;
