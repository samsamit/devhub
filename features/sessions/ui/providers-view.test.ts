// The providers in the browser as pure pieces: the store's apply, what a row
// says, the form's sharing and folder-change lines, the flags and
// environment as typed, and the picker's choices.

import { emptyState, fromItems } from "@dev-hub/core/client";
import { describe, expect, it } from "vite-plus/test";
import type { ProviderSummary } from "../providers.ts";
import {
  accountText,
  applyProvidersEvent,
  argsText,
  folderChangeText,
  footDetail,
  footLabel,
  footRows,
  unreadProviders,
  footStatus,
  fullestRow,
  parseArgs,
  parseEnv,
  pickerChoices,
  providerLine,
  providerStatusText,
  runningOn,
  sessionProvider,
  sessionsLeftText,
  sharingText,
  signInCommand,
  backTime,
  paceTexts,
  usageAge,
  usageEmpty,
  usageRows,
} from "./providers-view.ts";

const NOW = Date.parse("2026-11-30T10:00:00Z");
const LATER = "2026-11-30T14:00:00Z";
const EARLIER = "2026-11-30T08:00:00Z";

const win = (
  utilization: number | null,
  resetsAt: string | null,
  readAt: string | null = EARLIER,
  status: "allowed" | "allowed_warning" | "rejected" = "allowed",
) => ({ utilization, resetsAt, status, readAt, reset: false });

const p = (patch: Partial<ProviderSummary> = {}): ProviderSummary => ({
  id: "own",
  name: "Claude",
  color: "neutral",
  binary: null,
  directory: null,
  folder: "~/.claude",
  args: {},
  env: {},
  default: true,
  account: {
    email: "dev@example.com",
    organization: "Example Oy",
    subscription: "max",
    apiKeySource: null,
    provider: "firstParty",
  },
  signedIn: true,
  path: "/usr/local/bin/claude",
  version: "2.1.332",
  versionNote: null,
  models: null,
  checkedAt: EARLIER,
  problem: null,
  error: null,
  limits: { fiveHour: win(42, LATER, EARLIER), sevenDay: null, scoped: [] },
  limitsAt: EARLIER,
  sessions: 0,
  createdAt: "2026-11-27T09:00:00Z",
  ...patch,
});
const second = p({ id: "s", name: "Second", default: false });
const work = p({
  id: "w",
  name: "Work",
  default: false,
  directory: "/home/u/.claude-work",
  folder: "~/.claude-work",
});

describe("applyProvidersEvent", () => {
  it("adds, replaces and drops; a new default makes the others not the default", () => {
    let state = applyProvidersEvent(
      emptyState as never,
      {
        type: "sessions.providerUpserted",
        provider: p(),
      } as never,
    );
    state = applyProvidersEvent(state, {
      type: "sessions.providerUpserted",
      provider: { ...second, default: true },
    } as never);
    expect([...state.items.values()].map((x) => [x.id, x.default])).toEqual([
      ["own", false],
      ["s", true],
    ]);
    state = applyProvidersEvent(state, { type: "sessions.providerRemoved", id: "own" } as never);
    expect(state.ids).toEqual(["s"]);
  });

  it("keeps an unchanged row's object", () => {
    const before = fromItems([p(), second], (x) => x.id);
    const after = applyProvidersEvent(before, {
      type: "sessions.providerUpserted",
      provider: { ...second, name: "Two" },
    } as never);
    expect(after.items.get("own")).toBe(before.items.get("own"));
  });
});

