// Idle compaction (T-100): Claude Code's own `idleCompaction` runs only in its
// terminal, VS Code panel and desktop app, never under the Agent SDK, so
// dev-hub compacts an idle agent session itself while its one-hour prompt
// cache is still warm: the next turn then sends a summary, not the whole
// context again. This file holds the person's settings, their table, the
// rule for which session is due, and the chat's words; the host runs it.

import type { DatabaseSync } from "@dev-hub/core";
import { z } from "zod";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { SessionSummary } from "./chat.ts";
import { formatTokens } from "./usage.ts";

export const IDLE_MINUTES = 50;
export const IDLE_MINUTES_MIN = 5;
/** Leaves the compaction itself time to run inside the cache's hour. */
export const IDLE_MINUTES_MAX = 55;
export const MIN_TOKENS = 120_000;
export const MIN_TOKENS_MIN = 50_000;
export const MIN_TOKENS_MAX = 1_000_000;
/** Claude Code's one-hour prompt cache: idle longer, and a compaction saves nothing. */
const CACHE_MS = 60 * 60_000;

export const IdleCompactionSettings = z.object({
  on: z
    .boolean()
    .describe(
      "Whether dev-hub compacts a dev-hub agent's idle session (a lead's, a room member's) " +
        "before its prompt cache expires.",
    ),
  idleMinutes: z
    .number()
    .int()
    .min(IDLE_MINUTES_MIN)
    .max(IDLE_MINUTES_MAX)
    .describe("How long a session sits idle before it is compacted, in minutes."),
  minTokens: z
    .number()
    .int()
    .min(MIN_TOKENS_MIN)
    .max(MIN_TOKENS_MAX)
    .describe("The smallest context, in tokens after its last turn, that is compacted."),
});
export type IdleCompactionSettings = z.infer<typeof IdleCompactionSettings>;

export type IdleCompactionEvent = {
  type: "sessions.idleCompaction";
  settings: IdleCompactionSettings;
};

export const idleCompactionMigrations = [
  {
    // Idle compaction (T-100): the person's one row of settings, on by default.
    id: "030-idle-compaction",
    sql: `CREATE TABLE sessions_idle_compaction (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      enabled INTEGER NOT NULL DEFAULT 1,
      idle_minutes INTEGER NOT NULL DEFAULT ${IDLE_MINUTES},
      min_tokens INTEGER NOT NULL DEFAULT ${MIN_TOKENS}
    );
    INSERT INTO sessions_idle_compaction (id) VALUES (1);`,
  },
];

export function createIdleCompactionStore(db: DatabaseSync) {
  return {
    get(): IdleCompactionSettings {
      const row = db
        .prepare("SELECT enabled, idle_minutes, min_tokens FROM sessions_idle_compaction")
        .get() as { enabled: number; idle_minutes: number; min_tokens: number } | undefined;
      if (!row) return { on: true, idleMinutes: IDLE_MINUTES, minTokens: MIN_TOKENS };
      return { on: row.enabled === 1, idleMinutes: row.idle_minutes, minTokens: row.min_tokens };
    },
    set(settings: IdleCompactionSettings): void {
      db.prepare(
        "UPDATE sessions_idle_compaction SET enabled = ?, idle_minutes = ?, min_tokens = ? WHERE id = 1",
      ).run(settings.on ? 1 : 0, settings.idleMinutes, settings.minTokens);
    },
  };
}

/**
 * A dev-hub agent's session, never an ordinary one: a session with a profile
 * (a lead, the recruiter) or a role (a room member).
 */
export function compactsWhenIdle(session: SessionSummary): boolean {
  return session.kind === "session" && Boolean(session.hubToolsOnly || session.role);
}

/**
 * Whether an idle session is due for compaction at `nowMs`, idle since
 * `idleSince`: the setting is on, it is an agent's, idle after a turn that
 * worked, big enough, idle long enough, and its cache not yet gone.
 */
