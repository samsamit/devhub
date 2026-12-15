import type { SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vite-plus/test";
import {
  accountFrom,
  accountLabel,
  applyRateLimit,
  applyUsage,
  contextPercent,
  emptyLimits,
  formatTokens,
  isSignedIn,
  limitNotice,
  planName,
} from "./usage.ts";

describe("account formatting", () => {
  it("drops the SDK's 'none' and missing fields", () => {
    expect(accountFrom({ apiKeySource: "none", tokenSource: "none" })).toEqual({
      email: null,
      organization: null,
      subscription: null,
      apiKeySource: null,
      provider: null,
      tokenSource: null,
    });
  });

  it("counts a token as signed in, though it reports no email", () => {
    const token = accountFrom({
      tokenSource: "CLAUDE_CODE_OAUTH_TOKEN",
      apiProvider: "firstParty",
    });
    expect(token.email).toBeNull();
    expect(isSignedIn(token)).toBe(true);
  });

  it("names the account in a limit notice when told to", () => {
    const info = { status: "rejected", rateLimitType: "five_hour" } as const;
    expect(limitNotice(info, (iso) => iso, "Work")).toBe(
      "Usage limit reached on Work: your plan's five-hour limit is used up.",
    );
  });

  it("counts a login, an API key or a cloud provider as signed in", () => {
    const none = accountFrom({ apiProvider: "firstParty" });
    expect(isSignedIn(none)).toBe(false);
    expect(isSignedIn({ ...none, email: "a@b.c" })).toBe(true);
    expect(isSignedIn({ ...none, apiKeySource: "apiKeyHelper" })).toBe(true);
    expect(isSignedIn({ ...none, provider: "bedrock" })).toBe(true);
  });

  it("labels the account by email, else by what signs it in", () => {
    const base = accountFrom({});
    expect(accountLabel({ ...base, email: "a@b.c", apiKeySource: "x" })).toBe("a@b.c");
    expect(accountLabel({ ...base, apiKeySource: "apiKeyHelper" })).toBe("API key (apiKeyHelper)");
    expect(accountLabel({ ...base, provider: "bedrock" })).toBe("Amazon Bedrock");
  });

  it("names the plan", () => {
    expect(planName("max")).toBe("Claude Max");
    expect(planName("Claude Team")).toBe("Claude Team");
  });
});

describe("usage math", () => {
  it("rounds the context share to a percent", () => {
    expect(contextPercent({ usedTokens: 160_000, maxTokens: 200_000 })).toBe(80);
    expect(contextPercent({ usedTokens: 1, maxTokens: 0 })).toBe(0);
  });

  it("formats token counts compactly", () => {
    expect(formatTokens(950)).toBe("950");
    expect(formatTokens(1234)).toBe("1.2k");
    expect(formatTokens(200_000)).toBe("200k");
    expect(formatTokens(1_000_000)).toBe("1M");
  });

  it("keeps the limits' identity when a rate-limit event changes nothing", () => {
    const info = { status: "allowed", rateLimitType: "five_hour", utilization: 0.1 } as const;
    const once = applyRateLimit(emptyLimits, info);
    expect(once.fiveHour?.utilization).toBe(10);
    expect(applyRateLimit(once, info)).toBe(once);
    expect(applyRateLimit(once, { status: "allowed", rateLimitType: "overage" })).toBe(once);
  });

  it("files a weekly Opus or Sonnet event as a scoped window, with when it was read", () => {
    const read = "2027-01-14T10:00:00.000Z";
    const limits = applyRateLimit(
      emptyLimits,
      { status: "rejected", rateLimitType: "seven_day_opus", resetsAt: 1_800_000_000 },
      read,
    );
    expect(limits.sevenDay).toBeNull();
    expect(limits.scoped).toEqual([
      {
        key: "seven_day_opus",
        label: "Weekly Opus",
        utilization: null,
        resetsAt: new Date(1_800_000_000_000).toISOString(),
        status: "rejected",
        readAt: read,
        reset: false,
      },
    ]);
  });

  it("drops an old figure when an event without one reports a new window", () => {
    const old = applyRateLimit(emptyLimits, {
      status: "allowed",
      rateLimitType: "five_hour",
      utilization: 0.9,
      resetsAt: 1_800_000_000,
    });
    const same = applyRateLimit(old, {
      status: "allowed",
      rateLimitType: "five_hour",
      resetsAt: 1_800_000_000,
    });
    expect(same.fiveHour?.utilization).toBe(90);
    const next = applyRateLimit(old, {
      status: "allowed",
      rateLimitType: "five_hour",
      resetsAt: 1_800_018_000,
    });
    expect(next.fiveHour?.utilization).toBeNull();
  });

  it("keeps a carried-over figure's own time, and the known reset when an event has none", () => {
    const first = "2027-01-14T10:00:00.000Z";
    const later = "2027-01-14T11:00:00.000Z";
    const read = applyUsage(
      emptyLimits,
      { five_hour: { utilization: 40, resets_at: new Date(1_800_000_000_000).toISOString() } },
      first,
    );
    const evented = applyRateLimit(
      read,
      { status: "allowed_warning", rateLimitType: "five_hour" },
      later,
    );
    expect(evented.fiveHour).toMatchObject({
      utilization: 40,
      resetsAt: new Date(1_800_000_000_000).toISOString(),
      status: "allowed_warning",
      readAt: first,
    });
  });

  it("re-dates the same figures at most every five minutes, so repeats send nothing", () => {
    const info = { status: "allowed", rateLimitType: "five_hour", utilization: 0.3 } as const;
    const once = applyRateLimit(emptyLimits, info, "2027-01-14T10:00:00.000Z");
    expect(applyRateLimit(once, info, "2027-01-14T10:04:00.000Z")).toBe(once);
    const later = applyRateLimit(once, info, "2027-01-14T10:06:00.000Z");
    expect(later.fiveHour?.readAt).toBe("2027-01-14T10:06:00.000Z");
  });

  it("drops a model bucket the usage request no longer lists", () => {
    const both = applyUsage(emptyLimits, {
      model_scoped: [
        { display_name: "Fable", utilization: 10, resets_at: null },
        { display_name: "Haiku", utilization: 5, resets_at: null },
      ],
      seven_day_opus: { utilization: 3, resets_at: null },
    });
    const one = applyUsage(both, {
      model_scoped: [{ display_name: "Haiku", utilization: 6, resets_at: null }],
    });
    expect(one.scoped.map((w) => w.key)).toEqual(["seven_day_opus", "model:Haiku"]);
    // Without the list, nothing is dropped.
    expect(applyUsage(one, { five_hour: null }).scoped).toHaveLength(2);
  });

  it("writes a notice only for a hit limit", () => {
    const at = (iso: string) => iso.slice(0, 10);
    expect(limitNotice({ status: "allowed_warning" }, at)).toBeNull();
    expect(
      limitNotice({ status: "rejected", rateLimitType: "seven_day", resetsAt: 1_800_000_000 }, at),
    ).toBe("Usage limit reached: your plan's weekly limit is used up. It resets 2027-01-15.");
  });
});

/** What a real `claude` 2.1.347 sent after one turn (2026-12-15): the same shape on both logins. */
const realEvent = (fiveHour: object, sevenDay: object) =>
  ({
    status: "allowed",
    resetsAt: 1797352200,
    rateLimitType: "five_hour",
    overageStatus: "rejected",
    overageDisabledReason: "group_zero_credit_limit",
    isUsingOverage: false,
    unifiedWindows: { five_hour: fiveHour, seven_day: sevenDay },
    // A model's own limit, named only by an opaque id: it can't be shown.
    usageScopes: {
      others: { "264d05e766ec": { utilization: 0, resets_at: 1797505200, at_limit: false } },
    },
  }) as SDKRateLimitInfo;
/** On a setup-token, whose usage request answers null. */
const tokenEvent = realEvent(
  { utilization: 0.07, resetsAt: 1797352200, status: "allowed" },
  { utilization: 0.41, resetsAt: 1797505200, status: "allowed" },
);

describe("a rate-limit event's windows", () => {
  const read = "2026-12-15T13:20:00.000Z";

  it("reads every window the event carries, not only the one it is about", () => {
    const plain = { status: "allowed", readAt: read, reset: false };
    expect(applyRateLimit(emptyLimits, tokenEvent, read)).toEqual({
      fiveHour: { utilization: 7, resetsAt: "2026-12-15T16:30:00.000Z", ...plain },
      sevenDay: { utilization: 41, resetsAt: "2026-12-17T11:00:00.000Z", ...plain },
      scoped: [],
    });
  });

  it("holds a window only when the event says requests are refused, and reads one half told", () => {
    // Over its cap while requests still go through: the top-level status decides.
    const over = realEvent(
      { utilization: 1.04, resetsAt: 1797352200, status: "rejected" },
      { utilization: 0.41, resetsAt: 1797505200 },
    );
    const open = applyRateLimit(emptyLimits, over);
    expect(open.fiveHour).toMatchObject({ utilization: 104, status: "allowed" });
    expect(open.sevenDay).toMatchObject({ utilization: 41, status: "allowed" });
    const week = { ...over, rateLimitType: "seven_day" } as const;
    expect(applyRateLimit(emptyLimits, week).fiveHour?.status).toBe("allowed_warning");
    const refused = applyRateLimit(emptyLimits, { ...week, status: "rejected" });
    expect([refused.fiveHour?.status, refused.sevenDay?.status]).toEqual(["rejected", "rejected"]);
    // A window without a status keeps the one it had; one that can't be read is skipped alone.
    const half = realEvent({ utilization: "7%" }, { utilization: 0.42, resetsAt: 1797505200 });
    const next = applyRateLimit(refused, {
      ...half,
      status: "rejected",
      rateLimitType: "seven_day_opus",
    });
    expect(next.fiveHour).toBe(refused.fiveHour);
    expect(next.sevenDay).toMatchObject({ utilization: 42, status: "rejected" });
    // Unless requests go through again.
    const lifted = applyRateLimit(refused, { ...half, rateLimitType: undefined });
    expect(lifted.sevenDay?.status).toBe("allowed_warning");
  });

  it("keeps the newer reading of each window, whichever source it came from", () => {
    const limits = applyRateLimit(emptyLimits, tokenEvent, read);
    const usage = { five_hour: { utilization: 5, resets_at: "2026-12-15T16:30:00.3+00:00" } };
    expect(applyUsage(limits, usage, "2026-12-15T13:19:00.000Z")).toBe(limits);
    const newer = applyUsage(limits, usage, "2026-12-15T13:21:00.000Z");
    expect(newer.fiveHour?.utilization).toBe(5);
    expect(newer.sevenDay).toBe(limits.sevenDay);
  });
});

describe("the usage request's windows", () => {
  const at = (seconds: number) => new Date(seconds * 1000).toISOString();

  it("fills the five-hour and seven-day windows with their percentages and resets", () => {
    const limits = applyUsage(emptyLimits, {
      five_hour: { utilization: 12.5, resets_at: "2027-01-15T08:00:00.000+00:00" },
      seven_day: { utilization: 61, resets_at: "2027-01-20T00:00:00Z" },
      seven_day_opus: { utilization: 3, resets_at: null },
    });
    const plain = { status: "allowed", readAt: null, reset: false };
    expect(limits).toEqual({
      fiveHour: { utilization: 12.5, resetsAt: "2027-01-15T08:00:00.000Z", ...plain },
      sevenDay: { utilization: 61, resetsAt: "2027-01-20T00:00:00.000Z", ...plain },
      scoped: [
        { key: "seven_day_opus", label: "Weekly Opus", utilization: 3, resetsAt: null, ...plain },
      ],
    });
  });

  it("keeps every scoped window it reports, model buckets by their name, each with its time", () => {
    const read = "2027-01-14T10:00:00.000Z";
    const limits = applyUsage(
      emptyLimits,
      {
        seven_day_sonnet: { utilization: 20, resets_at: "2027-01-20T00:00:00Z" },
        seven_day_oauth_apps: null,
        model_scoped: [{ display_name: "Fable", utilization: 55, resets_at: null }],
        extra_usage: { is_enabled: false },
      },
      read,
    );
    expect(limits.fiveHour).toBeNull();
    expect(limits.scoped.map((w) => [w.key, w.label, w.utilization, w.readAt])).toEqual([
      ["seven_day_sonnet", "Weekly Sonnet", 20, read],
      ["model:Fable", "Fable", 55, read],
    ]);
    // A second report updates a window in place.
    const again = applyUsage(limits, { seven_day_sonnet: { utilization: 25, resets_at: null } });
    expect(again.scoped.map((w) => w.utilization)).toEqual([25, 55]);
  });

  it("keeps the status a rate-limit event gave the same window", () => {
    const hit = applyRateLimit(emptyLimits, {
      status: "rejected",
      rateLimitType: "five_hour",
      resetsAt: 1_800_000_000,
    });
    // The usage endpoint's reset time can differ from the event's by a fraction of a second.
    const read = applyUsage(hit, {
      five_hour: { utilization: 100, resets_at: new Date(1_800_000_000_400).toISOString() },
    });
    expect(read.fiveHour).toEqual({
      utilization: 100,
      resetsAt: at(1_800_000_000),
      status: "rejected",
      readAt: null,
      reset: false,
    });
  });

  it("reads a new window that is used up as reached, and an earlier hit's new window as allowed", () => {
    const hit = applyRateLimit(emptyLimits, {
      status: "rejected",
      rateLimitType: "seven_day",
      resetsAt: 1_800_000_000,
    });
    const next = applyUsage(hit, {
      seven_day: { utilization: 4, resets_at: at(1_800_604_800) },
    });
    expect(next.sevenDay?.status).toBe("allowed");
    const full = applyUsage(emptyLimits, { five_hour: { utilization: 100, resets_at: null } });
    expect(full.fiveHour?.status).toBe("rejected");
  });

  it("changes nothing when it has no windows or they read the same", () => {
    expect(applyUsage(emptyLimits, null)).toBe(emptyLimits);
    const once = applyUsage(emptyLimits, {
      five_hour: { utilization: 5, resets_at: at(1_800_000_000) },
    });
    expect(applyUsage(once, { five_hour: { utilization: 5, resets_at: at(1_800_000_000) } })).toBe(
      once,
    );
    // A window it doesn't report keeps what the events said.
    expect(applyUsage(once, { five_hour: null }).fiveHour).toBe(once.fiveHour);
  });
});
