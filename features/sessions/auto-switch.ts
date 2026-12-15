// Auto-switch (docs/specs/auto-switch.md, LOCAL-69): with it on, a session
// whose provider is closing on a usage limit moves, at its next turn, to the
// first provider in the person's fallback order that shares its folder, can
// run, has room and offers its model family; new sessions start on the first
// provider with room. This file holds the settings, their table and the pure
// rule (`pickProvider`) the host and the UI apply, and the chat's words.

import type { DatabaseSync } from "@dev-hub/core";
import { z } from "zod";
import {
  currentLimits,
  offers,
  providerOf,
  type ModelChoice,
  type ProviderSummary,
  type SessionHome,
} from "./providers.ts";
import type { LimitWindow, UsageLimits } from "./usage.ts";

/** The share of a window at which its provider is closing, unless the person sets another. */
export const AUTO_SWITCH_THRESHOLD = 90;
export const THRESHOLD_MIN = 50;
export const THRESHOLD_MAX = 99;
/** A hand switch to a closing provider whose window names no reset is kept for this long. */
const PIN_WITHOUT_RESET_MS = 5 * 60 * 60_000;

export const AutoSwitchSettings = z.object({
  on: z.boolean().describe("Whether dev-hub moves sessions off a provider closing on a limit."),
  threshold: z
    .number()
    .int()
    .min(THRESHOLD_MIN)
    .max(THRESHOLD_MAX)
    .describe("The percent of a usage window at which its provider counts as closing."),
  order: z
    .array(z.string())
    .describe(
      "Provider ids auto-switch may use after the default, in order; a provider not listed is " +
        "never used automatically. The default always comes first and isn't listed.",
    ),
});
export type AutoSwitchSettings = z.infer<typeof AutoSwitchSettings>;

/** A window that made a provider closing, and whose provider that is. */
export const ClosingWindow = z.object({
  provider: z.string().describe("The closing provider's name."),
  key: z.string().describe("The window's SDK name: five_hour, seven_day, seven_day_opus, …"),
  label: z.string().describe("The window as the chat names it: 5-hour, weekly, weekly Opus, …"),
  utilization: z.number().nullable().describe("Percent used, when known."),
  resetsAt: z.string().nullable().describe("ISO time it resets, when known."),
  rejected: z.boolean().describe("True when the limit is reached."),
});
export type ClosingWindow = z.infer<typeof ClosingWindow>;

export type AutoSwitchEvent =
  /** The person changed the settings. */
  | { type: "sessions.autoSwitch"; settings: AutoSwitchSettings }
  /** dev-hub moved a session by itself, at a turn boundary. */
  | {
      type: "sessions.autoSwitched";
      sessionId: string;
      from: string;
      to: string;
      window: string;
      utilization: number | null;
      resetsAt: string | null;
      /** The model it runs there when that changed (a family equivalent); else null. */
      model: string | null;
      /** The move came after a turn a usage limit stopped, and dev-hub asked it to carry on. */
      retry: boolean;
    };

export const autoSwitchMigrations = [
  {
    // Auto-switch (LOCAL-69): one row of settings, each provider's place in the order, and
    // the time a hand switch to a closing provider is kept until.
    id: "018-auto-switch",
    sql: `CREATE TABLE sessions_auto_switch (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      enabled INTEGER NOT NULL DEFAULT 0,
      threshold INTEGER NOT NULL DEFAULT ${AUTO_SWITCH_THRESHOLD}
    );
    INSERT INTO sessions_auto_switch (id) VALUES (1);
    ALTER TABLE sessions_accounts ADD COLUMN fallback_rank INTEGER;
    ALTER TABLE sessions_sessions ADD COLUMN auto_pinned_until TEXT;`,
  },
];