describe("the pace in the hover card", () => {
  const HOUR = 3_600_000;
  const iso = (ms: number) => new Date(ms).toISOString();
  /** Two hours into the five-hour window, read now; a reading 45 min earlier too. */
  const paced = (percent: number, earlier = percent * 0.625, nowMs = NOW) => {
    const resetsAt = iso(NOW + 3 * HOUR);
    const points = [
      { at: iso(NOW - 0.75 * HOUR), percent: earlier },
      { at: iso(NOW), percent },
    ];
    return paceTexts(
      p({
        limits: { fiveHour: win(percent, resetsAt, iso(NOW)), sevenDay: null, scoped: [] },
        readings: { five_hour: { resetsAt, points } },
      }),
      "five_hour",
      nowMs,
    );
  };
  const clock = (hours: number) => backTime(iso(NOW + hours * HOUR), NOW);

  it("says where the window lands, and when it runs out if it does", () => {
    expect(paced(20)).toEqual([{ text: "Pace: ~50% at reset", margin: "under" }]);
    expect(paced(38)[0]?.margin).toBe("close");
    expect(paced(80)).toEqual([
      { text: `Pace: ~200% at reset · runs out ~${clock(0.5)}`, margin: "over" },
    ]);
    expect(paced(40.1)[0]?.text).toContain("~101% at reset");
    expect(paced(99, 62, NOW + 0.1 * HOUR)[0]?.text).toContain("runs out about now");
  });

  it("adds the recent pace when it differs, each with its own margin", () => {
    expect(paced(32, 17)).toEqual([
      { text: "Pace: ~80% at reset", margin: "under" },
      { text: "Last 45 min: ~92% at reset", margin: "close" },
    ]);
    expect(paced(32, 2).map((line) => line.margin)).toEqual(["under", "over"]);
    // Under ten points apart, but only one of them runs out.
    expect(paced(39, 23).map((line) => line.margin)).toEqual(["close", "over"]);
  });

  it("says so without enough data, and nothing for a reached window", () => {
    expect(paced(20, 10, NOW + HOUR)).toEqual([
      { text: "Pace: not enough data", margin: "unknown" },
    ]);
    expect(paced(100)).toEqual([]);
  });
});

