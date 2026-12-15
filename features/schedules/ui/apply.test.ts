// The schedules UI's pure parts: how events change the store, how a run list
// follows its schedule's latest run, the form's draft and the words for times.

import { emptyState, fromItems } from "@dev-hub/core/client";
import { describe, expect, it, vi } from "vite-plus/test";
import type { Run, Schedule } from "../contract.ts";
import {
  applyScheduleEvent,
  draftOf,
  inputOf,
  NEW_DRAFT,
  openingDraft,
  PREFILL_MS,
  proposeEdit,
  runsWith,
  whenLabel,
  type Draft,
} from "./apply.ts";

const schedule = (id: string, extra: Partial<Schedule> = {}): Schedule => ({
  id,
  projectId: "p1",
  name: `Schedule ${id}`,
  prompt: "Check",
  rule: { kind: "every", minutes: 30 },
  permissionMode: "default",
  on: true,
  nextAt: "2026-11-26T10:00:00.000Z",
  lastRun: null,
  createdAt: "2026-11-26T09:00:00.000Z",
  updatedAt: "2026-11-26T09:00:00.000Z",
  ...extra,
});
const run = (id: number, extra: Partial<Run> = {}): Run => ({
  id,
  scheduleId: "a",
  at: "2026-11-26T09:30:00.000Z",
  outcome: "started",
  sessionId: `s${id}`,
  note: "",
  ...extra,
});

describe("events", () => {
  it("an upserted schedule is added or replaced; the others keep their identity", () => {
    const [a, b] = [schedule("a"), schedule("b")];
    const state = fromItems([a, b], (s) => s.id);
    const renamed = { ...a, name: "Renamed" };
    const next = applyScheduleEvent(state, { type: "schedules.upserted", schedule: renamed });
    expect(next.items.get("a")).toBe(renamed);
    expect(next.items.get("b")).toBe(b);
    expect(next.ids).toEqual(["a", "b"]);
    const added = applyScheduleEvent(emptyState, { type: "schedules.upserted", schedule: a });
    expect(added.ids).toEqual(["a"]);
  });

  it("a removed schedule goes; other events change nothing", () => {
    const state = fromItems([schedule("a")], (s) => s.id);
    expect(applyScheduleEvent(state, { type: "schedules.removed", id: "a" }).ids).toEqual([]);
    expect(applyScheduleEvent(state, { type: "sessions.upserted" })).toBe(state);
  });
});

describe("a run list following its schedule", () => {
  it("puts a new latest run first", () => {
    expect(runsWith([run(1)], run(2))).toEqual([run(2), run(1)]);
  });

  it("replaces a run that changed (a waiting run that started)", () => {
    const waiting = run(2, { outcome: "waiting", sessionId: null });
    expect(runsWith([waiting, run(1)], run(2))).toEqual([run(2), run(1)]);
  });

  it("follows a run whose time moved on (due times skipped in a row share one run)", () => {
    const skipped = run(2, { outcome: "skipped", sessionId: null });
    const later = { ...skipped, at: "2026-11-26T10:00:00.000Z" };
    expect(runsWith([skipped, run(1)], later)).toEqual([later, run(1)]);
  });

  it("keeps the same list when nothing changed", () => {
    const runs = [run(2), run(1)];
    expect(runsWith(runs, run(2))).toBe(runs);
    expect(runsWith(runs, null)).toBe(runs);
  });
});

describe("the form's draft", () => {
  it("opens once with a setting proposal's values, for that schedule only", () => {
    proposeEdit("a", { permissionMode: "auto", name: "Cleanup" });
    expect(openingDraft(schedule("b")).permissionMode).toBe("default");
    expect(openingDraft(schedule("a"))).toMatchObject({ permissionMode: "auto", name: "Cleanup" });
    expect(openingDraft(schedule("a")).permissionMode).toBe("default");
  });

  it("drops a proposal's values nobody used in time", () => {
    vi.useFakeTimers();
    try {
      proposeEdit("a", { name: "Cleanup" });
      vi.advanceTimersByTime(PREFILL_MS + 1);
      expect(openingDraft(schedule("a")).name).toBe("Schedule a");
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads a period in hours when it is whole hours, else minutes", () => {
    expect(draftOf(schedule("a", { rule: { kind: "every", minutes: 120 } }))).toMatchObject({
      kind: "every",
      amount: "2",
      unit: "hours",
    });
    expect(draftOf(schedule("a", { rule: { kind: "every", minutes: 90 } }))).toMatchObject({
      amount: "90",
      unit: "minutes",
    });
  });

  it("reads a time of day with its weekdays; every day has none chosen", () => {
    const daily = schedule("a", { rule: { kind: "daily", time: "07:30", weekdays: [1, 3] } });
    expect(draftOf(daily)).toMatchObject({ kind: "daily", time: "07:30", weekdays: [1, 3] });
    expect(draftOf(schedule("a", { rule: { kind: "daily", time: "07:30" } })).weekdays).toEqual([]);
  });

  const filled: Draft = { ...NEW_DRAFT, projectId: "p1", name: " Nightly ", prompt: "Check" };

  it("becomes the verb's input: a period in minutes, or a time with its days", () => {
    expect(inputOf({ ...filled, kind: "every", amount: "2", unit: "hours" })).toEqual({
      input: {
        projectId: "p1",
        name: "Nightly",
        prompt: "Check",
        rule: { kind: "every", minutes: 120 },
        permissionMode: "default",
      },
    });
    expect(
      inputOf({ ...filled, kind: "daily", time: "07:00", weekdays: [3, 1] }).input?.rule,
    ).toEqual({ kind: "daily", time: "07:00", weekdays: [1, 3] });
    // Every day chosen, or none: every day.
    expect(inputOf({ ...filled, kind: "daily", time: "07:00" }).input?.rule).toEqual({
      kind: "daily",
      time: "07:00",
    });
  });

  it("says what is missing instead", () => {
    expect(inputOf({ ...filled, name: " " }).error).toMatch(/name/i);
    expect(inputOf({ ...filled, projectId: "" }).error).toMatch(/project/i);
    expect(inputOf({ ...filled, prompt: "" }).error).toMatch(/prompt/i);
    expect(inputOf({ ...filled, kind: "every", amount: "3", unit: "minutes" }).error).toMatch(
      /5 minutes/,
    );
    expect(inputOf({ ...filled, kind: "every", amount: "x" }).error).toMatch(/5 minutes/);
    expect(inputOf({ ...filled, kind: "every", amount: "200", unit: "hours" }).error).toMatch(
      /week/,
    );
    expect(inputOf({ ...filled, kind: "daily", time: "" }).error).toMatch(/time/i);
  });
});

describe("when, in words", () => {
  const now = new Date(2026, 10, 26, 9, 0).getTime();
  const at = (day: number, h: number, m = 0) => new Date(2026, 10, day, h, m).toISOString();

  it.each([
    [at(26, 9, 0), "now"],
    [at(26, 9, 20), "in 20 min"],
    [at(26, 8, 40), "20 min ago"],
    [at(26, 14, 30), "today 14:30"],
    [at(27, 7, 0), "tomorrow 07:00"],
    [at(25, 7, 0), "yesterday 07:00"],
    [at(30, 7, 0), "Mon 07:00"],
  ])("%s reads %s", (iso, words) => {
    expect(whenLabel(iso, now)).toBe(words);
  });

  it("gives the date beyond a week", () => {
    expect(whenLabel(new Date(2026, 11, 24, 7, 0).toISOString(), now)).toMatch(/24/);
  });
});