/** The settings and the pins behind one small API. */
export function createAutoSwitchStore(db: DatabaseSync) {
  return {
    settings(): AutoSwitchSettings {
      const row = db.prepare("SELECT enabled, threshold FROM sessions_auto_switch").get() as
        | { enabled: number; threshold: number }
        | undefined;
      const order = (
        db
          .prepare(
            "SELECT id FROM sessions_accounts WHERE fallback_rank IS NOT NULL ORDER BY fallback_rank",
          )
          .all() as { id: string }[]
      ).map((r) => r.id);
      return {
        on: row?.enabled === 1,
        threshold: row?.threshold ?? AUTO_SWITCH_THRESHOLD,
        order,
      };
    },
    set(next: AutoSwitchSettings): void {
      db.prepare("UPDATE sessions_auto_switch SET enabled = ?, threshold = ?").run(
        next.on ? 1 : 0,
        next.threshold,
      );
      db.prepare("UPDATE sessions_accounts SET fallback_rank = NULL").run();
      const rank = db.prepare("UPDATE sessions_accounts SET fallback_rank = ? WHERE id = ?");
      next.order.forEach((id, i) => rank.run(i, id));
    },
    pinnedUntil(sessionId: string): string | null {
      const row = db
        .prepare("SELECT auto_pinned_until FROM sessions_sessions WHERE id = ?")
        .get(sessionId) as { auto_pinned_until: string | null } | undefined;
      return row?.auto_pinned_until ?? null;
    },
    pin(sessionId: string, until: string | null): void {
      db.prepare("UPDATE sessions_sessions SET auto_pinned_until = ? WHERE id = ?").run(
        until,
        sessionId,
      );
    },
  };
}

export type AutoSwitchStore = ReturnType<typeof createAutoSwitchStore>;

// --- Models -----------------------------------------------------------------

export type Family = "opus" | "sonnet" | "haiku";
const FAMILY_NAME: Record<Family, string> = { opus: "Opus", sonnet: "Sonnet", haiku: "Haiku" };

/** The model family a model id, alias or name is in, by its family word; null if none. */
export function familyOf(model: string | null | undefined): Family | null {
  const found = /(opus|sonnet|haiku)/i.exec(model ?? "")?.[1];
  return found ? (found.toLowerCase() as Family) : null;
}

/** What a provider runs a session with no model of its own on, as its probe resolved it. */
export function defaultModelOf(models: readonly ModelChoice[] | null): string | null {
  const choice = models?.find((m) => m.value === "default");
  return choice ? (choice.resolvedModel ?? choice.displayName) : null;
}

/**
 * The model a session keeps on `target` (spec 3.4): its own when offered (or
 * the models aren't known, or it has none), else the same family's choice,
 * the alias first; `choice` is set when it changed. A refusal when the target
 * offers nothing of that family.
 */
export function modelOn(
  target: Pick<ProviderSummary, "name" | "models">,
  model: string | null,
): { model: string | null; choice: ModelChoice | null } | { refused: string } {
  if (offers(target.models, model)) return { model, choice: null };
  const family = familyOf(model);
  const same = (target.models ?? []).filter(
    (m) => m.value !== "default" && (familyOf(m.value) ?? familyOf(m.resolvedModel)) === family,
  );
  const choice = family ? (same.find((m) => m.value.toLowerCase() === family) ?? same[0]) : null;
  if (!choice) {
    return {
      refused: family
        ? `${target.name} doesn't offer ${family === "opus" ? "an" : "a"} ${FAMILY_NAME[family]} model`
        : `${target.name} doesn't offer ${model}`,
    };
  }
  return { model: choice.value, choice };
}

// --- Windows ----------------------------------------------------------------

/** How the chat names a scoped window: "weekly Opus", or a model bucket's own name. */
function scopedLabel(label: string): string {
  return label.startsWith("Weekly ") ? `weekly ${label.slice(7)}` : label;
}

/** Whether a scoped window counts for a session on a model of `family` (spec 3.2). */
function scopedCounts(key: string, family: Family | null): boolean {
  if (family === null) return false;
  if (key === "seven_day_opus") return family === "opus";
  if (key === "seven_day_sonnet") return family === "sonnet";
  if (key.startsWith("model:")) return familyOf(key.slice(6)) === family;
  return false;
}

/**
 * The window that makes a provider closing for a session on `model` (spec
 * 3.1, 3.2): a window that counts at or over `threshold`, or reached; the
 * reached one first, then the fullest. Null when none is, or nothing was read.
 */
export function closingWindow(
  provider: Pick<ProviderSummary, "name" | "limits">,
  model: string | null,
  threshold: number,
  nowMs: number,
): ClosingWindow | null {
  const limits: UsageLimits = currentLimits(provider.limits, nowMs);
  const family = familyOf(model);
  const counting: [string, string, LimitWindow | null][] = [
    ["five_hour", "5-hour", limits.fiveHour],
    ["seven_day", "weekly", limits.sevenDay],
    ...limits.scoped
      .filter((w) => scopedCounts(w.key, family))
      .map((w): [string, string, LimitWindow] => [w.key, scopedLabel(w.label), w]),
  ];
  const closing = counting
    .flatMap(([key, label, w]) => {
      if (!w) return [];
      const rejected = w.status === "rejected";
      if (!rejected && !(w.utilization !== null && w.utilization >= threshold)) return [];
      return [
        {
          provider: provider.name,
          key,
          label,
          rejected,
          utilization: w.utilization,
          resetsAt: w.resetsAt,
        },
      ];
    })
    .toSorted(
      (a, b) =>
        Number(b.rejected) - Number(a.rejected) || (b.utilization ?? 100) - (a.utilization ?? 100),
    );
  return closing[0] ?? null;
}