export function compactionDue(
  session: SessionSummary,
  idleSince: number,
  settings: IdleCompactionSettings,
  nowMs: number,
  minuteMs = 60_000,
): boolean {
  if (!settings.on || !compactsWhenIdle(session) || session.archivedAt) return false;
  if (session.status !== "idle") return false;
  if ((session.context?.usedTokens ?? 0) < settings.minTokens) return false;
  const idle = nowMs - idleSince;
  return idle >= settings.idleMinutes * minuteMs && idle < (CACHE_MS / 60_000) * minuteMs;
}

/** The chat's notice once it compacted, from Claude Code's counts when it gave them. */
export function compactedText(minutes: number, pre?: number, post?: number): string {
  // Claude Code's post count is the summary alone; the system prompt and tools come on top.
  const counts =
    pre && post ? `: ${formatTokens(pre)} tokens became a ${formatTokens(post)} summary` : "";
  return `Compacted after ${minutes} minutes idle, before the prompt cache expired${counts}.`;
}

export function compactFailedText(error: string | undefined): string {
  const why = error?.trim().replace(/\.+$/, "");
  return `dev-hub couldn't compact this idle session${why ? `: ${why}` : ""}. It goes on with its whole context.`;
}

/** How long a compaction may run before dev-hub interrupts it. */
const GIVE_UP_MS = 10 * 60_000;

type Compaction = {
  /** The process it was sent to: another process's turns are never hidden. */
  owner: object;
  minutes: number;
  release: () => void;
  giveUp: NodeJS.Timeout;
  /** Claude Code said it is compacting: its turn is hidden from here to its end. */
  started: boolean;
  boundary?: { id: string; pre?: number; post?: number };
  error?: string;
};

type Idle = { since: number; timer?: NodeJS.Timeout; done: boolean };

export type CompactorDeps = {
  settings: () => IdleCompactionSettings;
  session: (id: string) => SessionSummary | undefined;
  /** Nothing else goes on in the session's process: no request, queued message or subagent. */
  quiet: (id: string) => boolean;
  /**
   * Sends `/compact` to the session's live query ahead of anything queued, and
   * holds what is sent after it until `until` settles. Answers the process it
   * went to, or null without a live query.
   */
  send: (id: string, until: Promise<void>) => object | null;
  /** Interrupts the process's turn: a compaction that ran too long. */
  interrupt: (owner: object) => void;
  /** Adds dev-hub's notice to the session's chat. */
  note: (id: string, text: string) => void;
  /** A minute's length (tests shorten it). */
  minuteMs?: number;
};

/**
 * The host's idle timers and its compactions in flight. A timer is armed when
 * a session's turn ends and cleared when the next begins or its process ends.
 * A compaction is sent with `/compact` and hidden only from Claude Code's
 * `compacting` status to the end of that turn, so a turn Claude Code starts by
 * itself meanwhile is shown as it is; messages sent meanwhile wait for its end.
 */
