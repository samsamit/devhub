// Visibility (board v0): who `claude` is signed in as, how full a session's
// context window is, and the plan's usage limits. Pure: the host feeds it the
// Agent SDK's answers, and the UI reads the same shapes.

import type { AccountInfo, SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { Account, type SessionSummary } from "./chat.ts";

export const LimitWindow = z.object({
  utilization: z.number().nullable().describe("Percent of the window used, 0-100, when known."),
  resetsAt: z.string().nullable().describe("ISO timestamp when the window resets, when known."),
  status: z
    .enum(["allowed", "allowed_warning", "rejected"])
    .describe("rejected: the limit is hit and Claude can't answer until it resets."),
  readAt: z
    .string()
    .nullable()
    .default(null)
    .describe("ISO time this window was last reported; null when not known."),
  reset: z
    .boolean()
    .default(false)
    .describe(
      "True when the window has passed its reset time since it was read: the old figure is " +
        "dropped (utilization null) until the next report.",
    ),
});
export type LimitWindow = z.infer<typeof LimitWindow>;

/** A window that counts only part of the use: one model family, or OAuth apps. */
export const ScopedWindow = LimitWindow.extend({
  key: z
    .string()
    .describe(
      "The SDK's name for it: seven_day_opus, seven_day_sonnet, seven_day_oauth_apps, or " +
        "model:<name> for a model bucket the server names.",
    ),
  label: z.string().describe("Its name as shown, e.g. Weekly Opus."),
});
export type ScopedWindow = z.infer<typeof ScopedWindow>;

export const UsageLimits = z.object({
  fiveHour: LimitWindow.nullable().describe("The plan's five-hour window, once reported."),
  sevenDay: LimitWindow.nullable().describe("The plan's seven-day window, once reported."),
  scoped: z
    .array(ScopedWindow)
    .default([])
    .describe(
      "Windows that count only part of the use (weekly Opus, weekly Sonnet, a model bucket, " +
        "OAuth apps), as reported. Shown with the others; only the two plan windows hold waits.",
    ),
});
export type UsageLimits = z.infer<typeof UsageLimits>;

export const AccountState = z.object({
  account: Account.nullable().describe("The account, or null when not signed in or not read yet."),
  signedIn: z
    .boolean()
    .nullable()
    .describe(
      "False when `claude` isn't signed in (run `claude auth login` in a terminal); null when it couldn't be read.",
    ),
  error: z.string().nullable().describe("Why the account couldn't be read, if it couldn't."),
  limits: UsageLimits.describe(
    "Latest plan usage reported by live sessions (subscriptions only); null windows until then.",
  ),
});
export type AccountState = z.infer<typeof AccountState>;

/** Emitted whenever the account or its usage limits change. */
export type AccountEvent = { type: "sessions.account"; state: AccountState };

export const emptyLimits: UsageLimits = { fiveHour: null, sevenDay: null, scoped: [] };

const present = (value: string | undefined) => (value && value !== "none" ? value : null);

/** The SDK's account info as dev-hub shows it. */
export function accountFrom(info: AccountInfo): Account {
  return {
    email: present(info.email),
    organization: present(info.organization),
    subscription: present(info.subscriptionType),
    apiKeySource: present(info.apiKeySource),
    provider: present(info.apiProvider),
    tokenSource: present(info.tokenSource),
  };
}

/**
 * Whether `claude` has any way to authenticate: a login, a token (a token
 * account reports no email, only where its token came from), an API key or a
 * cloud provider.
 */
export function isSignedIn(account: Account): boolean {
  return (
    account.email !== null ||
    (account.tokenSource ?? null) !== null ||
    account.apiKeySource !== null ||
    (account.provider !== null && account.provider !== "firstParty")
  );
}

/** Scoped windows by the SDK's name, with how dev-hub shows them. */
const SCOPED_LABELS: Record<string, string> = {
  seven_day_opus: "Weekly Opus",
  seven_day_sonnet: "Weekly Sonnet",
  seven_day_oauth_apps: "Weekly OAuth apps",
};

/** Where a window of this SDK name lives: a plan window's field, or a scoped label. */
function slotOf(key: string): { field: "fiveHour" | "sevenDay" } | { label: string } | null {
  if (key === "five_hour") return { field: "fiveHour" };
  if (key === "seven_day") return { field: "sevenDay" };
  const label = SCOPED_LABELS[key] ?? (key.startsWith("model:") ? key.slice(6) : undefined);
  return label ? { label } : null;
}

/**
 * A repeat of the same figures moves a window's time at most this often: the
 * ages show in minutes, and each change is a write and an event that the
 * waits (rooms, the lead, schedules) look at.
 */
const REDATE_MS = 5 * 60_000;

/** Whether `b` tells nothing new over `a`: the same figures, dated (nearly) the same. */
function sameReading(a: LimitWindow | null | undefined, b: LimitWindow): boolean {
  if (a == null) return false;
  if (a.utilization !== b.utilization || a.resetsAt !== b.resetsAt || a.status !== b.status) {
    return false;
  }
  if (a.readAt === b.readAt || a.readAt === null || b.readAt === null) return a.readAt === b.readAt;
  return Date.parse(b.readAt) - Date.parse(a.readAt) < REDATE_MS;
}

/** The window of this SDK name, if one was reported. */
export function windowOf(limits: UsageLimits, key: string): LimitWindow | null {
  const slot = slotOf(key);
  if (!slot) return null;
  if ("field" in slot) return limits[slot.field];
  return limits.scoped.find((w) => w.key === key) ?? null;
}

/** Whether `a` was read before `b`; false when either has no time. */
const readBefore = (a: LimitWindow, b: LimitWindow | null) =>
  a.readAt !== null && b?.readAt != null && Date.parse(a.readAt) < Date.parse(b.readAt);

/**
 * `limits` with the window of this SDK name set, unless the known reading is
 * newer; the same object when nothing changed.
 */
function withWindow(limits: UsageLimits, key: string, window: LimitWindow): UsageLimits {
  const slot = slotOf(key);
  const old = windowOf(limits, key);
  if (!slot || sameReading(old, window) || readBefore(window, old)) return limits;
  if ("field" in slot) return { ...limits, [slot.field]: window };
  const next: ScopedWindow = { ...window, key, label: slot.label };
  const at = limits.scoped.findIndex((w) => w.key === key);
  const scoped = at < 0 ? [...limits.scoped, next] : limits.scoped.with(at, next);
  return { ...limits, scoped };
}

/** One window as an event carries it: a 0-1 fraction, a reset time in Unix seconds. */
const EventWindow = z.object({
  utilization: z.number().optional(),
  resetsAt: z.number().optional(),
  status: LimitWindow.shape.status.optional().catch(undefined),
});
type EventWindow = z.infer<typeof EventWindow>;

/**
 * Every window an event carries, by SDK name. The top-level fields are about
 * one window (`rateLimitType`); `unifiedWindows`, which the SDK's types leave
 * out, has the figures of the plan's windows on any subscription login. Where
 * both name a window, its figures are the latter's and its status the top
 * level's.
 * `usageScopes` (a model's own limit) is left: it names the limit by an
 * opaque id only.
 */
function eventWindows(info: SDKRateLimitInfo): Map<string, EventWindow> {
  const windows = new Map<string, EventWindow>();
  const { unifiedWindows } = info as { unifiedWindows?: unknown };
  for (const [key, value] of Object.entries(unifiedWindows ?? {})) {
    const read = EventWindow.safeParse(value);
    if (read.success) windows.set(key, read.data);
  }
  if (info.rateLimitType) {
    const same = windows.get(info.rateLimitType);
    windows.set(info.rateLimitType, {
      utilization: same?.utilization ?? info.utilization,
      resetsAt: same?.resetsAt ?? info.resetsAt,
      status: info.status,
    });
  }
  return windows;
}

/**
 * Folds a rate_limit_event, read at `at`, into the latest limits: every
 * window it carries (overage is none). Only the event's own status says
 * whether requests are refused: a window over its cap while they go through,
 * by this event or an earlier reading, holds nothing and reads as a warning.
 * Unchanged limits keep their identity.
 */
export function applyRateLimit(
  limits: UsageLimits,
  info: SDKRateLimitInfo,
  at: string | null = null,
): UsageLimits {
  let next = limits;
  for (const [key, read] of eventWindows(info)) {
    const old = windowOf(limits, key);
    // An event without a reset time is about the window already known.
    const resetsAt = read.resetsAt
      ? new Date(read.resetsAt * 1000).toISOString()
      : (old?.resetsAt ?? null);
    // An event without a figure keeps the same window's, and that figure keeps its own time.
    const same = old !== null && sameWindow(old.resetsAt, resetsAt);
    const kept = read.utilization === undefined && same;
    const status = read.status ?? (same ? old.status : "allowed");
    next = withWindow(next, key, {
      // To a tenth, as percent: 0.07 * 100 isn't 7, which the usage request says.
      utilization:
        read.utilization !== undefined
          ? Math.round(read.utilization * 1000) / 10
          : kept
            ? old.utilization
            : null,
      resetsAt,
      status: status === "rejected" && info.status !== "rejected" ? "allowed_warning" : status,
      readAt: kept && old.utilization !== null ? old.readAt : (at ?? old?.readAt ?? null),
      reset: false,
    });
  }
  return next;
}

/** One window of the SDK's usage request (`rate_limits.five_hour` and the like). */
export type UsageWindow = { utilization: number | null; resets_at: string | null } | null;

/** The windows the SDK's usage request reports (`rate_limits`); null where plan limits don't apply. */
export type UsageReport = {
  five_hour?: UsageWindow;
  seven_day?: UsageWindow;
  model_scoped?: { display_name: string; utilization: number | null; resets_at: string | null }[];
  [other: string]: unknown;
} | null;

/** Two readings of one window: their reset times, as the two sources give them, within a minute. */
export const sameWindow = (a: string | null, b: string | null) =>
  a === b || (a !== null && b !== null && Math.abs(Date.parse(a) - Date.parse(b)) < 60_000);

/** The report's windows by SDK name: the named ones, then each model bucket as `model:<name>`. */
function reportWindows(report: NonNullable<UsageReport>): [string, UsageWindow][] {
  const named = Object.entries(report)
    .filter(([key]) => key === "five_hour" || key in SCOPED_LABELS || key === "seven_day")
    .map(([key, w]) => [key, w as UsageWindow] as [string, UsageWindow]);
  const buckets = Array.isArray(report.model_scoped) ? report.model_scoped : [];
  return [
    ...named,
    ...buckets
      .filter((b) => typeof b?.display_name === "string" && b.display_name.trim())
      .map((b) => [`model:${b.display_name.trim()}`, b] as [string, UsageWindow]),
  ];
}

/**
 * Folds the SDK's usage request (percentages, every window), read at `at`,
 * into the latest limits; a window read later than that stays. Null (a login
 * without profile scope, such as a setup-token) changes nothing: the events
 * are its readings. Claude Code's rate-limit events say whether a limit is
 * hit; this request doesn't, so a window keeps the status an event gave it
 * while it is the same window, and a new one reads as reached only once it is
 * used up. Unchanged limits keep their identity.
 */
export function applyUsage(
  limits: UsageLimits,
  report: UsageReport,
  at: string | null = null,
): UsageLimits {
  if (!report) return limits;
  let next = limits;
  // A list of model buckets is the whole list: a bucket it no longer names is gone.
  if (Array.isArray(report.model_scoped)) {
    const named = new Set(reportWindows(report).map(([key]) => key));
    const scoped = limits.scoped.filter((w) => !w.key.startsWith("model:") || named.has(w.key));
    if (scoped.length !== limits.scoped.length) next = { ...next, scoped };
  }
  for (const [key, read] of reportWindows(report)) {
    if (!read || (read.utilization === null && read.resets_at === null)) continue;
    const parsed = read.resets_at === null ? NaN : Date.parse(read.resets_at);
    const resetsAt = Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
    const old = windowOf(limits, key);
    const same = old !== null && sameWindow(old.resetsAt, resetsAt);
    const kept = read.utilization === null && same;
    next = withWindow(next, key, {
      utilization: read.utilization ?? (same ? old.utilization : null),
      // An event's reset time is kept: the waits compare it with the time now.
      resetsAt: same ? old.resetsAt : resetsAt,
      status: same ? old.status : (read.utilization ?? 0) >= 100 ? "rejected" : "allowed",
      // A figure carried over keeps its own time.
      readAt: kept ? old.readAt : (at ?? old?.readAt ?? null),
      reset: false,
    });
  }
  return next;
}

/**
 * The notice a session shows when a usage limit is hit; null otherwise. With
 * `account` (there is more than one), it names the account whose limit it is.
 */
export function limitNotice(
  info: SDKRateLimitInfo,
  formatTime: (iso: string) => string,
  account?: string,
) {
  if (info.status !== "rejected") return null;
  const which =
    info.rateLimitType === "five_hour"
      ? "five-hour "
      : info.rateLimitType?.startsWith("seven_day")
        ? "weekly "
        : "";
  const reset = info.resetsAt
    ? ` It resets ${formatTime(new Date(info.resetsAt * 1000).toISOString())}.`
    : "";
  const whose = account ? ` on ${account}` : "";
  return `Usage limit reached${whose}: your plan's ${which}limit is used up.${reset}`;
}

// --- For the UI --------------------------------------------------------------

export type Context = NonNullable<SessionSummary["context"]>;

/** From this share of the window on, the meter warns. */
export const CONTEXT_WARN_PERCENT = 80;

/** From this share of a usage window on, its bar warns (as the context meter does). */
export const USAGE_WARN_PERCENT = CONTEXT_WARN_PERCENT;

export function contextPercent(context: Context): number {
  if (context.maxTokens <= 0) return 0;
  return Math.round((context.usedTokens / context.maxTokens) * 100);
}

/** 1234 → "1.2k", 200000 → "200k", 1000000 → "1M". */
export function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${trim(tokens / 1_000_000)}M`;
  if (tokens >= 1000) return `${trim(tokens / 1000)}k`;
  return String(tokens);
}

const trim = (n: number) => (n >= 100 ? String(Math.round(n)) : String(Math.round(n * 10) / 10));

/** The account in one line: the email, or what signs the user in otherwise. */
export function accountLabel(account: Account): string {
  if (account.email) return account.email;
  if (account.apiKeySource) return `API key (${account.apiKeySource})`;
  if (account.provider) return providerName(account.provider);
  return "Signed in";
}

const providers: Record<string, string> = {
  firstParty: "Anthropic",
  bedrock: "Amazon Bedrock",
  vertex: "Google Vertex AI",
  foundry: "Microsoft Foundry",
  anthropicAws: "Anthropic on AWS",
  anthropicGoogleCloud: "Anthropic on Google Cloud",
  gateway: "Enterprise gateway",
};

export const providerName = (provider: string) => providers[provider] ?? provider;

/** "max" → "Claude Max"; already-full names stay. */
export function planName(subscription: string): string {
  if (/^claude/i.test(subscription)) return subscription;
  return `Claude ${subscription.charAt(0).toUpperCase()}${subscription.slice(1)}`;
}
