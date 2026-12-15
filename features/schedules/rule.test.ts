// The time rules (spec 2): `nextDue` in the machine's local time.

import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { describeRule, nextDue, Rule, tidyRule } from "./rule.ts";

/** A local time on Thursday 2026-11-26 (or `day` of that November). */
const at = (h: number, m = 0, day = 26) => new Date(2026, 10, day, h, m).getTime();

describe("every N minutes", () => {
  it("is due N minutes after now when nothing came before", () => {
    expect(nextDue({ kind: "every", minutes: 30 }, at(9, 10))).toBe(at(9, 40));
  });

  it("keeps its cadence from the last due time, however late the run was", () => {
    const rule = { kind: "every", minutes: 30 } as const;
    expect(nextDue(rule, at(9, 2), at(9, 0))).toBe(at(9, 30));
    // Two periods passed meanwhile: the next one ahead, not the ones behind.
    expect(nextDue(rule, at(10, 15), at(9, 0))).toBe(at(10, 30));
    expect(nextDue(rule, at(9, 30), at(9, 0))).toBe(at(10, 0));
  });
});

describe("at a time of day", () => {
  it("is due today when the time is still ahead, else tomorrow", () => {
    const rule = { kind: "daily", time: "07:30" } as const;
    expect(nextDue(rule, at(6))).toBe(at(7, 30));
    expect(nextDue(rule, at(7, 30))).toBe(at(7, 30, 27));
    expect(nextDue(rule, at(22))).toBe(at(7, 30, 27));
  });

  it("waits for the next chosen weekday", () => {
    // Thursday the 26th: Monday and Wednesday next come on the 30th and the 2nd.
    const rule: Rule = { kind: "daily", time: "07:00", weekdays: [1, 3] };
    expect(nextDue(rule, at(6))).toBe(at(7, 0, 30));
    expect(nextDue(rule, at(8, 0, 30))).toBe(new Date(2026, 11, 2, 7, 0).getTime());
    // The same weekday a week on, once today's time has passed.
    expect(nextDue({ kind: "daily", time: "07:00", weekdays: [4] }, at(7))).toBe(
      new Date(2026, 11, 3, 7, 0).getTime(),
    );
  });
});

describe("over the calendar's edges", () => {
  it("goes on into the next month and the next year", () => {
    const rule: Rule = { kind: "daily", time: "07:00" };
    expect(nextDue(rule, new Date(2026, 10, 30, 8, 0).getTime())).toBe(
      new Date(2026, 11, 1, 7, 0).getTime(),
    );
    expect(nextDue(rule, new Date(2026, 11, 31, 8, 0).getTime())).toBe(
      new Date(2027, 0, 1, 7, 0).getTime(),
    );
    expect(nextDue({ kind: "every", minutes: 90 }, new Date(2026, 11, 31, 23, 0).getTime())).toBe(
      new Date(2027, 0, 1, 0, 30).getTime(),
    );
  });

  describe("when the clocks change (Europe/Helsinki)", () => {
    afterEach(() => vi.unstubAllEnvs());
    const rule: Rule = { kind: "daily", time: "03:30" };

    it("runs an hour later on the day the time doesn't exist, then at its time again", () => {
      vi.stubEnv("TZ", "Europe/Helsinki");
      // 2027-03-28: 03:00 becomes 04:00, so 03:30 local never comes.
      const due = nextDue(rule, new Date(2027, 2, 27, 12, 0).getTime());
      expect(new Date(due).toISOString()).toBe("2027-03-28T01:30:00.000Z");
      expect(new Date(nextDue(rule, due)).toISOString()).toBe("2027-03-29T00:30:00.000Z");
    });

    it("runs once on the day the time comes twice", () => {
      vi.stubEnv("TZ", "Europe/Helsinki");
      // 2026-10-25: 04:00 becomes 03:00, so 03:30 local comes twice.
      const due = nextDue(rule, new Date(2026, 9, 24, 12, 0).getTime());
      expect(new Date(due).toISOString()).toBe("2026-10-25T00:30:00.000Z");
      expect(new Date(nextDue(rule, due)).toISOString()).toBe("2026-10-26T01:30:00.000Z");
    });
  });
});

describe("what a rule accepts", () => {
  it("refuses a period under five minutes, a bad time and an empty weekday list", () => {
    expect(Rule.safeParse({ kind: "every", minutes: 4 }).success).toBe(false);
    expect(Rule.safeParse({ kind: "every", minutes: 5 }).success).toBe(true);
    expect(Rule.safeParse({ kind: "daily", time: "24:00" }).success).toBe(false);
    expect(Rule.safeParse({ kind: "daily", time: "7:00" }).success).toBe(false);
    expect(Rule.safeParse({ kind: "daily", time: "07:00", weekdays: [] }).success).toBe(false);
    expect(Rule.safeParse({ kind: "daily", time: "07:00", weekdays: [7] }).success).toBe(false);
  });

  it("stores chosen weekdays once each, in order", () => {
    expect(tidyRule({ kind: "daily", time: "07:00", weekdays: [3, 1, 3] })).toEqual({
      kind: "daily",
      time: "07:00",
      weekdays: [1, 3],
    });
  });
});

describe("a rule in words", () => {
  it.each([
    [{ kind: "every", minutes: 30 }, "Every 30 minutes"],
    [{ kind: "every", minutes: 60 }, "Every hour"],
    [{ kind: "every", minutes: 180 }, "Every 3 hours"],
    [{ kind: "every", minutes: 90 }, "Every 90 minutes"],
    [{ kind: "daily", time: "07:00" }, "Daily at 07:00"],
    [{ kind: "daily", time: "07:00", weekdays: [0, 1, 2, 3, 4, 5, 6] }, "Daily at 07:00"],
    [{ kind: "daily", time: "07:00", weekdays: [1, 2, 3, 4, 5] }, "Weekdays at 07:00"],
    [{ kind: "daily", time: "18:15", weekdays: [1, 3] }, "Mon, Wed at 18:15"],
  ] as const)("%j reads %s", (rule, words) => {
    expect(describeRule(rule as Rule)).toBe(words);
  });
});
