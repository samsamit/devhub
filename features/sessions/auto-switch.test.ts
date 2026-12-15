// The auto-switch rule as table tests (docs/specs/auto-switch.md, section 3):
// which windows count, when a provider is closing, which candidate wins and
// why the others don't, the model's family equivalent, and the words.

import { describe, expect, it } from "vite-plus/test";
import {
  closingWindow,
  noTargetId,
  familyOf,
  folderGroupsText,
  modelOn,
  newSessionsText,
  noTargetText,
  pickProvider,
  switchedText,
  type AutoSwitchSettings,
  type Candidate,
} from "./auto-switch.ts";
import type { ModelChoice } from "./providers.ts";
import type { LimitWindow, ScopedWindow, UsageLimits } from "./usage.ts";

const NOW = Date.parse("2026-12-01T12:00:00Z");
const RESET = "2026-12-01T14:10:00Z";
const time = (iso: string) => iso.slice(11, 16);

const w = (utilization: number | null, status: LimitWindow["status"] = "allowed"): LimitWindow => ({
  utilization,
  resetsAt: RESET,
  status,
  readAt: "2026-12-01T11:59:00Z",
  reset: false,
});
const scoped = (key: string, label: string, utilization: number): ScopedWindow => ({
  ...w(utilization),
  key,
  label,
});
const limits = (patch: Partial<UsageLimits> = {}): UsageLimits => ({
  fiveHour: null,
  sevenDay: null,
  scoped: [],
  ...patch,
});
const SONNET: ModelChoice = {
  value: "sonnet",
  displayName: "Sonnet",
  resolvedModel: "claude-sonnet-5-5",
};
const OPUS: ModelChoice = {
  value: "opus",
  displayName: "Opus 4.6",
  resolvedModel: "claude-opus-4-6",
};
const OPUS_PINNED: ModelChoice = {
  value: "claude-opus-4-6",
  displayName: "Opus 4.6 (pinned)",
  resolvedModel: "claude-opus-4-6",
};
const DEFAULT_OPUS: ModelChoice = {
  value: "default",
  displayName: "Default (recommended)",
  resolvedModel: "claude-opus-4-7",
};

const provider = (id: string, patch: Partial<Candidate> = {}): Candidate => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  directory: null,
  folder: "~/.claude",
  default: false,
  problem: null,
  signedIn: true,
  models: null,
  limits: limits(),
  ...patch,
});
const claude = (patch: Partial<Candidate> = {}) => provider("claude", { default: true, ...patch });
const on = (order: string[], threshold = 90): AutoSwitchSettings => ({
  on: true,
  threshold,
  order,
});
const started = { claudeSessionId: "c1", accountId: "claude", homeDirectory: null, model: null };
const full = limits({ fiveHour: w(92) });