describe("what a row says", () => {
  it("names the account, or the token source of a wrapper", () => {
    expect(accountText(p())).toBe("dev@example.com · Claude Max · Example Oy");
    const wrapped = p({
      account: { ...p().account!, email: null, tokenSource: "CLAUDE_CODE_OAUTH_TOKEN" },
    });
    expect(accountText(wrapped)).toBe("Signed in with CLAUDE_CODE_OAUTH_TOKEN");
    expect(accountText(p({ account: null, checkedAt: null }))).toBe("Not checked yet");
  });

  it("gives each window a row: its percent and reset time", () => {
    const [row, ...rest] = usageRows(p(), NOW);
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      key: "five_hour",
      label: "5-hour",
      percent: 42,
      state: "ok",
      note: null,
    });
    expect(row).not.toHaveProperty("age");
    expect(row!.reset).toMatch(/^resets in 4h 0m · /);
    // How old the figures are, once for the provider.
    expect(usageAge(p(), NOW)).toBe("as of 2 h ago");
  });

  it("lists the plan windows first, then the scoped ones as reported", () => {
    const limits = {
      fiveHour: win(10, LATER),
      sevenDay: win(81, "2026-12-03T08:00:00Z", "2026-11-30T09:48:00Z"),
      scoped: [
        { ...win(100, LATER, EARLIER, "rejected"), key: "seven_day_opus", label: "Weekly Opus" },
      ],
    };
    const rows = usageRows(p({ limits }), NOW);
    expect(rows.map((r) => [r.label, r.state, r.note])).toEqual([
      ["5-hour", "ok", null],
      ["Weekly", "near", "near limit"],
      ["Weekly Opus", "reached", "limit reached"],
    ]);
    expect(rows[1]!.reset).toMatch(/^resets in 2d 22h · /);
    // The fullest: a reached window before any percent.
    expect(fullestRow(p({ limits }), NOW)?.label).toBe("Weekly Opus");
    expect(fullestRow(p({ limits: { ...limits, scoped: [] } }), NOW)?.label).toBe("Weekly");
  });

  it("dates a provider's figures once, by the oldest reading still shown", () => {
    const limits = {
      fiveHour: win(10, LATER, "2026-11-30T09:48:00Z"),
      sevenDay: win(81, "2026-12-03T08:00:00Z", "2026-11-30T09:30:00Z"),
      scoped: [],
    };
    expect(usageAge(p({ limits }), NOW)).toBe("as of 30 min ago");
    // A window past its reset shows no figure, so its reading dates nothing.
    const past = { ...limits, sevenDay: win(97, EARLIER, EARLIER) };
    expect(usageAge(p({ limits: past }), NOW)).toBe("as of 12 min ago");
    expect(
      usageAge(p({ limits: { fiveHour: past.sevenDay, sevenDay: null, scoped: [] } }), NOW),
    ).toBeNull();
  });

  it("shows a window past its reset as reset, never its old figure", () => {
    const limits = { fiveHour: win(97, EARLIER, EARLIER), sevenDay: null, scoped: [] };
    const [row] = usageRows(p({ limits }), NOW);
    expect(row).toMatchObject({ percent: null, state: "reset", note: "reset", reset: null });
    expect(fullestRow(p({ limits }), NOW)).toBeNull();
  });

  it("says when a provider was never read, or has no plan limits", () => {
    const unread = p({ limits: { fiveHour: null, sevenDay: null, scoped: [] }, limitsAt: null });
    expect(usageRows(unread, NOW)).toEqual([]);
    expect(fullestRow(unread, NOW)).toBeNull();
    expect(usageEmpty(unread)).toBe("Usage not read yet");
    const api = { ...unread, account: { ...unread.account!, apiKeySource: "ANTHROPIC_API_KEY" } };
    expect(usageEmpty(api)).toBe("No plan limits: billed per use");
  });

  it("says what is wrong, most pressing first, and nothing while all is well", () => {
    expect(providerLine(p(), NOW)).toBeNull();
    expect(providerLine(p({ problem: "needsBinary" }), NOW)?.text).toMatch(/^Needs a binary path/);
    expect(providerLine(work, NOW)).toBeNull();
    expect(providerLine({ ...work, signedIn: false }, NOW)).toMatchObject({
      command: "CLAUDE_CONFIG_DIR=/home/u/.claude-work claude auth login",
    });
    const hit = { fiveHour: win(100, LATER, EARLIER, "rejected"), sevenDay: null, scoped: [] };
    expect(providerLine(p({ limits: hit }), NOW)?.text).toMatch(/^Usage limit reached; resets/);
    expect(providerLine(p({ versionNote: "claude 2.1.1 is out of step" }), NOW)?.text).toBe(
      "claude 2.1.1 is out of step",
    );
  });

  it("quotes a folder with spaces in the sign-in command", () => {
    expect(signInCommand(null)).toBe("claude auth login");
    expect(signInCommand("/home/u/My Claude")).toBe(
      'CLAUDE_CONFIG_DIR="/home/u/My Claude" claude auth login',
    );
  });
});

