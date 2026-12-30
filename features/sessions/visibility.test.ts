// Visibility at the verb seam: sessions.account, each session's context usage
// after a turn, and the plan's usage limits from rate_limit_event.

import { migrate, openDatabase, type HubEvent, type VerbContext } from "@dev-hub/core";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import type { ChatItem, SessionSummary } from "./chat.ts";
import { createFakeQuery, sdk, type FakeRun } from "./fake-sdk.ts";
import { createSessionsFeature } from "./manifest.ts";
import type { ProviderSummary } from "./providers.ts";
import type { AccountState } from "./usage.ts";

const PROJECT = { id: "p1", name: "repo", path: "/work/repo", addedAt: "2026-01-01T00:00:00Z" };
const SUBSCRIBER = {
  email: "dev@example.com",
  organization: "Example Oy",
  subscriptionType: "max",
  apiKeySource: "none",
  apiProvider: "firstParty",
} as const;

let events: HubEvent[];
let fake: ReturnType<typeof createFakeQuery>;
let feature: ReturnType<typeof createSessionsFeature>;
let ctx: VerbContext;

beforeEach(() => {
  const db = openDatabase(":memory:");
  migrate(db, [createSessionsFeature()]);
  events = [];
  fake = createFakeQuery();
  feature = createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude" });
  ctx = {
    db,
    emit: (e) => events.push(e),
    call: async () => ({ projects: [PROJECT] }),
  };
});