export function createCompactor(deps: CompactorDeps) {
  const minuteMs = deps.minuteMs ?? 60_000;
  const idle = new Map<string, Idle>();
  const runs = new Map<string, Compaction>();

  function arm(id: string, delay?: number) {
    const s = idle.get(id);
    if (!s) return;
    clearTimeout(s.timer);
    s.timer = undefined;
    const settings = deps.settings();
    if (s.done || runs.has(id) || !settings.on) return;
    const wait = delay ?? s.since + settings.idleMinutes * minuteMs - Date.now();
    s.timer = setTimeout(() => fire(id), Math.max(0, wait));
    s.timer.unref?.();
  }

  function fire(id: string) {
    const s = idle.get(id);
    const session = deps.session(id);
    if (!s || !session || runs.has(id) || s.done) return;
    s.timer = undefined;
    const settings = deps.settings();
    // A timer may fire a little early by the clock: wait the rest.
    if (Date.now() < s.since + settings.idleMinutes * minuteMs) return arm(id);
    if (!compactionDue(session, s.since, settings, Date.now(), minuteMs)) return;
    // Busy with something that holds no turn (a subagent's end on its way): look again shortly.
    if (!deps.quiet(id)) return arm(id, minuteMs);
    let release!: () => void;
    const until = new Promise<void>((resolve) => (release = resolve));
    const giveUp = setTimeout(() => {
      const run = runs.get(id);
      // Never taken up: held messages go. Under way: its turn is interrupted and ends as usual.
      if (run && !run.started) finish(id, null);
      else if (run) deps.interrupt(run.owner);
    }, GIVE_UP_MS);
    giveUp.unref?.();
    s.done = true;
    const run: Compaction = {
      owner: {},
      minutes: settings.idleMinutes,
      release,
      giveUp,
      started: false,
    };
    runs.set(id, run);
    const owner = deps.send(id, until);
    if (owner) run.owner = owner;
    else finish(id, null);
  }

  /** Ends a compaction: held messages go, and with `tell` the chat hears how it went. */
  function finish(id: string, tell: "result" | "ended" | null) {
    const run = runs.get(id);
    if (!run) return;
    runs.delete(id);
    clearTimeout(run.giveUp);
    run.release();
    if (tell === "ended") deps.note(id, compactFailedText("its process ended"));
    else if (tell === "result" && run.error !== undefined) {
      deps.note(id, compactFailedText(run.error));
    } else if (tell === "result" && !run.boundary) deps.note(id, compactedText(run.minutes));
  }

  const mine = (id: string, owner: object) => {
    const run = runs.get(id);
    return run && run.owner === owner ? run : undefined;
  };

  return {
    /** The session's turn ended and it sits idle: its timer starts. */
    idle(id: string) {
      clearTimeout(idle.get(id)?.timer);
      idle.set(id, { since: Date.now(), done: runs.has(id) });
      arm(id);
    },
    /** A turn began: no timer until it is idle again. A compaction sent stays sent. */
    busy(id: string) {
      clearTimeout(idle.get(id)?.timer);
      idle.delete(id);
    },
    /** A compaction of dev-hub's was sent to the session and hasn't ended. */
    pending(id: string): boolean {
      return runs.has(id);
    },
    /** Whether `owner`'s turn now is dev-hub's compaction, to leave unseen. */
    compacting(id: string, owner: object): boolean {
      return Boolean(mine(id, owner)?.started);
    },
    /** What Claude Code said: that it compacts, its counts, or why it failed. */
    heard(id: string, owner: object, message: SDKMessage) {
      const run = mine(id, owner);
      if (!run || message.type !== "system") return;
      if (
        message.subtype === "status" &&
        (message.status === "compacting" || message.compact_result)
      ) {
        run.started = true;
      }
      if (!run.started) return;
      if (message.subtype === "compact_boundary") {
        const { pre_tokens: pre, post_tokens: post } = message.compact_metadata;
        run.boundary = { id: message.uuid, pre, post };
      } else if (message.subtype === "status" && message.compact_result === "failed") {
        run.error = message.compact_error ?? "";
      }
    },
    /** Claude Code's own notice of the compaction, in dev-hub's words. */
    notice<T extends { id: string; text: string }>(id: string, owner: object, item: T): T {
      const run = mine(id, owner);
      if (!run?.boundary || run.boundary.id !== item.id) return item;
      return { ...item, text: compactedText(run.minutes, run.boundary.pre, run.boundary.post) };
    },
    /** The compaction's turn ended. */
    ended(id: string, owner: object) {
      if (mine(id, owner)?.started) finish(id, "result");
    },
    /** `owner`'s process ended: its compaction with it (said unless it was stopped). */
    processEnded(id: string, owner: object, stopped: boolean) {
      if (mine(id, owner)) finish(id, stopped ? null : "ended");
    },
    /** The person changed the settings: idle sessions' timers follow them. */
    settingsChanged() {
      for (const id of idle.keys()) arm(id);
    },
    /** Shutdown: timers stop; compactions in flight end with their process. */
    stopAll() {
      for (const s of idle.values()) clearTimeout(s.timer);
      idle.clear();
    },
  };
}
export type Compactor = ReturnType<typeof createCompactor>;