describe("the form's lines", () => {
  it("says which providers share sessions, for an empty folder and an own one", () => {
    const all = [p(), second, work];
    expect(sharingText("", "new", all, "~/.claude")).toBe(
      "Shares sessions with Claude and Second: sessions can switch between them.",
    );
    expect(sharingText("", "own", [p()], "~/.claude")).toBe("Uses Claude's own folder, ~/.claude.");
    expect(sharingText("~/.claude-x/", "new", all, "~/.claude")).toBe(
      "Own folder: sessions started on this provider can switch only to providers on " +
        "~/.claude-x. Leave the config folder empty to share sessions with Claude's own.",
    );
  });

  it("says where a provider's sessions go when its folder changes or it goes", () => {
    const busy = p({ sessions: 1 });
    expect(folderChangeText(busy, "", [busy, second])).toBeNull();
    expect(folderChangeText(busy, "~/.claude-x", [busy, second])).toBe(
      "1 session keeps its history in ~/.claude. It goes on with Second, which uses that folder.",
    );
    expect(sessionsLeftText({ ...work, sessions: 2 }, [p(), work])).toBe(
      "2 sessions keep their history in ~/.claude-work. No other provider uses that folder: " +
        "they can't continue until one does.",
    );
  });

  it("reads flags and environment as typed, and back", () => {
    expect(parseArgs("--debug --setting x -v")).toEqual({ debug: null, setting: "x", v: null });
    expect(argsText({ debug: null, setting: "x" })).toBe("--debug --setting x");
    expect(parseEnv("LANG=fi_FI\n# a note\n\nA=b=c")).toEqual({ env: { LANG: "fi_FI", A: "b=c" } });
    expect(parseEnv("oops").bad).toBe('"oops" isn\'t NAME=value');
  });
});

describe("pickerChoices", () => {
  it("names the session's provider and turns off the ones on another folder", () => {
    const session = {
      claudeSessionId: "c1",
      accountId: "s",
      homeDirectory: null,
      model: "opus",
    };
    const models = [{ value: "sonnet", displayName: "Sonnet", resolvedModel: null }];
    const { current, choices } = pickerChoices(session, [p({ models }), second, work]);
    expect(current?.id).toBe("s");
    expect(choices.map((c) => [c.provider.id, c.refusal !== undefined, c.asksModel])).toEqual([
      ["own", false, true],
      ["s", false, false],
      ["w", true, false],
    ]);
  });
});

describe("footStatus: what the sidebar's foot says about where work runs (T-15)", () => {
  const SOON = "2026-11-30T12:00:00Z";
  const at = (utilization: number, status: "allowed" | "rejected" = "allowed") => ({
    fiveHour: win(utilization, SOON, EARLIER, status),
    sevenDay: win(40, LATER, EARLIER),
    scoped: [],
  });
  const auto = { on: true, threshold: 90, order: ["s"] };
  const off = { on: false, threshold: 90, order: ["s"] };
  const two = (own: number, mine: "allowed" | "rejected", sec: number, its: typeof mine) => [
    p({ limits: at(own, mine) }),
    p({ id: "s", name: "Second", default: false, limits: at(sec, its) }),
  ];

  it("nothing full: the default, quietly", () => {
    expect(footStatus(two(40, "allowed", 10, "allowed"), auto, NOW)).toMatchObject({
      kind: "normal",
      tone: "quiet",
      provider: { id: "own" },
    });
  });

  it("the default full and covered: the provider new sessions go to, calm, with when it's back", () => {
    const status = footStatus(two(100, "rejected", 10, "allowed"), auto, NOW);
    expect(status).toMatchObject({
      kind: "covered",
      tone: "info",
      provider: { id: "s" },
      from: { id: "own" },
      because: { rejected: true, resetsAt: SOON },
      tight: null,
    });
    expect(footDetail(status, NOW)).toMatch(/^auto-switched, Claude back at .+$/);
  });

  it("the fallback past the threshold too: amber, before everything stops", () => {
    const status = footStatus(two(100, "rejected", 93, "allowed"), auto, NOW);
    expect(status).toMatchObject({ kind: "covered", tone: "warning", provider: { id: "s" } });
    expect(status.kind === "covered" && status.tight?.utilization).toBe(93);
  });

  it("every provider at its limit: red", () => {
    expect(footStatus(two(100, "rejected", 100, "rejected"), auto, NOW)).toMatchObject({
      kind: "blocked",
      tone: "danger",
      every: true,
      provider: { id: "own" },
    });
  });

  it("auto-switch off and the default full: red, though another has room", () => {
    expect(footStatus(two(100, "rejected", 10, "allowed"), off, NOW)).toMatchObject({
      kind: "blocked",
      tone: "danger",
      every: false,
    });
  });

  it("the default near its limit: amber without auto-switch, quiet when auto-switch will cover it", () => {
    expect(footStatus(two(85, "allowed", 10, "allowed"), off, NOW)).toMatchObject({
      kind: "normal",
      tone: "warning",
    });
    expect(footStatus(two(85, "allowed", 10, "allowed"), auto, NOW)).toMatchObject({
      kind: "normal",
      tone: "quiet",
    });
  });

  it("the default's week near its limit: quiet, the foot's bar is the 5-hour one (T-104)", () => {
    const limits = { fiveHour: win(3, SOON), sevenDay: win(81, LATER), scoped: [] };
    expect(footStatus([p({ limits }), second], off, NOW)).toMatchObject({
      kind: "normal",
      tone: "quiet",
    });
  });

  it("the default past the threshold with nowhere to go: amber, still running there", () => {
    expect(footStatus(two(92, "allowed", 95, "allowed"), auto, NOW)).toMatchObject({
      kind: "closing",
      tone: "warning",
      provider: { id: "own" },
    });
  });

  it("each provider's status in the card", () => {
    const all = two(100, "rejected", 93, "allowed");
    const status = footStatus(all, auto, NOW);
    expect(all.map((x) => providerStatusText(x, status, auto, NOW))).toEqual([
      "Limit reached",
      "New sessions go here · past 90%",
    ]);
  });
});