async function verb<T>(name: string, input: unknown): Promise<T> {
  const v = feature.verbs.find((x) => x.name === `sessions.${name}`)!;
  return v.output.parse(await v.run(v.input.parse(input), ctx)) as T;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const lastRun = (): FakeRun => fake.runs.at(-1)!;
const accountEvents = () =>
  events.filter((e) => e.type === "sessions.account").map((e) => e.state as AccountState);

/** Calls sessions.account while the probe answers with `answer`. */
async function account(answer: Parameters<FakeRun["initialize"]>[0], input = {}) {
  const pending = verb<AccountState>("account", input);
  await settle();
  lastRun().initialize(answer);
  return await pending;
}

describe("sessions.account", () => {
  it("reads the account with a short probe: no prompt, no hooks, no transcript", async () => {
    const state = await account(SUBSCRIBER);
    expect(state).toEqual({
      account: {
        email: "dev@example.com",
        organization: "Example Oy",
        subscription: "max",
        apiKeySource: null,
        provider: "firstParty",
        tokenSource: null,
      },
      signedIn: true,
      error: null,
      limits: { fiveHour: null, sevenDay: null, scoped: [] },
      id: "own",
      name: "Claude",
      directory: null,
      default: true,
    });
    const run = lastRun();
    expect(run.options).toMatchObject({
      pathToClaudeCodeExecutable: "/bin/claude",
      persistSession: false,
      settings: { disableAllHooks: true },
      tools: [],
    });
    expect(run.options.env?.ANTHROPIC_API_KEY).toBeUndefined();
    expect(run.sent).toEqual([]);
    expect(run.closed).toBe(true);
  });

  it("answers from the cache after the first read, and probes again on refresh", async () => {
    await account(SUBSCRIBER);
    expect(await verb<AccountState>("account", {})).toMatchObject({ signedIn: true });
    expect(fake.runs).toHaveLength(1);
    const refreshed = await account(
      { ...SUBSCRIBER, email: "other@example.com" },
      { refresh: true },
    );
    expect(refreshed.account?.email).toBe("other@example.com");
    expect(fake.runs).toHaveLength(2);
    expect(accountEvents().map((s) => s.account?.email)).toEqual([
      "dev@example.com",
      "other@example.com",
    ]);
  });

  it("reports an API key as the auth source", async () => {
    const state = await account({ apiKeySource: "apiKeyHelper", apiProvider: "firstParty" });
    expect(state.signedIn).toBe(true);
    expect(state.account).toMatchObject({ email: null, apiKeySource: "apiKeyHelper" });
  });

  it("says when claude isn't signed in", async () => {
    const state = await account({ apiKeySource: "none", apiProvider: "firstParty" });
    expect(state).toMatchObject({ account: null, signedIn: false, error: null });
  });

  it("reports a probe that fails without throwing", async () => {
    const state = await account(new Error("claude exited"));
    expect(state).toMatchObject({ account: null, signedIn: null, error: "claude exited" });
  });

  it("is refreshed from a live session's init", async () => {
    await account({ apiKeySource: "none" });
    await verb("start", { projectId: "p1", prompt: "Hi" });
    lastRun().initialize(SUBSCRIBER);
    await settle();
    expect(await verb<AccountState>("account", {})).toMatchObject({
      signedIn: true,
      account: { email: "dev@example.com" },
    });
  });
});

describe("context usage", () => {
  const start = async () =>
    (await verb<{ session: SessionSummary }>("start", { projectId: "p1", prompt: "Hi" })).session;

  it("is read after each turn, stored and sent as sessions.upserted", async () => {
    const session = await start();
    const run = lastRun();
    run.push(sdk.init("claude-1"));
    run.contextUsage = { totalTokens: 21_000, maxTokens: 200_000 };
    run.push(sdk.result("r1"));
    await settle();
    await settle();
    const upserted = events.filter((e) => e.type === "sessions.upserted").at(-1)!
      .session as SessionSummary;
    expect(upserted.context).toEqual({ usedTokens: 21_000, maxTokens: 200_000 });
    const { session: stored } = await verb<{ session: SessionSummary }>("transcript", {
      id: session.id,
    });
    expect(stored.context).toEqual({ usedTokens: 21_000, maxTokens: 200_000 });
  });

  it("keeps the last known usage when the query can't answer", async () => {
    const session = await start();
    lastRun().push(sdk.result("r1"));
    await settle();
    const { session: stored } = await verb<{ session: SessionSummary }>("transcript", {
      id: session.id,
    });
    expect(stored.context).toBeNull();
  });

  it("is read when a resumed session is up", async () => {
    const session = await start();
    lastRun().push(sdk.init("claude-1"));
    lastRun().push(sdk.result("r1"));
    await settle();
    await verb("stop", { id: session.id });
    await verb("send", { id: session.id, text: "More" });
    const resumed = lastRun();
    resumed.contextUsage = { totalTokens: 50_000, maxTokens: 200_000 };
    resumed.initialize(SUBSCRIBER);
    await settle();
    await settle();
    const { session: stored } = await verb<{ session: SessionSummary }>("transcript", {
      id: session.id,
    });
    expect(stored.context).toEqual({ usedTokens: 50_000, maxTokens: 200_000 });
  });
});

describe("token use", () => {
  it("keeps a session's calls and totals: its cost on the summary, the rest by verb", async () => {
    const { session } = await verb<{ session: SessionSummary }>("start", {
      projectId: "p1",
      prompt: "Hi",
    });
    const run = lastRun();
    run.push(sdk.init("claude-1"));
    const usage = {
      input_tokens: 5,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 30_000,
    };
    // A subagent's call is not the session's first.
    run.push(
      sdk.assistant("sub1", [sdk.text("…")], {
        parent: "tool-1",
        model: "claude-opus-5-5",
        usage: { ...usage, cache_creation_input_tokens: 9 },
      }),
    );
    run.push(sdk.assistant("m1", [sdk.text("Hello")], { model: "claude-opus-5-5", usage }));
    run.push(
      sdk.result("r1", false, {
        "claude-opus-5-5": {
          inputTokens: 5,
          outputTokens: 100,
          cacheReadInputTokens: 0,
          cacheCreationInputTokens: 30_000,
          costUSD: 0.25,
        },
      }),
    );
    await settle();
    const upserted = events.filter((e) => e.type === "sessions.upserted").at(-1)!
      .session as SessionSummary;
    expect(upserted.estimatedCostUsd).toBe(0.25);
    const { use } = await verb<{ use: { costUsd: number; firstCallTokens: number } }>("tokenUse", {
      id: session.id,
    });
    expect(use).toMatchObject({ costUsd: 0.25, firstCallTokens: 30_005 });
  });
});

describe("usage limits", () => {
  it("keeps the latest five-hour and seven-day usage", async () => {
    await verb("start", { projectId: "p1", prompt: "Hi" });
    lastRun().push(
      sdk.rateLimit({
        status: "allowed",
        rateLimitType: "five_hour",
        utilization: 0.42,
        resetsAt: 1_800_000_000,
      }),
    );
    lastRun().push(sdk.rateLimit({ status: "allowed_warning", rateLimitType: "seven_day" }));
    await settle();
    const { limits } = accountEvents().at(-1)!;
    expect(limits.fiveHour).toEqual({
      utilization: 42,
      resetsAt: new Date(1_800_000_000_000).toISOString(),
      status: "allowed",
      readAt: expect.any(String),
      reset: false,
    });
    expect(limits.sevenDay).toEqual({
      utilization: null,
      resetsAt: null,
      status: "allowed_warning",
      readAt: expect.any(String),
      reset: false,
    });
    // The provider carries what the pace goes by: each figure with its time.
    const pushed = events.filter((e) => e.type === "sessions.providerUpserted").at(-1);
    expect((pushed as unknown as { provider: ProviderSummary }).provider.readings).toEqual({
      five_hour: {
        resetsAt: limits.fiveHour!.resetsAt,
        points: [{ at: limits.fiveHour!.readAt, percent: 42 }],
      },
    });
  });

  const report = (fiveHour: number, sevenDay: number) => ({
    rate_limits_available: true,
    rate_limits: {
      five_hour: { utilization: fiveHour, resets_at: "2027-01-15T08:00:00Z" },
      seven_day: { utilization: sevenDay, resets_at: "2027-01-20T00:00:00Z" },
    },
  });

  it("reads both windows' percentages with the SDK's usage request after a turn", async () => {
    await verb("start", { projectId: "p1", prompt: "Hi" });
    const run = lastRun();
    run.usage = report(30, 70);
    run.push(sdk.init("claude-1"));
    // An older `claude`'s event: one window's reset, no figures.
    run.push(sdk.rateLimit({ status: "allowed", rateLimitType: "five_hour" }));
    run.push(sdk.result("r1"));
    await settle();
    await settle();
    expect(run.usageAsked).toEqual([{ skipBehaviors: true }]);
    const { limits } = accountEvents().at(-1)!;
    expect(limits.fiveHour).toMatchObject({
      utilization: 30,
      resetsAt: "2027-01-15T08:00:00.000Z",
      status: "allowed",
    });
    expect(limits.sevenDay).toMatchObject({
      utilization: 70,
      resetsAt: "2027-01-20T00:00:00.000Z",
      status: "allowed",
    });
  });

  it("keeps an event's figures over a usage request asked before it, and takes the rest", async () => {
    await verb("start", { projectId: "p1", prompt: "Hi" });
    const run = lastRun();
    let answer!: (usage: ReturnType<typeof report>) => void;
    run.usage = new Promise((resolve) => (answer = resolve));
    run.push(sdk.init("claude-1"));
    run.push(sdk.result("r1"));
    await settle();
    await new Promise((r) => setTimeout(r, 5));
    run.push(sdk.rateLimit({ status: "allowed", rateLimitType: "five_hour", utilization: 0.35 }));
    await settle();
    answer(report(30, 70));
    await settle();
    const { limits } = accountEvents().at(-1)!;
    expect(limits.fiveHour?.utilization).toBe(35);
    expect(limits.sevenDay?.utilization).toBe(70);
  });

  it("asks at most once a minute per account, and keeps the limits when it can't answer", async () => {
    await verb("start", { projectId: "p1", prompt: "Hi" });
    const run = lastRun();
    run.push(sdk.init("claude-1"));
    run.push(sdk.result("r1")); // No answer: the request fails.
    await settle();
    run.usage = report(10, 20);
    run.push(sdk.result("r2"));
    await settle();
    await settle();
    expect(run.usageAsked).toHaveLength(2);
    run.usage = report(11, 21);
    run.push(sdk.result("r3"));
    await settle();
    await settle();
    expect(run.usageAsked).toHaveLength(2);
    expect(accountEvents().at(-1)!.limits.sevenDay?.utilization).toBe(20);
  });

  it("is read by the account probe, so the windows show before any turn", async () => {
    const pending = verb<AccountState>("account", {});
    await settle();
    lastRun().usage = report(5, 40);
    lastRun().initialize(SUBSCRIBER);
    await pending;
    await settle();
    const { limits } = await verb<AccountState>("account", {});
    expect(limits.sevenDay?.utilization).toBe(40);
    expect(limits.fiveHour?.utilization).toBe(5);
  });

  it("keeps a weekly Opus window apart from the plan's two, so it holds no waits", async () => {
    await verb("start", { projectId: "p1", prompt: "Hi" });
    lastRun().push(
      sdk.rateLimit({
        status: "rejected",
        rateLimitType: "seven_day_opus",
        resetsAt: 4_000_000_000,
      }),
    );
    await settle();
    const { limits } = accountEvents().at(-1)!;
    expect(limits.fiveHour).toBeNull();
    expect(limits.sevenDay).toBeNull();
    expect(limits.scoped).toMatchObject([
      { key: "seven_day_opus", label: "Weekly Opus", status: "rejected" },
    ]);
    // What the waits read (rooms, the lead, schedules): only windows with a status.
    const held = Object.values(limits).filter(
      (w) => (w as { status?: string } | null)?.status === "rejected",
    );
    expect(held).toEqual([]);
  });

  it("dates each window by its own report, and pushes the provider with it", async () => {
    await verb("start", { projectId: "p1", prompt: "Hi" });
    lastRun().push(
      sdk.rateLimit({ status: "allowed", rateLimitType: "five_hour", utilization: 0.1 }),
    );
    await settle();
    const first = accountEvents().at(-1)!.limits.fiveHour!.readAt!;
    await new Promise((r) => setTimeout(r, 5));
    lastRun().push(
      sdk.rateLimit({ status: "allowed", rateLimitType: "seven_day", utilization: 0.5 }),
    );
    await settle();
    const { limits } = accountEvents().at(-1)!;
    expect(limits.fiveHour!.readAt).toBe(first);
    expect(Date.parse(limits.sevenDay!.readAt!)).toBeGreaterThan(Date.parse(first));
    const pushed = events
      .filter((e) => e.type === "sessions.providerUpserted")
      .at(-1) as unknown as {
      provider: { limits: AccountState["limits"] };
    };
    expect(pushed.provider.limits.sevenDay?.utilization).toBe(50);
  });

  it("sends nothing for a repeat of the same reading", async () => {
    await verb("start", { projectId: "p1", prompt: "Hi" });
    const event = sdk.rateLimit({
      status: "allowed",
      rateLimitType: "five_hour",
      utilization: 0.2,
    });
    lastRun().push(event);
    await settle();
    const sent = events.length;
    lastRun().push(event);
    await settle();
    expect(events.slice(sent).filter((e) => e.type.startsWith("sessions.provider"))).toEqual([]);
    expect(events.slice(sent).filter((e) => e.type === "sessions.account")).toEqual([]);
  });

  it("reads a window past its reset as reset, without its old figure", async () => {
    await verb("start", { projectId: "p1", prompt: "Hi" });
    lastRun().push(
      sdk.rateLimit({
        status: "rejected",
        rateLimitType: "five_hour",
        utilization: 1,
        resetsAt: Math.floor(Date.now() / 1000) - 60,
      }),
    );
    await settle();
    const { providers } = await verb<{ providers: { limits: AccountState["limits"] }[] }>(
      "providers",
      {},
    );
    expect(providers[0]!.limits.fiveHour).toMatchObject({
      utilization: null,
      status: "allowed",
      reset: true,
      readAt: expect.any(String),
    });
  });

  it("shows a hit limit in the session once, with its reset time", async () => {
    const { session } = await verb<{ session: SessionSummary }>("start", {
      projectId: "p1",
      prompt: "Hi",
    });
    const rejected = sdk.rateLimit({
      status: "rejected",
      rateLimitType: "five_hour",
      resetsAt: 1_800_000_000,
    });
    lastRun().push(rejected);
    lastRun().push(rejected);
    await settle();
    const { items } = await verb<{ items: ChatItem[] }>("transcript", { id: session.id });
    const notices = items.filter((i) => i.kind === "system");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      text: expect.stringMatching(/^Usage limit reached: your plan's five-hour limit .* resets /),
    });
  });
});