describe("which windows count, and closing", () => {
  it("the plan's two windows always; at the threshold or over, or reached", () => {
    const p = (l: UsageLimits) => closingWindow({ name: "Claude", limits: l }, null, 90, NOW);
    expect(p(limits({ fiveHour: w(89.9) }))).toBeNull();
    expect(p(limits({ fiveHour: w(90) }))).toMatchObject({ key: "five_hour", label: "5-hour" });
    expect(p(limits({ sevenDay: w(95) }))).toMatchObject({ key: "seven_day", label: "weekly" });
    expect(p(limits({ fiveHour: w(10, "rejected") }))).toMatchObject({ rejected: true });
    // No reading is room.
    expect(p(limits({ fiveHour: w(null) }))).toBeNull();
    expect(p(limits())).toBeNull();
  });

  it("a reached window first, then the fullest", () => {
    const l = limits({ fiveHour: w(93), sevenDay: w(97), scoped: [] });
    expect(closingWindow({ name: "C", limits: l }, null, 90, NOW)).toMatchObject({
      key: "seven_day",
      utilization: 97,
    });
    const r = limits({ fiveHour: w(99), sevenDay: w(50, "rejected") });
    expect(closingWindow({ name: "C", limits: r }, null, 90, NOW)).toMatchObject({
      key: "seven_day",
      rejected: true,
    });
  });

  it("a window past its reset doesn't count", () => {
    const l = limits({ fiveHour: { ...w(99, "rejected"), resetsAt: "2026-12-01T11:00:00Z" } });
    expect(closingWindow({ name: "C", limits: l }, null, 90, NOW)).toBeNull();
  });

  it("a family's weekly window and a model bucket count for that family only", () => {
    const l = limits({
      scoped: [
        scoped("seven_day_opus", "Weekly Opus", 95),
        scoped("model:Sonnet 5", "Sonnet 5", 96),
        scoped("model:Fable", "Fable", 99),
        scoped("seven_day_oauth_apps", "Weekly OAuth apps", 99),
      ],
    });
    const c = (model: string | null) => closingWindow({ name: "C", limits: l }, model, 90, NOW);
    expect(c("opus")).toMatchObject({ key: "seven_day_opus", label: "weekly Opus" });
    expect(c("claude-sonnet-5-5")).toMatchObject({ key: "model:Sonnet 5", label: "Sonnet 5" });
    expect(c("haiku")).toBeNull();
    // No known model: no family window counts.
    expect(c(null)).toBeNull();
  });

  it("reads the family from an id, an alias or a name", () => {
    expect([familyOf("opus"), familyOf("claude-opus-4-6"), familyOf("Sonnet 5")]).toEqual([
      "opus",
      "opus",
      "sonnet",
    ]);
    expect(familyOf("default")).toBeNull();
  });
});