describe("runningOn: how many sessions run on each provider now", () => {
  it("counts top-level sessions under way or waiting, each on its own provider", () => {
    const s = (
      id: string,
      status: string,
      accountId: string | null,
      parentId: string | null = null,
    ) => ({ id, status, accountId, parentId, claudeSessionId: "c", homeDirectory: null }) as never;
    const all = [p(), second];
    const counts = runningOn(
      [
        s("a", "running", "own"),
        s("b", "waiting", "s"),
        s("c", "idle", "s"),
        s("d", "running", "s", "a"),
        s("e", "starting", null),
      ],
      all,
    );
    expect(counts).toEqual(
      new Map([
        ["own", 2],
        ["s", 1],
      ]),
    );
  });
});

describe("footDetail and the session's own provider, past the threshold vs at the limit", () => {
  const SOON = "2026-11-30T12:00:00Z";
  const at = (u: number, status: "allowed" | "rejected" = "allowed") => ({
    fiveHour: win(u, SOON, EARLIER, status),
    sevenDay: null,
    scoped: [],
  });
  const auto = { on: true, threshold: 90, order: ["s"] };

  it("says how full the default is, not when it's back, while it still runs turns", () => {
    const all = [
      p({ limits: { ...at(3), sevenDay: win(92, LATER) } }),
      p({ id: "s", name: "Second", default: false, limits: at(10) }),
    ];
    expect(footDetail(footStatus(all, auto, NOW), NOW)).toBe("auto-switched, Claude weekly at 92%");
  });

  it("a session on a full provider: stuck when nothing can take it, else it moves at its next turn", () => {
    const session = {
      id: "x",
      kind: "session",
      parentId: null,
      claudeSessionId: "c1",
      accountId: "own",
      homeDirectory: null,
      model: null,
    } as never;
    const room = [
      p({ limits: at(100, "rejected") }),
      p({ id: "s", name: "Second", default: false, limits: at(10) }),
    ];
    expect(sessionProvider(session, room, auto, NOW)).toMatchObject({ full: true, stuck: false });
    expect(sessionProvider(session, room, { ...auto, on: false }, NOW)).toMatchObject({
      full: true,
      stuck: true,
    });
    expect(sessionProvider(session, [room[0]!], auto, NOW)).toBeNull();
  });
});