/** Until when a hand switch to a provider closing by `closing` is kept (spec, decided 7). */
export function pinUntil(closing: ClosingWindow, nowMs: number): string {
  return closing.resetsAt ?? new Date(nowMs + PIN_WITHOUT_RESET_MS).toISOString();
}

// --- The rule ---------------------------------------------------------------

/** What `pickProvider` reads of a provider. */
export type Candidate = Pick<
  ProviderSummary,
  "id" | "name" | "directory" | "folder" | "default" | "problem" | "signedIn" | "models" | "limits"
>;

/** What `pickProvider` reads of a session; a new one has no Claude session id and no provider. */
export type AutoSwitchSession = SessionHome & {
  model: string | null;
  /** A hand switch to a closing provider keeps it there until this time. */
  autoPinnedUntil?: string | null;
};

export type Picked<P extends Candidate> =
  /** Not closing, off, pinned, or nowhere to run at all. */
  | { stay: true; to?: undefined; closing?: undefined; skipped?: undefined }
  /** Closing, and no provider can take the session: each one's reason. */
  | { stay: true; to?: undefined; closing: ClosingWindow; skipped: string[] }
  | {
      stay?: undefined;
      closing?: undefined;
      from: P;
      to: P;
      /** The model it runs on there. */
      model: string | null;
      /** Set when that model replaces the session's own (a family equivalent). */
      choice: ModelChoice | null;
      because: ClosingWindow;
      /**
       * The target's own closing window when it is past the threshold too:
       * taken only off a reached limit, when no provider has room (work goes
       * on there until that one is reached as well). Null when it has room.
       */
      tight: ClosingWindow | null;
    };

/**
 * Where a session's next turn runs (spec, section 3): its own provider unless
 * that one is closing for it, then the default and the fallback order, the
 * first that shares its folder (once started), can run, offers its model
 * family and has room. No reading counts as room. Off a reached limit with
 * no room anywhere, the first past the threshold but not at its limit
 * (`tight`): work can still go on there. Off, an empty order, or a hand
 * switch still kept: it stays.
 */
export function pickProvider<P extends Candidate>(
  session: AutoSwitchSession,
  providers: readonly P[],
  settings: AutoSwitchSettings,
  nowMs: number,
): Picked<P> {
  if (!settings.on || settings.order.length === 0) return { stay: true };
  const found = providerOf(session, providers);
  if (!found.provider) return { stay: true };
  if (session.autoPinnedUntil && Date.parse(session.autoPinnedUntil) > nowMs) return { stay: true };
  const from = found.provider;
  const modelThere = (p: P, model: string | null) => model ?? defaultModelOf(p.models);
  const closing = closingWindow(from, modelThere(from, session.model), settings.threshold, nowMs);
  if (!closing) return { stay: true };
  const byDefault = providers.find((p) => p.default) ?? providers[0]!;
  const ranked = settings.order.flatMap((id) => providers.find((p) => p.id === id) ?? []);
  const candidates = [...new Set([byDefault, ...ranked])].filter((p) => p.id !== from.id);
  const skipped: string[] = [];
  /** Off a reached limit, the first candidate past the threshold but not at its limit. */
  let fallback: Extract<Picked<P>, { to: P }> | null = null;
  for (const p of candidates) {
    if (session.claudeSessionId && (session.homeDirectory ?? null) !== p.directory) {
      skipped.push(`${p.name} keeps its history in ${p.folder}`);
      continue;
    }
    if (p.problem === "needsBinary") {
      skipped.push(`${p.name} needs a binary`);
      continue;
    }
    if (p.problem === "notSignedIn" || p.signedIn === false) {
      skipped.push(`${p.name} isn't signed in`);
      continue;
    }
    const kept = modelOn(p, session.model);
    if ("refused" in kept) {
      skipped.push(kept.refused);
      continue;
    }
    const full = closingWindow(p, modelThere(p, kept.model), settings.threshold, nowMs);
    if (full) {
      if (closing.rejected && !full.rejected && !fallback) {
        fallback = {
          from,
          to: p,
          model: kept.model,
          choice: kept.choice,
          because: closing,
          tight: full,
        };
      }
      skipped.push(
        full.rejected
          ? `${p.name}'s ${full.label} limit is reached`
          : `${p.name} is at ${pct(full)}`,
      );
      continue;
    }
    return { from, to: p, model: kept.model, choice: kept.choice, because: closing, tight: null };
  }
  return fallback ?? { stay: true, closing, skipped };
}

