// The schedules UI's pure parts (live-data-ui: the test seam): how hub events
// change the store, how a run list follows its schedule's latest run, the
// form's draft and the words for times. No React, DOM or socket.

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { remove, upsert, type HubEvent, type ItemState } from "@dev-hub/core/client";
import type { PermissionMode, Run, Schedule, SchedulesEvent } from "../contract.ts";
import { DAY_NAMES, MAX_MINUTES, MIN_MINUTES, type Rule } from "../rule.ts";

export function applyScheduleEvent(
  state: ItemState<Schedule>,
  event: HubEvent,
): ItemState<Schedule> {
  const e = event as SchedulesEvent;
  if (e.type === "schedules.upserted") return upsert(state, e.schedule.id, e.schedule);
  if (e.type === "schedules.removed") return remove(state, e.id);
  return state;
}

/** A newest-first run list with the schedule's latest run in it; the same list when it already is. */
export function runsWith(runs: readonly Run[], last: Run | null): readonly Run[] {
  if (!last) return runs;
  const at = runs.findIndex((r) => r.id === last.id);
  if (at === -1) return [last, ...runs];
  const old = runs[at]!;
  const same =
    old.at === last.at &&
    old.outcome === last.outcome &&
    old.sessionId === last.sessionId &&
    old.note === last.note;
  if (same) return runs;
  return runs.map((r) => (r.id === last.id ? last : r));
}

/** The form's fields, as typed. */
export type Draft = {
  projectId: string;
  name: string;
  prompt: string;
  kind: Rule["kind"];
  amount: string;
  unit: "minutes" | "hours";
  time: string;
  /** The chosen weekdays (0 Sunday to 6 Saturday); none means every day. */
  weekdays: number[];
  permissionMode: PermissionMode;
};

export const NEW_DRAFT: Draft = {
  projectId: "",
  name: "",
  prompt: "",
  kind: "daily",
  amount: "1",
  unit: "hours",
  time: "07:00",
  weekdays: [],
  permissionMode: "default",
};

export function draftOf(schedule: Schedule): Draft {
  const { rule } = schedule;
  const hours = rule.kind === "every" && rule.minutes % 60 === 0;
  return {
    ...NEW_DRAFT,
    projectId: schedule.projectId,
    name: schedule.name,
    prompt: schedule.prompt,
    permissionMode: schedule.permissionMode,
    kind: rule.kind,
    ...(rule.kind === "every"
      ? {
          amount: String(hours ? rule.minutes / 60 : rule.minutes),
          unit: hours ? "hours" : "minutes",
        }
      : { time: rule.time, weekdays: rule.weekdays ?? [] }),
  };
}

export type ScheduleInput = {
  projectId: string;
  name: string;
  prompt: string;
  rule: Rule;
  permissionMode: PermissionMode;
};

/** The draft as schedules.create's input, or what is missing. */
export function inputOf(draft: Draft): { input?: ScheduleInput; error?: string } {
  const name = draft.name.trim();
  if (!name) return { error: "Give the schedule a name." };
  if (!draft.projectId) return { error: "Choose a project." };
  if (!draft.prompt.trim()) return { error: "Write the prompt to send." };
  let rule: Rule;
  if (draft.kind === "every") {
    const amount = Number(draft.amount);
    const minutes = amount * (draft.unit === "hours" ? 60 : 1);
    if (!Number.isInteger(amount) || minutes < MIN_MINUTES) {
      return { error: `A period is a whole number, ${MIN_MINUTES} minutes at least.` };
    }
    if (minutes > MAX_MINUTES) return { error: "A period is a week at most." };
    rule = { kind: "every", minutes };
  } else {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.time)) return { error: "Choose a time of day." };
    const days = [...new Set(draft.weekdays)].toSorted((a, b) => a - b);
    rule = {
      kind: "daily",
      time: draft.time,
      ...(days.length > 0 && days.length < 7 ? { weekdays: days } : {}),
    };
  }
  return {
    input: {
      projectId: draft.projectId,
      name,
      prompt: draft.prompt,
      rule,
      permissionMode: draft.permissionMode,
    },
  };
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const clock = (d: Date) =>
  `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
const dayStart = (ms: number) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

/** A time near now in a few words: "in 20 min", "tomorrow 07:00", "Mon 07:00", else the date. */
export function whenLabel(iso: string, now: number): string {
  const at = new Date(iso);
  const minutes = Math.round((at.getTime() - now) / MINUTE);
  if (minutes === 0) return "now";
  if (Math.abs(minutes) < 60) return minutes > 0 ? `in ${minutes} min` : `${-minutes} min ago`;
  const days = Math.round((dayStart(at.getTime()) - dayStart(now)) / DAY);
  if (days === 0) return `today ${clock(at)}`;
  if (days === 1) return `tomorrow ${clock(at)}`;
  if (days === -1) return `yesterday ${clock(at)}`;
  if (Math.abs(days) < 7) return `${DAY_NAMES[at.getDay()]} ${clock(at)}`;
  return `${at.toLocaleDateString(undefined, { day: "numeric", month: "short" })} ${clock(at)}`;
}

/**
 * A setting proposal's Edit (docs/specs/setting-proposals.md 4): the proposed
 * values the schedule's form takes at once, then the person's own to save. An
 * open form hears of it (`useProposedEdit`); one that opens right after reads
 * it in `openingDraft`. Nobody used it within PREFILL_MS: it is dropped.
 */
export const PREFILL_MS = 5_000;
let proposed: { id: string; patch: Partial<Schedule>; at: number } | null = null;
let editVersion = 0;
const editListeners = new Set<() => void>();

function fresh(id: string): Partial<Schedule> | null {
  if (proposed && Date.now() - proposed.at > PREFILL_MS) proposed = null;
  return proposed?.id === id ? proposed.patch : null;
}

export function proposeEdit(id: string, patch: Partial<Schedule>): void {
  proposed = { id, patch, at: Date.now() };
  editVersion++;
  for (const l of editListeners) l();
}

/** The draft a schedule's form opens with: the proposed values once, when Edit just asked for them. */
export function openingDraft(schedule: Schedule): Draft {
  const patch = fresh(schedule.id);
  if (!patch) return draftOf(schedule);
  proposed = null;
  return draftOf({ ...schedule, ...patch });
}

/** For a form that is already open: `apply` gets the proposal's values when Edit asks for them. */
export function useProposedEdit(id: string, apply: (patch: Partial<Schedule>) => void) {
  const version = useSyncExternalStore(subscribeEdits, () => editVersion);
  const [seen, setSeen] = useState(version);
  const latest = useRef(apply);
  latest.current = apply;
  useEffect(() => {
    if (seen === version) return;
    setSeen(version);
    const patch = fresh(id);
    if (!patch) return;
    proposed = null;
    latest.current(patch);
  }, [version, seen, id]);
}

function subscribeEdits(listener: () => void) {
  editListeners.add(listener);
  return () => void editListeners.delete(listener);
}
