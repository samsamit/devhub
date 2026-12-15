// A schedule's time rule (spec 2): every N minutes, or at a time of day on
// every day or on chosen weekdays. Pure, and free of Node, so the browser
// uses it too. Times are the machine's local time, through the local `Date`
// constructor, so daylight-saving changes follow the machine.

import { z } from "zod";

/** The shortest period: a prompt every few seconds is a mistake, not a schedule. */
export const MIN_MINUTES = 5;
/** The longest period: a week. */
export const MAX_MINUTES = 7 * 24 * 60;

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export const Rule = z
  .discriminatedUnion("kind", [
    z.object({
      kind: z.literal("every"),
      minutes: z
        .number()
        .int()
        .min(MIN_MINUTES)
        .max(MAX_MINUTES)
        .describe(`The period in minutes, ${MIN_MINUTES} to ${MAX_MINUTES} (a week).`),
    }),
    z.object({
      kind: z.literal("daily"),
      time: z.string().regex(TIME).describe("The time of day, HH:MM in 24-hour local time."),
      weekdays: z
        .array(z.number().int().min(0).max(6))
        .min(1)
        .optional()
        .describe("The days it runs on, 0 (Sunday) to 6 (Saturday); omit for every day."),
    }),
  ])
  .describe(
    'When the schedule is due: { kind: "every", minutes } for every N minutes, or ' +
      '{ kind: "daily", time: "HH:MM", weekdays? } for a time of day in the local time of the ' +
      "machine dev-hub runs on, every day or on the weekdays listed (0 Sunday to 6 Saturday).",
  );
export type Rule = z.infer<typeof Rule>;

/** The rule as stored: chosen weekdays once each, in order (a schema transform has no JSON Schema). */
export function tidyRule(rule: Rule): Rule {
  if (rule.kind !== "daily" || !rule.weekdays) return rule;
  return { ...rule, weekdays: [...new Set(rule.weekdays)].toSorted((a, b) => a - b) };
}

const MINUTE = 60_000;

/**
 * The first time the rule is due after `after` (both in epoch milliseconds).
 * For a period, `from` is the last due time, so the cadence holds however
 * late that run was; without it the period counts from `after`.
 */
export function nextDue(rule: Rule, after: number, from?: number): number {
  if (rule.kind === "every") {
    const step = rule.minutes * MINUTE;
    if (from === undefined || from > after) return after + step;
    return from + (Math.floor((after - from) / step) + 1) * step;
  }
  const [hours = 0, minutes = 0] = rule.time.split(":").map(Number);
  const start = new Date(after);
  // Today, then the next seven days: a chosen weekday comes within them.
  for (let day = 0; day <= 7; day++) {
    const due = new Date(
      start.getFullYear(),
      start.getMonth(),
      start.getDate() + day,
      hours,
      minutes,
    );
    if (due.getTime() <= after) continue;
    if (!rule.weekdays || rule.weekdays.includes(due.getDay())) return due.getTime();
  }
  // Unreachable for a parsed rule (weekdays is never empty); a week on keeps the timer sane.
  return after + 7 * 24 * 60 * MINUTE;
}

export const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** The rule in a few words: "Every 30 minutes", "Weekdays at 07:00". */
export function describeRule(rule: Rule): string {
  if (rule.kind === "every") {
    if (rule.minutes === 60) return "Every hour";
    if (rule.minutes % 60 === 0) return `Every ${rule.minutes / 60} hours`;
    return `Every ${rule.minutes} minutes`;
  }
  const days = rule.weekdays;
  if (!days || days.length === 7) return `Daily at ${rule.time}`;
  if (days.join() === "1,2,3,4,5") return `Weekdays at ${rule.time}`;
  return `${days.map((d) => DAY_NAMES[d]).join(", ")} at ${rule.time}`;
}