describe("pickProvider", () => {
  it("stays when off, with an empty order, or when the provider has room", () => {
    const all = [claude({ limits: full }), provider("token")];
    expect(pickProvider(started, all, { ...on(["token"]), on: false }, NOW)).toEqual({
      stay: true,
    });
    expect(pickProvider(started, all, on([]), NOW)).toEqual({ stay: true });
    const roomy = [claude({ limits: limits({ fiveHour: w(80) }) }), provider("token")];
    expect(pickProvider(started, roomy, on(["token"]), NOW)).toEqual({ stay: true });
  });

  it("moves a closing session to the first provider in the order with room", () => {
    const all = [
      claude({ limits: full }),
      provider("a", { limits: limits({ fiveHour: w(95) }) }),
      provider("b"),
      provider("c"),
    ];
    const picked = pickProvider(started, all, on(["a", "b", "c"]), NOW);
    expect(picked).toMatchObject({
      from: { id: "claude" },
      to: { id: "b" },
      model: null,
      choice: null,
      because: { provider: "Claude", key: "five_hour", utilization: 92, resetsAt: RESET },
    });
  });

  it("tries the default first, even unranked, for a session on another provider", () => {
    const all = [claude(), provider("token", { limits: full }), provider("b")];
    const session = { ...started, accountId: "token" };
    expect(pickProvider(session, all, on(["token", "b"]), NOW)).toMatchObject({
      to: { id: "claude" },
    });
  });

  it("never uses a provider left out of the order", () => {
    const all = [claude({ limits: full }), provider("token")];
    expect(pickProvider(started, all, on(["nobody"]), NOW)).toMatchObject({
      stay: true,
      skipped: [],
    });
  });

  it("keeps a started session to its folder; one not started takes any", () => {
    const all = [
      claude({ limits: full }),
      provider("work", { directory: "/u/.claude-work", folder: "~/.claude-work" }),
    ];
    expect(pickProvider(started, all, on(["work"]), NOW)).toEqual({
      stay: true,
      closing: expect.objectContaining({ key: "five_hour" }),
      skipped: ["Work keeps its history in ~/.claude-work"],
    });
    const fresh = { claudeSessionId: null, accountId: null, model: null };
    expect(pickProvider(fresh, all, on(["work"]), NOW)).toMatchObject({ to: { id: "work" } });
  });

  it("skips a provider that can't run, and one closing too, saying why", () => {
    const all = [
      claude({ limits: full }),
      provider("a", { problem: "needsBinary" }),
      provider("b", { signedIn: false }),
      provider("c", { limits: limits({ sevenDay: w(91) }) }),
      provider("d", { limits: limits({ fiveHour: w(3, "rejected") }) }),
    ];
    expect(pickProvider(started, all, on(["a", "b", "c", "d"]), NOW)).toMatchObject({
      stay: true,
      skipped: [
        "A needs a binary",
        "B isn't signed in",
        "C is at 91%",
        "D's 5-hour limit is reached",
      ],
    });
  });

  it("off a reached limit, takes a fallback past the threshold but under its limit, marked tight", () => {
    // Work goes on there until it too is reached; a reached one is never a target.
    const all = [
      claude({ limits: limits({ fiveHour: w(100, "rejected") }) }),
      provider("d", { limits: limits({ fiveHour: w(100, "rejected") }) }),
      provider("c", { limits: limits({ sevenDay: w(93) }) }),
    ];
    expect(pickProvider(started, all, on(["d", "c"]), NOW)).toMatchObject({
      to: { id: "c" },
      because: { rejected: true },
      tight: { provider: "C", label: "weekly", utilization: 93 },
    });
    // With room somewhere it isn't tight.
    expect(pickProvider(started, [...all, provider("e")], on(["d", "c", "e"]), NOW)).toMatchObject({
      to: { id: "e" },
      tight: null,
    });
    // Off a provider only past the threshold, a tight one isn't worth the move.
    const closing = [
      claude({ limits: full }),
      provider("c", { limits: limits({ sevenDay: w(93) }) }),
    ];
    expect(pickProvider(started, closing, on(["c"]), NOW)).toMatchObject({ stay: true });
  });

  it("uses the session's threshold-free rule: a session at 85% stays at 90, moves at 80", () => {
    const all = [claude({ limits: limits({ fiveHour: w(85) }) }), provider("token")];
    expect(pickProvider(started, all, on(["token"], 90), NOW)).toEqual({ stay: true });
    expect(pickProvider(started, all, on(["token"], 80), NOW)).toMatchObject({
      to: { id: "token" },
    });
  });

  it("stays while a hand switch is kept, and moves once that time is past", () => {
    const all = [claude({ limits: full }), provider("token")];
    const pinned = { ...started, autoPinnedUntil: RESET };
    expect(pickProvider(pinned, all, on(["token"]), NOW)).toEqual({ stay: true });
    const later = { ...started, autoPinnedUntil: "2026-12-01T11:00:00Z" };
    expect(pickProvider(later, all, on(["token"]), NOW)).toMatchObject({ to: { id: "token" } });
  });

  it("reads the family window for a session without a model on its provider's default", () => {
    const opusFull = limits({ scoped: [scoped("seven_day_opus", "Weekly Opus", 95)] });
    const all = [claude({ limits: opusFull, models: [DEFAULT_OPUS] }), provider("token")];
    expect(pickProvider(started, all, on(["token"]), NOW)).toMatchObject({ to: { id: "token" } });
  });
});