// --- Words ------------------------------------------------------------------

const pct = (w: ClosingWindow) => `${Math.round(w.utilization ?? 100)}%`;

/** "Claude's 5-hour window is at 92% (resets 14:10)" or "Claude's 5-hour limit is reached (…)". */
export function closingText(w: ClosingWindow, time: (iso: string) => string): string {
  const reset = w.resetsAt ? ` (resets ${time(w.resetsAt)})` : "";
  return w.rejected
    ? `${w.provider}'s ${w.label} limit is reached${reset}`
    : `${w.provider}'s ${w.label} window is at ${pct(w)}${reset}`;
}

/** The chat line of a move (spec, section 6); `retry` after a turn the limit stopped. */
export function switchedText(
  picked: { to: { name: string }; because: ClosingWindow; choice: ModelChoice | null },
  ownModel: string | null,
  time: (iso: string) => string,
  retry = false,
): string {
  const model = picked.choice
    ? ` It runs ${picked.choice.displayName} there in place of ${ownModel}.`
    : "";
  const after = retry ? " after the last turn stopped at the limit" : "";
  return (
    `Switched to ${picked.to.name}${after}: ${closingText(picked.because, time)}. This turn reads the ` +
    `context again without the prompt cache.${model} Commands left running in the background ` +
    "end with the old process."
  );
}

/**
 * dev-hub's one message after a turn a usage limit stopped moved the session
 * (spec 4.1): the person's message and the turn's work are in the transcript
 * already, so it asks Claude to carry on rather than sending them again.
 */
export function carryOnText(from: string, to: string): string {
  return (
    `[dev-hub] The last turn stopped at ${from}'s usage limit and this session moved to ` +
    `${to}. Carry on from where you stopped.`
  );
}

/** The chat line when nothing can take the session (spec, section 6), said once per window. */
export function noTargetText(
  closing: ClosingWindow,
  skipped: readonly string[],
  time: (iso: string) => string,
): string {
  const why = skipped.length > 0 ? ` (${skipped.join("; ")})` : "";
  const then = closing.rejected ? "it waits here for the reset" : `it stays on ${closing.provider}`;
  return `${closingText(closing, time)}. No other provider can take this session${why}, so ${then}.`;
}

/**
 * The chat item id of the "no target" line: one per session, window and
 * reset. The two usage sources give one reset up to a minute apart, so it is
 * taken to ten minutes; a window with no reset time counts per day.
 */
export function noTargetId(closing: ClosingWindow, nowMs: number): string {
  const TEN_MINUTES = 10 * 60_000;
  const reset = closing.resetsAt ? Date.parse(closing.resetsAt) : NaN;
  const when = Number.isNaN(reset)
    ? `day-${Math.floor(nowMs / (24 * 60 * 60_000))}`
    : String(Math.round(reset / TEN_MINUTES));
  return `auto-switch:none:${closing.key}:${when}`;
}

/** The sidebar foot's line while the default is closing and new sessions start elsewhere. */
export function newSessionsText(picked: { to: { name: string }; because: ClosingWindow }): string {
  const w = picked.because;
  const why = w.rejected
    ? `${w.provider}'s ${w.label} limit is reached`
    : `${w.provider} is at ${pct(w)}`;
  return `New sessions start on ${picked.to.name} while ${why}.`;
}

/**
 * Which providers sessions can move between, one line per config folder
 * (spec, section 6): those sharing a folder move between each other; a
 * provider alone on its folder takes new sessions only.
 */
export function folderGroupsText(
  providers: readonly Pick<ProviderSummary, "name" | "directory" | "folder">[],
): string[] {
  const groups = new Map<string | null, (typeof providers)[number][]>();
  for (const p of providers) groups.set(p.directory, [...(groups.get(p.directory) ?? []), p]);
  if (providers.length < 2) return [];
  return [...groups.entries()].map(([directory, group]) => {
    const where = directory === null ? "Claude's own folder" : group[0]!.folder;
    if (group.length === 1) {
      return `${group[0]!.name} is alone on ${where}: its sessions stay on it, and only new sessions go there.`;
    }
    return `Sessions on ${where} can move between ${names(group.map((p) => p.name))}.`;
  });
}

const names = (list: readonly string[]) =>
  list.length <= 1 ? (list[0] ?? "") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
