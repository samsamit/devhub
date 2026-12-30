// The Claude providers in the browser, as pure pieces (docs/specs/providers.md,
// section 7): the store's one `apply`, and what the Providers page, the
// composer's picker and the sidebar's foot say about a provider. No React
// here: the test seam.

import { remove, upsert, type ItemState } from "@dev-hub/core/client";
import {
  closingText,
  closingWindow,
  defaultModelOf,
  pickProvider,
  type AutoSwitchSettings,
  type ClosingWindow,
} from "../auto-switch.ts";
import type { SessionSummary } from "../chat.ts";
import { paceOf, type Projection } from "../pace.ts";
import {
  currentLimits,
  offers,
  providerOf,
  switchRefusal,
  type ProviderColor,
  type ProviderSummary,
} from "../providers.ts";
import {
  accountLabel,
  planName,
  USAGE_WARN_PERCENT,
  windowOf,
  type LimitWindow,
  type UsageLimits,
} from "../usage.ts";

export type ProvidersEvent =
  | { type: "sessions.providerUpserted"; provider: ProviderSummary }
  | { type: "sessions.providerRemoved"; id: string };

/**
 * The providers store's one change: an upserted provider replaces its row,
 * and a default one makes every other row not the default (the host sends
 * both, but the list never shows two meanwhile).
 */
export function applyProvidersEvent(
  state: ItemState<ProviderSummary>,
  event: { type: string },
): ItemState<ProviderSummary> {
  const e = event as ProvidersEvent;
  if (e.type === "sessions.providerRemoved") return remove(state, e.id);
  if (e.type !== "sessions.providerUpserted") return state;
  let next = upsert(state, e.provider.id, e.provider);
  if (e.provider.default) {
    for (const other of next.items.values()) {
      if (other.id !== e.provider.id && other.default) {
        next = upsert(next, other.id, { ...other, default: false });
      }
    }
  }
  return next;
}

/** A provider's colour as a dot's class: the status tones, so light and dark hold (D14). */
export const COLOR_DOT: Record<ProviderColor, string> = {
  neutral: "bg-status-neutral",
  info: "bg-status-info",
  success: "bg-status-success",
  waiting: "bg-status-waiting",
  warning: "bg-status-warning",
};

export const COLOR_NAME: Record<ProviderColor, string> = {
  neutral: "Grey",
  info: "Blue",
  success: "Green",
  waiting: "Purple",
  warning: "Amber",
};

export const shortTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });

/** Who `claude` there is signed in as, in one line. */
export function accountText(p: ProviderSummary): string {
  const who = p.account;
  if (who?.email) {
    return [
      who.email,
      who.subscription ? planName(who.subscription) : null,
      who.organization ?? null,
    ]
      .filter(Boolean)
      .join(" · ");
  }
  if (who?.tokenSource) return `Signed in with ${who.tokenSource}`;
  if (who) return accountLabel(who);
  return p.checkedAt ? "Not signed in" : "Not checked yet";
}