describe("the model on the target", () => {
  it("keeps the model when offered, unknown, or the session has none", () => {
    expect(modelOn({ name: "T", models: [SONNET] }, "sonnet")).toEqual({
      model: "sonnet",
      choice: null,
    });
    expect(modelOn({ name: "T", models: [SONNET] }, "claude-sonnet-5-5")).toMatchObject({
      choice: null,
    });
    expect(modelOn({ name: "T", models: null }, "opus-x")).toEqual({
      model: "opus-x",
      choice: null,
    });
    expect(modelOn({ name: "T", models: [SONNET] }, null)).toEqual({ model: null, choice: null });
  });

  it("takes the same family's alias first, else its pinned id; never another family", () => {
    expect(modelOn({ name: "T", models: [OPUS_PINNED, OPUS] }, "claude-opus-4-7")).toEqual({
      model: "opus",
      choice: OPUS,
    });
    expect(modelOn({ name: "T", models: [OPUS_PINNED] }, "claude-opus-4-7")).toEqual({
      model: "claude-opus-4-6",
      choice: OPUS_PINNED,
    });
    expect(modelOn({ name: "Work", models: [SONNET] }, "claude-opus-4-7")).toEqual({
      refused: "Work doesn't offer an Opus model",
    });
    expect(modelOn({ name: "Work", models: [SONNET] }, "mystery")).toEqual({
      refused: "Work doesn't offer mystery",
    });
  });

  it("a target with no model of the family is skipped; one with its equivalent is taken", () => {
    const session = { ...started, model: "claude-opus-4-7" };
    const all = [
      claude({ limits: full }),
      provider("a", { models: [SONNET] }),
      provider("b", { models: [SONNET, OPUS] }),
    ];
    expect(pickProvider(session, all, on(["a", "b"]), NOW)).toMatchObject({
      to: { id: "b" },
      model: "opus",
      choice: OPUS,
    });
  });
});

describe("the words", () => {
  const because = {
    provider: "Claude",
    key: "five_hour",
    label: "5-hour",
    utilization: 92.4,
    resetsAt: RESET,
    rejected: false,
  };

  it("the switch line, with the model when it changed", () => {
    expect(switchedText({ to: { name: "Work" }, because, choice: null }, null, time)).toBe(
      "Switched to Work: Claude's 5-hour window is at 92% (resets 14:10). This turn reads the " +
        "context again without the prompt cache. Commands left running in the background end " +
        "with the old process.",
    );
    expect(
      switchedText({ to: { name: "Work" }, because, choice: OPUS }, "claude-opus-4-7", time),
    ).toMatch(/cache\. It runs Opus 4\.6 there in place of claude-opus-4-7\. Commands left/);
    expect(
      switchedText(
        { to: { name: "W" }, because: { ...because, rejected: true }, choice: null },
        null,
        time,
      ),
    ).toMatch(/^Switched to W: Claude's 5-hour limit is reached \(resets 14:10\)\./);
  });

  it("the no-target line names each provider's reason", () => {
    expect(
      noTargetText(
        because,
        ["Work keeps its history in ~/.claude-work", "Token B is at 95%"],
        time,
      ),
    ).toBe(
      "Claude's 5-hour window is at 92% (resets 14:10). No other provider can take this " +
        "session (Work keeps its history in ~/.claude-work; Token B is at 95%), so it stays " +
        "on Claude.",
    );
  });

  it("one no-target line per window and reset, whichever source dated it", () => {
    const at = (resetsAt: string | null) => noTargetId({ ...because, resetsAt }, NOW);
    expect(at("2026-12-01T14:10:00Z")).toBe(at("2026-12-01T14:10:40Z"));
    expect(at("2026-12-01T14:10:00Z")).not.toBe(at("2026-12-01T19:10:00Z"));
    // No reset time: one per day.
    expect(at(null)).toBe(noTargetId({ ...because, resetsAt: null }, NOW + 3600_000));
    expect(at(null)).not.toBe(noTargetId({ ...because, resetsAt: null }, NOW + 86_400_000));
  });

  it("the foot line for new sessions", () => {
    expect(newSessionsText({ to: { name: "Work" }, because })).toBe(
      "New sessions start on Work while Claude is at 92%.",
    );
  });

  it("one line per config folder: who moves between whom, and who is alone", () => {
    expect(
      folderGroupsText([
        { name: "Claude", directory: null, folder: "~/.claude" },
        { name: "Token B", directory: null, folder: "~/.claude" },
        { name: "Work", directory: "/u/.claude-work", folder: "~/.claude-work" },
      ]),
    ).toEqual([
      "Sessions on Claude's own folder can move between Claude and Token B.",
      "Work is alone on ~/.claude-work: its sessions stay on it, and only new sessions go there.",
    ]);
    expect(folderGroupsText([{ name: "Claude", directory: null, folder: "~/.claude" }])).toEqual(
      [],
    );
  });
});