describe("footRows: every provider in use, compactly, in the sidebar's foot (T-61)", () => {
  const auto = { on: true, threshold: 90, order: ["s", "w"] };
  const reached = {
    fiveHour: win(100, LATER, EARLIER, "rejected"),
    sevenDay: null,
    scoped: [],
  };
  const unread = { fiveHour: null, sevenDay: null, scoped: [] };
  const rowsOf = (all: ProviderSummary[], running: [string, number][] = []) => {
    const status = footStatus(all, auto, NOW);
    return footRows(all, status, new Map(running), NOW);
  };
  const ids = (rows: ReturnType<typeof footRows>) =>
    rows.map((r) => `${r.provider.id}${r.target ? "*" : ""}`);

  it("default only: one row, the default, where new sessions start", () => {
    const all = [p(), second, work];
    const rows = rowsOf(all, [["own", 2]]);
    expect(ids(rows)).toEqual(["own*"]);
    expect(rows[0]!.row).toMatchObject({ key: "five_hour", percent: 42, state: "ok" });
    expect(rows[0]!.empty).toBeNull();
  });

  it("shows the 5-hour window however full the week is, and says when another one blocks (T-104)", () => {
    const week = (utilization: number, status: "allowed" | "rejected") => ({
      fiveHour: win(3, LATER),
      sevenDay: win(utilization, LATER, EARLIER, status),
      scoped: [],
    });
    const all = [
      p({ limits: week(81, "allowed") }),
      p({ id: "s", name: "Second", default: false, limits: week(100, "rejected") }),
    ];
    const rows = rowsOf(all, [["s", 1]]);
    expect(rows.map((r) => [r.row?.key, r.row?.percent, r.blocked])).toEqual([
      ["five_hour", 3, null],
      ["five_hour", 3, "weekly limit reached"],
    ]);
    expect(footLabel(footStatus(all, auto, NOW), rows, NOW)).toBe(
      "Claude, 5-hour 3% used, new sessions start here; " +
        "Second, 5-hour 3% used, weekly limit reached. Change the default",
    );
  });

  it("without a 5-hour figure says so, never another window's (T-104)", () => {
    const week = win(81, LATER);
    const labelOf = (fiveHour: ReturnType<typeof win> | null, sevenDay = week) => {
      const all = [p(), p({ ...second, limits: { fiveHour, sevenDay, scoped: [] } })];
      return footLabel(footStatus(all, auto, NOW), rowsOf(all, [["s", 1]]), NOW);
    };
    expect(labelOf(win(70, EARLIER))).toContain("; Second, usage no new reading. Change");
    expect(labelOf(null)).toContain("; Second, no 5-hour figure. Change");
    // A reached week still says so once the 5-hour window has reset.
    expect(labelOf(win(70, EARLIER), win(100, LATER, EARLIER, "rejected"))).toContain(
      "; Second, usage no new reading, weekly limit reached. Change",
    );
  });

  it("switched: the default first, then the provider auto-switch sends new sessions to, marked", () => {
    const all = [p({ limits: reached }), second, work];
    const rows = rowsOf(all);
    expect(ids(rows)).toEqual(["own", "s*"]);
    expect(rows[0]!.row).toMatchObject({ percent: 100, state: "reached" });
    expect(rows[1]!.row).toMatchObject({ percent: 42, state: "ok" });
  });

  it("two in use: a provider sessions still run on shows though nothing moved there", () => {
    // `work` made first, so list order isn't the default's: the default still leads.
    const all = [work, p(), second];
    const rows = rowsOf(all, [
      ["s", 1],
      ["w", 0],
    ]);
    expect(ids(rows)).toEqual(["own*", "s"]);
    const label = footLabel(footStatus(all, auto, NOW), rows, NOW);
    expect(label).toBe(
      "Claude, 5-hour 42% used, new sessions start here; Second, 5-hour 42% used. Change the default",
    );
  });

  it("unknown usage: says not read yet, and billed-per-use apart", () => {
    const billed = p({
      id: "w",
      name: "Work",
      default: false,
      limits: unread,
      account: { ...p().account!, apiKeySource: "ANTHROPIC_API_KEY" },
    });
    const all = [p(), p({ id: "s", name: "Second", default: false, limits: unread }), billed];
    const rows = rowsOf(all, [
      ["s", 1],
      ["w", 1],
    ]);
    expect(rows.map((r) => [r.provider.id, r.row?.percent ?? null, r.empty])).toEqual([
      ["own", 42, null],
      ["s", null, "not read yet"],
      ["w", null, "billed per use"],
    ]);
    expect(footLabel(footStatus(all, auto, NOW), rows, NOW)).toMatch(
      /Second, usage not read yet; Work, billed per use\. Change the default$/,
    );
    // Only the one dev-hub could read gets a check: an API key has no plan windows.
    expect(unreadProviders(rows).map((x) => x.id)).toEqual(["s"]);
  });

  it("one that can't be read says why, and gets a check only where one can help", () => {
    const off = (id: string, patch: Partial<ProviderSummary>) =>
      p({ id, name: id, default: false, limits: unread, ...patch });
    const resetOnly = {
      fiveHour: { ...win(70, EARLIER, EARLIER), reset: true },
      sevenDay: null,
      scoped: [],
    };
    const all = [
      p(),
      off("bin", { problem: "needsBinary" }),
      off("out", { signedIn: false }),
      off("err", { error: "spawn failed" }),
      off("old", { limits: resetOnly }),
    ];
    const rows = rowsOf(
      all,
      all.map((x) => [x.id, 1]),
    );
    expect(rows.map((r) => [r.provider.id, r.empty])).toEqual([
      ["own", null],
      ["bin", "needs a binary"],
      ["out", "not signed in"],
      ["err", "can't read it"],
      ["old", "no new reading"],
    ]);
    expect(unreadProviders(rows).map((x) => x.id)).toEqual(["out", "err", "old"]);
    expect(footLabel(footStatus(all, auto, NOW), rows, NOW)).toMatch(
      /; bin, needs a binary; out, not signed in; err, can't read it; old, usage no new reading\./,
    );
  });

  it("a check under way, then one that found nothing", () => {
    const all = [p(), p({ id: "s", name: "Second", default: false, limits: unread })];
    const status = footStatus(all, auto, NOW);
    const running = new Map([["s", 1]]);
    const checking = footRows(all, status, running, NOW, new Map([["s", "checking"]]));
    expect(checking[1]!.empty).toBe("checking…");
    expect(unreadProviders(checking)).toEqual([]);
    const checked = footRows(all, status, running, NOW, new Map([["s", "checked"]]));
    expect(checked[1]!.empty).toBe("none reported");
    expect(unreadProviders(checked).map((x) => x.id)).toEqual(["s"]);
  });

  it("with no provider marked default, the first leads", () => {
    const all = [p({ default: false }), second];
    const rows = rowsOf(all, [["s", 1]]);
    expect(ids(rows)).toEqual(["own*", "s"]);
  });

  it("the label after a switch leads with where new sessions go and why", () => {
    const all = [p({ limits: reached }), second];
    const status = footStatus(all, auto, NOW);
    expect(footLabel(status, footRows(all, status, new Map(), NOW), NOW)).toMatch(
      /^Claude, 5-hour 100% used, limit reached; Second, 5-hour 42% used, new sessions start here\. Auto-switched, Claude back at .+\. Change the default$/,
    );
  });

  it("one row: the default and its window, or why it has none", () => {
    const labelOf = (own: ProviderSummary) => {
      const all = [own, second];
      return footLabel(footStatus(all, auto, NOW), rowsOf(all), NOW);
    };
    expect(labelOf(p())).toBe("Default provider: Claude, 5-hour 42% used. Change it");
    expect(labelOf(p({ limits: unread }))).toBe(
      "Default provider: Claude, usage not read yet. Change it",
    );
  });
});