/** "2 minutes ago", for when a provider was checked. */
export function agoText(iso: string, nowMs: number): string {
  const minutes = Math.round((nowMs - Date.parse(iso)) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  return shortTime(iso);
}

/** One usage window as the bars show it. */
export type UsageRow = {
  /** The SDK's name: five_hour, seven_day, seven_day_opus, model:<name>… */
  key: string;
  label: string;
  /** Percent used, rounded; null when not known or reset since it was read. */
  percent: number | null;
  /** ok; near: from USAGE_WARN_PERCENT; reached: the limit is hit; reset since read. */
  state: "ok" | "near" | "reached" | "reset";
  /** The state in words, for all but ok: colour is never the only signal. */
  note: string | null;
  /** "resets in 2h 14m · Thu 9:00", in the local time zone; null when not known. */
  reset: string | null;
};

const NOTES = { ok: null, near: "near limit", reached: "limit reached", reset: "reset" } as const;

/** "resets in 2h 14m · Thu 9:00" for a reset time ahead of `nowMs`. */
export function resetText(iso: string, nowMs: number): string {
  const minutes = Math.floor((Date.parse(iso) - nowMs) / 60_000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const left =
    minutes < 1
      ? "under a minute"
      : days > 0
        ? `${days}d ${hours}h`
        : hours > 0
          ? `${hours}h ${minutes % 60}m`
          : `${minutes}m`;
  return `resets in ${left} · ${shortTime(iso)}`;
}

/** "as of 12 min ago": how old a reading is. */
export function ageText(iso: string, nowMs: number): string {
  const minutes = Math.round((nowMs - Date.parse(iso)) / 60_000);
  if (minutes < 1) return "as of just now";
  if (minutes < 60) return `as of ${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `as of ${hours} h ago`;
  return `as of ${shortTime(iso)}`;
}

function usageRow(key: string, label: string, w: LimitWindow, nowMs: number): UsageRow {
  const percent = w.utilization === null ? null : Math.round(w.utilization);
  const state = w.reset
    ? "reset"
    : w.status === "rejected"
      ? "reached"
      : percent !== null && percent >= USAGE_WARN_PERCENT
        ? "near"
        : "ok";
  return {
    key,
    label,
    percent: state === "reset" ? null : percent,
    state,
    note: NOTES[state],
    reset: w.resetsAt && state !== "reset" ? resetText(w.resetsAt, nowMs) : null,
  };
}

/** Every usage window of a provider as of `nowMs`: the plan's two first, then the scoped ones. */
export function usageRows(p: ProviderSummary, nowMs: number): UsageRow[] {
  const limits = currentLimits(p.limits, nowMs);
  return [
    limits.fiveHour && usageRow("five_hour", "5-hour", limits.fiveHour, nowMs),
    limits.sevenDay && usageRow("seven_day", "Weekly", limits.sevenDay, nowMs),
    ...limits.scoped.map((w) => usageRow(w.key, w.label, w, nowMs)),
  ].filter((r): r is UsageRow => r !== null);
}

/** Where a window lands at its reset at one pace (the foot's hover card only). */
export type PaceText = {
  /** "Pace: ~170% at reset · runs out ~14:00", or that there isn't enough to say. */
  text: string;
  /** over: it runs out before the reset; close: within ten points of that. */
  margin: "under" | "close" | "over" | "unknown";
};

/** Paces at least this many points apart are worth telling apart; so near 100% is close. */
const PACE_POINTS = 10;

function projectionText(label: string, p: Projection, nowMs: number): PaceText {
  if (p.runsOutAt === null) {
    const margin = p.percent >= 100 - PACE_POINTS ? "close" : "under";
    return { text: `${label}: ~${Math.round(p.percent)}% at reset`, margin };
  }
  const when =
    p.runsOutAt <= nowMs ? "about now" : `~${backTime(new Date(p.runsOutAt).toISOString(), nowMs)}`;
  // Rounded up, so one that runs out never reads as 100%.
  return {
    text: `${label}: ~${Math.ceil(p.percent)}% at reset · runs out ${when}`,
    margin: "over",
  };
}

/**
 * A window's pace in words: since it started, then over the last hour's
 * readings where that differs (by ten points, or in running out); none where a pace says nothing (no figure,
 * reset, or reached).
 */
export function paceTexts(p: ProviderSummary, key: string, nowMs: number): PaceText[] {
  const w = windowOf(currentLimits(p.limits, nowMs), key);
  if (!w || w.utilization === null || w.utilization >= 100 || w.status === "rejected") return [];
  const pace = paceOf(key, w, p.readings?.[key], nowMs);
  if (!pace) return [{ text: "Pace: not enough data", margin: "unknown" }];
  const { overall, recent } = pace;
  const lines = [projectionText("Pace", overall, nowMs)];
  const differs =
    recent &&
    (Math.abs(recent.percent - overall.percent) >= PACE_POINTS ||
      (recent.runsOutAt === null) !== (overall.runsOutAt === null));
  if (differs) {
    lines.push(projectionText(`Last ${recent.minutes} min`, recent, nowMs));
  }
  return lines;
}

/**
 * How old a provider's figures are, once beside its name: "as of 12 min ago"
 * from the oldest reading still shown (a window past its reset shows none);
 * null when no figure is shown or none says when it was read.
 */
export function usageAge(p: ProviderSummary, nowMs: number): string | null {
  const limits = currentLimits(p.limits, nowMs);
  const read = [limits.fiveHour, limits.sevenDay, ...limits.scoped]
    .filter((w): w is LimitWindow => w !== null && !w.reset && w.readAt !== null)
    .map((w) => w.readAt!)
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  return read[0] ? ageText(read[0], nowMs) : null;
}

/**
 * The five-hour window now, for the sidebar's foot: always that one, however
 * full the others are (T-104); null when it has no figure.
 */
export function fiveHourRow(p: ProviderSummary, nowMs: number): UsageRow | null {
  const row = usageRows(p, nowMs).find((r) => r.key === "five_hour");
  return row && (row.percent !== null || row.state === "reached") ? row : null;
}

/**
 * The fullest window now, where one labelled bar helps choose a provider (the
 * foot's menu, the composer's picker): a reached one first, then the highest
 * percent; null when none has a figure.
 */
export function fullestRow(p: ProviderSummary, nowMs: number): UsageRow | null {
  const rank = (r: UsageRow) => (r.state === "reached" ? 1000 : (r.percent ?? -1));
  const best = usageRows(p, nowMs).reduce<UsageRow | null>(
    (top, r) => (top === null || rank(r) > rank(top) ? r : top),
    null,
  );
  return best && rank(best) >= 0 ? best : null;
}

/** What shows in place of the bars when a provider has none. */
export function usageEmpty(p: ProviderSummary): string {
  const who = p.account;
  if (who?.apiKeySource || (who?.provider && who.provider !== "firstParty")) {
    return "No plan limits: billed per use";
  }
  return "Usage not read yet";
}

/** The window that stops turns now, if any. */
export function hitWindow(limits: UsageLimits, nowMs: number): LimitWindow | undefined {
  const now = currentLimits(limits, nowMs);
  return [now.fiveHour, now.sevenDay].find((w) => w?.status === "rejected") ?? undefined;
}

/** The terminal command that signs `claude` in on a config folder (dev-hub never runs it). */
export function signInCommand(directory: string | null): string {
  if (!directory) return "claude auth login";
  const folder = /^[\w@%+=:,./~-]+$/.test(directory)
    ? directory
    : `"${directory.replace(/(["\\`])/g, "\\$1")}"`;
  return `CLAUDE_CONFIG_DIR=${folder} claude auth login`;
}

export type ProviderLine = {
  tone: "warning" | "danger";
  /** A usage limit is reached: the bars say so too, where they show. */
  limit?: true;
  text: string;
  /** A terminal command the person runs to fix it. */
  command?: string;
};

/** What is wrong with a provider, as one line; null while all is well. */
export function providerLine(p: ProviderSummary, nowMs: number): ProviderLine | null {
  if (p.problem === "needsBinary") {
    return {
      tone: "danger",
      text:
        "Needs a binary path: it was a token account, and dev-hub no longer keeps tokens. " +
        'Point it at a wrapper script that exports the token and ends with `exec claude "$@"`.',
    };
  }
  if (p.error) return { tone: "warning", text: `Couldn't read it: ${p.error}` };
  if (p.problem === "notSignedIn" || p.signedIn === false) {
    return {
      tone: "warning",
      text: "Not signed in. Run this in a terminal, then check again:",
      command: signInCommand(p.directory),
    };
  }
  const hit = hitWindow(p.limits, nowMs);
  if (hit) {
    return {
      tone: "danger",
      limit: true,
      text: `Usage limit reached${hit.resetsAt ? `; resets ${shortTime(hit.resetsAt)}` : ""}.`,
    };
  }
  if (p.account?.apiKeySource) {
    return { tone: "warning", text: "Using an API key: usage is billed to the API, not the plan." };
  }
  if (p.versionNote) return { tone: "warning", text: p.versionNote };
  return null;
}

/** Text in a list: "A", "A and B", "A, B and C". */
const names = (list: readonly string[]) =>
  list.length <= 1 ? (list[0] ?? "") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;

/**
 * Which providers a provider shares sessions with, for its form, as the
 * config folder is typed: `folder` is the typed text (empty: Claude's own).
 */
export function sharingText(
  folder: string,
  self: string | undefined,
  providers: readonly ProviderSummary[],
  ownFolder: string,
): string {
  const typed = folder.trim().replace(/\/+$/, "");
  const others = providers.filter((p) => p.id !== self);
  if (!typed) {
    const sharing = others.filter((p) => p.directory === null).map((p) => p.name);
    return sharing.length > 0
      ? `Shares sessions with ${names(sharing)}: sessions can switch between them.`
      : `Uses Claude's own folder, ${ownFolder}.`;
  }
  const same = others.filter(
    (p) => p.directory !== null && (p.folder === typed || p.directory === typed),
  );
  const tail = same.length > 0 ? ` Shares sessions with ${names(same.map((p) => p.name))}.` : "";
  return (
    `Own folder: sessions started on this provider can switch only to providers on ${typed}.` +
    `${tail} Leave the config folder empty to share sessions with Claude's own.`
  );
}

/** The refusal shown before Save when the typed folder spells out Claude's own. */
export function ownFolderRefusal(folder: string, ownFolder: string): string | null {
  const typed = folder.trim().replace(/\/+$/, "");
  if (!typed || typed !== ownFolder) return null;
  return (
    `${ownFolder} is Claude's own folder: leave the config folder empty to use it. Set ` +
    "explicitly, `claude` reports not signed in there."
  );
}

/** What changing a provider's folder means for its sessions, or null when nothing changes. */
export function folderChangeText(
  before: ProviderSummary,
  folder: string,
  providers: readonly ProviderSummary[],
): string | null {
  const now = folder.trim().replace(/\/+$/, "") || null;
  if (now === before.directory || now === before.folder) return null;
  return sessionsLeftText(before, providers);
}

/** Where a provider's sessions go on once it leaves their folder (removed, or moved). */
export function sessionsLeftText(
  before: ProviderSummary,
  providers: readonly ProviderSummary[],
): string | null {
  if (before.sessions === 0) return null;
  const n = before.sessions;
  const left = `${n} session${n === 1 ? " keeps its" : "s keep their"} history in ${before.folder}.`;
  const there = providers.filter((p) => p.id !== before.id && p.directory === before.directory);
  const heir = there.find((p) => p.default) ?? there[0];
  return heir
    ? `${left} ${n === 1 ? "It goes" : "They go"} on with ${heir.name}, which uses that folder.`
    : `${left} No other provider uses that folder: ${n === 1 ? "it" : "they"} can't continue until one does.`;
}

/** Launch flags as typed ("--debug --setting x") and back. */
export function parseArgs(text: string): Record<string, string | null> {
  const args: Record<string, string | null> = {};
  const words = text.trim().split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const flag = words[i]!.replace(/^--?/, "");
    const next = words[i + 1];
    if (next !== undefined && !next.startsWith("-")) {
      args[flag] = next;
      i++;
    } else args[flag] = null;
  }
  return args;
}

export const argsText = (args: Record<string, string | null>) =>
  Object.entries(args)
    .map(([flag, value]) => (value === null ? `--${flag}` : `--${flag} ${value}`))
    .join(" ");

/** `NAME=value` lines and back; a line without `=` is an error for the form to show. */
export function parseEnv(text: string): { env: Record<string, string>; bad?: string } {
  const env: Record<string, string> = {};
  for (const line of text.split("\n").map((l) => l.trim())) {
    if (!line || line.startsWith("#")) continue;
    const at = line.indexOf("=");
    if (at <= 0) return { env, bad: `"${line}" isn't NAME=value` };
    env[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return { env };
}

export const envText = (env: Record<string, string>) =>
  Object.entries(env)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");

export type PickerChoice = {
  provider: ProviderSummary;
  /** Why it can't be chosen, if it can't. */
  refusal?: string;
  /** It doesn't offer the session's model: picking it asks which model. */
  asksModel: boolean;
};

/** The composer's picker: the session's provider now, and each provider as a choice. */
export function pickerChoices(
  session: Pick<SessionSummary, "claudeSessionId" | "accountId" | "homeDirectory" | "model">,
  providers: readonly ProviderSummary[],
): { current: ProviderSummary | undefined; reason?: string; choices: PickerChoice[] } {
  const found = providerOf(session, providers);
  return {
    current: found.provider,
    reason: found.reason,
    choices: providers.map((provider) => ({
      provider,
      refusal: switchRefusal(session, provider, providers),
      asksModel: !offers(provider.models, session.model),
    })),
  };
}

// --- Where work runs (T-15) ---------------------------------------------------

/**
 * What the sidebar's foot says about where work runs now, worked out from the
 * providers and the auto-switch settings as the host's rule reads them:
 * - `normal`: the default takes new sessions. Quiet, or amber when it is near
 *   its limit and auto-switch won't cover it.
 * - `covered`: the default is closing and auto-switch sends new sessions to
 *   `provider`. Calm (info), or amber when that one is past the threshold too.
 * - `closing`: the default is past the threshold and nothing can take over;
 *   work still runs there. Amber.
 * - `blocked`: the default's limit is reached and nothing can take over, so
 *   new turns wait. Red: the one case that needs the person.
 */
export type FootStatus =
  | { kind: "normal"; tone: "quiet" | "warning"; provider: ProviderSummary }
  | {
      kind: "covered";
      tone: "info" | "warning";
      provider: ProviderSummary;
      from: ProviderSummary;
      because: ClosingWindow;
      tight: ClosingWindow | null;
    }
  | { kind: "closing"; tone: "warning"; provider: ProviderSummary; closing: ClosingWindow }
  | {
      kind: "blocked";
      tone: "danger";
      provider: ProviderSummary;
      hit: ClosingWindow;
      /** Every provider's limit is reached, not only the default's. */
      every: boolean;
      /** The first reset ahead among the reached providers, if known. */
      back: string | null;
    };

/**
 * One provider in the sidebar foot's compact list (T-61): its 5-hour window,
 * or in a few words why there is none; `target` marks where new sessions
 * start now.
 */
export type FootRow = {
  provider: ProviderSummary;
  target: boolean;
  row: UsageRow | null;
  /** Why `row` is null, in a few words (`FootEmpty`); null with a row. */
  empty: FootEmpty | null;
  /** "weekly limit reached": a window other than the bar's that stops new sessions there. */
  blocked: string | null;
};

/** Why a provider in the foot shows no bar. */
export type FootEmpty =
  | "not read yet"
  | "no new reading"
  | "checking…"
  | "none reported"
  | "no 5-hour figure"
  | "billed per use"
  | "needs a binary"
  | "not signed in"
  | "can't read it";

/** What a person should notice (amber); the others are quiet. */
export const FOOT_TROUBLE: ReadonlySet<FootEmpty> = new Set([
  "needs a binary",
  "not signed in",
  "can't read it",
]);

/** A check of a provider's usage the person asked for from the foot's menu. */
export type UsageCheck = "checking" | "checked";

/** What a start-up check can change: not a binary to set up, nor billing per use. */
const CHECKABLE: ReadonlySet<FootEmpty> = new Set([
  "not read yet",
  "no new reading",
  "none reported",
  "no 5-hour figure",
  "not signed in",
  "can't read it",
]);

/** Why a provider has no bar, in the order its row on the Providers page says it (`providerLine`). */
function footEmpty(p: ProviderSummary, nowMs: number, check: UsageCheck | undefined): FootEmpty {
  if (p.problem === "needsBinary") return "needs a binary";
  if (check === "checking") return "checking…";
  if (p.error) return "can't read it";
  if (p.problem === "notSignedIn" || p.signedIn === false) return "not signed in";
  if (usageEmpty(p) !== "Usage not read yet") return "billed per use";
  const rows = usageRows(p, nowMs);
  if (rows.some((r) => r.state === "reset")) return "no new reading";
  if (rows.length > 0) return "no 5-hour figure";
  return check === "checked" ? "none reported" : "not read yet";
}

const footRow = (
  p: ProviderSummary,
  target: boolean,
  nowMs: number,
  check: UsageCheck | undefined,
): FootRow => {
  const row = fiveHourRow(p, nowMs);
  const empty = row ? null : footEmpty(p, nowMs, check);
  return { provider: p, target, row, empty, blocked: blockedText(p, row, nowMs) };
};

/** The reached window that stops new sessions on a provider, unless the bar itself says it. */
function blockedText(p: ProviderSummary, row: UsageRow | null, nowMs: number): string | null {
  if (row?.state === "reached") return null;
  const hit = closingFor(p, Infinity, nowMs);
  return hit ? `${hit.label} limit reached` : null;
}

/**
 * The providers the foot lists: the default first, always; then, in the
 * list's order, each other one sessions run on now (`running`, from
 * `runningOn`) or new sessions go to (after an auto-switch). Only the
 * default while nothing else is in use.
 */
export function footRows(
  all: readonly ProviderSummary[],
  status: FootStatus,
  running: ReadonlyMap<string, number>,
  nowMs: number,
  checks: ReadonlyMap<string, UsageCheck> = new Map(),
): FootRow[] {
  const chosen = all.find((x) => x.default) ?? all[0];
  if (!chosen) return [];
  const target = status.provider.id;
  const others = all.filter(
    (x) => x.id !== chosen.id && (x.id === target || (running.get(x.id) ?? 0) > 0),
  );
  return [chosen, ...others].map((x) => footRow(x, x.id === target, nowMs, checks.get(x.id)));
}

/** The rows whose usage dev-hub hasn't read yet and could, with a start-up check. */
export const unreadProviders = (rows: readonly FootRow[]): ProviderSummary[] =>
  rows.filter((r) => r.empty !== null && CHECKABLE.has(r.empty)).map((r) => r.provider);

/** The window's state in words, for screen readers and labels: "83% used, near limit". */
export function meterText(row: UsageRow): string {
  const parts = [
    row.state === "reset"
      ? null
      : row.percent === null
        ? "used share not reported"
        : `${row.percent}% used`,
    row.note,
  ];
  return parts.filter(Boolean).join(", ");
}

/** A compact row in words: "Claude, 5-hour 83% used, near limit". */
function footRowText(r: FootRow): string {
  const blocked = r.blocked ? `, ${r.blocked}` : "";
  if (!r.row) {
    const usage =
      /^(billed|no 5-hour)/.test(r.empty!) || FOOT_TROUBLE.has(r.empty!) ? "" : "usage ";
    return `${r.provider.name}, ${usage}${r.empty}${blocked}`;
  }
  return `${r.provider.name}, ${r.row.label} ${meterText(r.row)}${blocked}`;
}

/**
 * The foot button's accessible name. One row: its window, then why (which
 * says a reached limit, so the window doesn't too). Several: the rows in the
 * order they show, the one new sessions start on said so, then why (after an
 * auto-switch) and what the button does.
 */
export function footLabel(status: FootStatus, rows: readonly FootRow[], nowMs: number): string {
  const detail = footDetail(status, nowMs);
  const [only] = rows;
  if (only && rows.length === 1) {
    if (!detail) return `Default provider: ${footRowText(only)}. Change it`;
    const bare = { ...only, row: only.row && { ...only.row, note: null }, blocked: null };
    return `New sessions: ${footRowText(bare)}, ${detail}. Change the default`;
  }
  const list = rows
    .map((r) => (r.target ? `${footRowText(r)}, new sessions start here` : footRowText(r)))
    .join("; ");
  const why = detail ? ` ${detail[0]!.toUpperCase()}${detail.slice(1)}.` : "";
  return `${list}.${why} Change the default`;
}

/** A provider's closing window for a new session on its default model. */
const closingFor = (p: ProviderSummary, threshold: number, nowMs: number) =>
  closingWindow(p, defaultModelOf(p.models), threshold, nowMs);

export function footStatus(
  all: readonly ProviderSummary[],
  settings: AutoSwitchSettings,
  nowMs: number,
): FootStatus {
  const chosen = all.find((x) => x.default) ?? all[0]!;
  const picked = pickProvider(
    { claudeSessionId: null, accountId: null, model: null },
    all,
    settings,
    nowMs,
  );
  if (picked.to) {
    return {
      kind: "covered",
      tone: picked.tight ? "warning" : "info",
      provider: picked.to,
      from: picked.from,
      because: picked.because,
      tight: picked.tight,
    };
  }
  const hit = closingFor(chosen, settings.threshold, nowMs);
  if (hit?.rejected) {
    const reached = all.map((x) => closingFor(x, settings.threshold, nowMs));
    const every = reached.every((w) => w?.rejected === true);
    const resets = (every ? reached : [hit])
      .map((w) => w?.resetsAt ?? null)
      .filter((x): x is string => x !== null && Date.parse(x) > nowMs)
      .toSorted((a, b) => Date.parse(a) - Date.parse(b));
    return {
      kind: "blocked",
      tone: "danger",
      provider: chosen,
      hit,
      every,
      back: resets[0] ?? null,
    };
  }
  const covers = settings.on && settings.order.length > 0;
  if (hit && covers) return { kind: "closing", tone: "warning", provider: chosen, closing: hit };
  const near = fiveHourRow(chosen, nowMs)?.state === "near";
  return { kind: "normal", tone: near && !covers ? "warning" : "quiet", provider: chosen };
}

/** "14:00" today, "Thu 9:00" on another day: when a provider is back. */
export function backTime(iso: string, nowMs: number): string {
  const at = new Date(iso);
  const today = at.toDateString() === new Date(nowMs).toDateString();
  return at.toLocaleString(undefined, {
    ...(today ? {} : { weekday: "short" }),
    hour: "numeric",
    minute: "2-digit",
  });
}

const pctOf = (w: ClosingWindow) => `${Math.round(w.utilization ?? 100)}%`;

/** The foot's words after the provider's name; null when the meter says it all. */
export function footDetail(status: FootStatus, nowMs: number): string | null {
  switch (status.kind) {
    case "normal":
      return null;
    case "covered": {
      // "back at" only when it is out: past the threshold it still runs turns. The
      // window by name: the bar beside it is the 5-hour one, whichever this is.
      const back = !status.because.rejected
        ? `${status.from.name} ${status.because.label} at ${pctOf(status.because)}`
        : status.because.resetsAt
          ? `${status.from.name} back at ${backTime(status.because.resetsAt, nowMs)}`
          : `from ${status.from.name}`;
      return status.tight
        ? `auto-switched, ${status.tight.label} at ${pctOf(status.tight)}, ${back}`
        : `auto-switched, ${back}`;
    }
    case "closing":
      return `${status.closing.label} at ${pctOf(status.closing)}, nowhere to switch`;
    case "blocked": {
      const back = status.back ? `, back at ${backTime(status.back, nowMs)}` : "";
      return status.every
        ? `every provider at its limit${back}`
        : `${status.hit.label} limit reached${back}`;
    }
  }
}

/** The card's opening sentence: where new sessions go, and why. */
export function footSummary(
  status: FootStatus,
  settings: AutoSwitchSettings,
  nowMs: number,
): string {
  const name = status.provider.name;
  switch (status.kind) {
    case "normal":
      return `New sessions start on ${name}.`;
    case "covered":
      return (
        `Auto-switch sends new sessions to ${name}: ${closingText(status.because, (iso) => backTime(iso, nowMs))}.` +
        (status.tight
          ? ` ${name}'s ${status.tight.label} limit is at ${pctOf(status.tight)} too; once it's full, work waits.`
          : "")
      );
    case "closing":
      return `${name}'s ${status.closing.label} limit is at ${pctOf(status.closing)} and no other provider has room, so new sessions still start there.`;
    case "blocked": {
      const when = status.back ? backTime(status.back, nowMs) : null;
      const back = when ? ` ${status.every ? "The first" : name} is back at ${when}.` : "";
      if (status.every) return `Every provider is at its usage limit: new turns wait.${back}`;
      return settings.on && settings.order.length > 0
        ? `${name}'s limit is reached and no other provider can take over: new turns wait.${back}`
        : `${name}'s limit is reached and auto-switch is off: new turns wait.${back}`;
    }
  }
}

/** One provider's status in the card: reached, past the threshold, where new sessions go. */
export function providerStatusText(
  p: ProviderSummary,
  status: FootStatus,
  settings: AutoSwitchSettings,
  nowMs: number,
): string {
  const w = closingFor(p, settings.threshold, nowMs);
  if (w?.rejected) return "Limit reached";
  const parts: string[] = [];
  if (status.provider.id === p.id) parts.push("New sessions go here");
  if (w) parts.push(`past ${settings.threshold}%`);
  return parts.join(" · ");
}

const RUNNING = new Set(["starting", "running", "waiting"]);

/** How many top-level sessions are under way or waiting on each provider, by its id. */
export function runningOn(
  sessions: Iterable<SessionSummary>,
  providers: readonly ProviderSummary[],
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const s of sessions) {
    if (s.parentId !== null || !RUNNING.has(s.status)) continue;
    const id = providerOf(s, providers).provider?.id;
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

/**
 * A session's own provider as its row and header show it: `full` when a
 * window that counts for its model is reached there, and `stuck` when
 * auto-switch can't move it on its next turn either.
 */
export function sessionProvider(
  session: SessionSummary,
  providers: readonly ProviderSummary[],
  settings: AutoSwitchSettings,
  nowMs: number,
): { provider: ProviderSummary; full: boolean; stuck: boolean } | null {
  if (providers.length < 2) return null;
  // A subagent inside its parent's process runs on its parent's provider: the parent shows it.
  if (session.kind !== "session" && session.claudeSessionId === null) return null;
  const { provider } = providerOf(session, providers);
  if (!provider) return null;
  const model = session.model ?? defaultModelOf(provider.models);
  const full = closingWindow(provider, model, settings.threshold, nowMs)?.rejected === true;
  const stuck = full && !pickProvider(session, providers, settings, nowMs).to;
  return { provider, full, stuck };
}
