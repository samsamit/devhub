// Idle compaction's rule and timers on their own (T-100): which session is
// due, and the compactor's give-up and notices, on fake timers and fake deps.

import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { SessionSummary } from "./chat.ts";
import {
  compactionDue,
  createCompactor,
  type CompactorDeps,
  type IdleCompactionSettings,
} from "./idle-compaction.ts";

const MIN = 60_000;
const SETTINGS: IdleCompactionSettings = { on: true, idleMinutes: 5, minTokens: 100_000 };
const member = {
  id: "s1",
  kind: "session",
  role: "builder",
  status: "idle",
  context: { usedTokens: 150_000, maxTokens: 1_000_000 },
} as SessionSummary;

describe("which session is due", () => {
  it.each([
    ["a room member, idle 5 minutes", {}, 5, true],
    ["a lead (a profile session)", { role: null, hubToolsOnly: true }, 5, true],
    ["just short of the cache's hour", {}, 59, true],
    ["once the cache's hour is up", {}, 60, false],
    ["before its idle time", {}, 4, false],
    ["the person's own chat", { role: null }, 5, false],
    ["a subagent", { kind: "subagent" }, 5, false],
    ["after a failed turn", { status: "error" }, 5, false],
    ["waiting for the person", { status: "waiting" }, 5, false],
    ["archived", { archivedAt: "2026-01-01T00:00:00Z" }, 5, false],
    ["too small", { context: { usedTokens: 90_000, maxTokens: 1_000_000 } }, 5, false],
  ])("%s", (_name, patch, minutes, due) => {
    const session = { ...member, ...patch } as SessionSummary;
    expect(compactionDue(session, 0, SETTINGS, minutes * MIN)).toBe(due);
  });

  it("never with the setting off", () => {
    expect(compactionDue(member, 0, { ...SETTINGS, on: false }, 5 * MIN)).toBe(false);
  });
});

describe("the compactor", () => {
  const owner = {};
  let deps: CompactorDeps & {
    sent: Promise<void>[];
    notes: string[];
    interrupted: number;
    isQuiet: boolean;
  };
  beforeEach(() => {
    vi.useFakeTimers();
    deps = {
      sent: [],
      notes: [],
      interrupted: 0,
      isQuiet: true,
      settings: () => SETTINGS,
      session: () => member,
      quiet: () => deps.isQuiet,
      send: (_id, until) => (deps.sent.push(until), owner),
      interrupt: () => void deps.interrupted++,
      note: (_id, text) => void deps.notes.push(text),
    };
  });
  afterEach(() => vi.useRealTimers());

  const status = (fields: Record<string, unknown>) =>
    ({ type: "system", subtype: "status", ...fields }) as unknown as SDKMessage;

  it("waits while anything else goes on in the session, and looks again", () => {
    const c = createCompactor(deps);
    deps.isQuiet = false;
    c.idle("s1");
    vi.advanceTimersByTime(6 * MIN);
    expect(deps.sent).toHaveLength(0);
    deps.isQuiet = true;
    vi.advanceTimersByTime(MIN);
    expect(deps.sent).toHaveLength(1);
  });

  it("hides only the turn Claude Code says is the compaction, and only its process's", () => {
    const c = createCompactor(deps);
    c.idle("s1");
    vi.advanceTimersByTime(5 * MIN);
    // Sent, but a turn Claude Code started by itself may come first: it is shown.
    expect(c.compacting("s1", owner)).toBe(false);
    c.heard("s1", owner, status({ status: "compacting" }));
    expect(c.compacting("s1", owner)).toBe(true);
    expect(c.compacting("s1", {})).toBe(false);
  });

  it("interrupts a compaction that runs too long, and lets go of one never taken up", async () => {
    const c = createCompactor(deps);
    c.idle("s1");
    vi.advanceTimersByTime(5 * MIN);
    c.heard("s1", owner, status({ status: "compacting" }));
    vi.advanceTimersByTime(10 * MIN);
    expect(deps.interrupted).toBe(1);

    const d = createCompactor(deps);
    d.idle("s2");
    vi.advanceTimersByTime(5 * MIN);
    let released = false;
    void deps.sent[1]!.then(() => (released = true));
    vi.advanceTimersByTime(10 * MIN);
    await Promise.resolve();
    expect(released).toBe(true);
    expect(d.pending("s2")).toBe(false);
    expect(deps.notes).toEqual([]);
    // Once per idle stretch.
    vi.advanceTimersByTime(30 * MIN);
    expect(deps.sent).toHaveLength(2);
  });

  it("says it compacted even when Claude Code gave no counts", () => {
    const c = createCompactor(deps);
    c.idle("s1");
    vi.advanceTimersByTime(5 * MIN);
    c.heard("s1", owner, status({ status: "compacting" }));
    c.ended("s1", owner);
    expect(deps.notes).toEqual([
      "Compacted after 5 minutes idle, before the prompt cache expired.",
    ]);
  });
});
