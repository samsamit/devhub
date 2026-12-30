import { describe, expect, it } from "vite-plus/test";
import {
  newTokenState,
  noteCall,
  noteResult,
  parseTokenState,
  startRun,
  tokenCostOf,
  tokenUseOf,
  type CallUsage,
  type SdkModelUsage,
  type TokenState,
} from "./token-use.ts";

const OPUS = "claude-opus-5-5";
const HOUR = 3_600_000;

const usage = (over: Partial<SdkModelUsage> = {}): SdkModelUsage => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
  cacheCreationEphemeral1hInputTokens: 0,
  cacheCreationEphemeral5mInputTokens: 0,
  costUSD: 0,
  ...over,
});

const result = (state: TokenState, over: Partial<SdkModelUsage>) =>
  noteResult(state, { [OPUS]: usage(over) }) ?? state;

const call = (id: string, over: Partial<CallUsage> = {}): CallUsage => ({
  id,
  model: OPUS,
  input: 0,
  cacheRead: 0,
  cacheWrite: 0,
  write1h: 0,
  write5m: 0,
  ...over,
});

describe("running totals", () => {
  it("keeps the latest within a run, folds one /clear started again", () => {
    let s = newTokenState(false);
    s = result(s, { outputTokens: 100, costUSD: 1 });
    s = result(s, { outputTokens: 300, costUSD: 3 }); // the same run, cumulative
    expect(tokenCostOf(s)).toBe(3);
    s = result(s, { outputTokens: 50, costUSD: 0.5 }); // /clear: from zero
    expect(tokenCostOf(s)).toBe(3.5);
  });

  it("at a new run, takes up saved totals, a little behind ones too, and folds a fresh start", () => {
    let s = result(newTokenState(false), { outputTokens: 300, costUSD: 3 });
    // A resume whose transcript saved slightly less than the last result: one run still.
    s = result(startRun(s), { outputTokens: 290, costUSD: 2.9 });
    expect(tokenCostOf(s)).toBe(2.9);
    s = result(s, { outputTokens: 400, costUSD: 4 });
    expect(tokenCostOf(s)).toBe(4);
    // A resume without saved totals starts from zero: the run before is kept.
    s = result(startRun(s), { outputTokens: 20, costUSD: 0.2 });
    expect(tokenCostOf(s)).toBe(4.2);
  });

  it("ignores a zeroed result and an unchanged one", () => {
    const s = result(newTokenState(false), { outputTokens: 10, costUSD: 1 });
    expect(noteResult(s, {})).toBeNull();
    expect(noteResult(s, { [OPUS]: usage() })).toBeNull();
    expect(noteResult(s, { [OPUS]: usage({ outputTokens: 10, costUSD: 1 }) })).toBeNull();
  });

  it("splits Claude Code's cost over the kinds by list-price ratios", () => {
    // Opus 5.5 at $4 in: 1M in $4, 1M out $20, 1M reads $0.20, 1M 1h writes $8.
    const s = result(newTokenState(false), {
      inputTokens: 1e6,
      outputTokens: 1e6,
      cacheReadInputTokens: 1e6,
      cacheCreationInputTokens: 1e6,
      cacheCreationEphemeral1hInputTokens: 1e6,
      costUSD: 32.2,
    });
    const { kinds, costUsd } = tokenUseOf(s);
    expect(costUsd).toBe(32.2);
    expect(kinds.input.costUsd).toBeCloseTo(4);
    expect(kinds.output.costUsd).toBeCloseTo(20);
    expect(kinds.cacheRead.costUsd).toBeCloseTo(0.2);
    expect(kinds.cacheWrite).toEqual({ tokens: 1e6, costUsd: expect.closeTo(8) });
  });
});

describe("calls", () => {
  it("records the first call's context, only for a session counted from its start", () => {
    const first = call("m1", { input: 3, cacheWrite: 40_000, write1h: 40_000 });
    expect(noteCall(newTokenState(false), first, 0).firstCall).toBe(40_003);
    expect(noteCall(newTokenState(true), first, 0).firstCall).toBeNull();
    // Later messages of the same call and later calls leave it.
    let s = noteCall(newTokenState(false), first, 0);
    s = noteCall(s, call("m1", { cacheWrite: 40_000 }), 10);
    s = noteCall(s, call("m2", { cacheRead: 40_000, cacheWrite: 500, write1h: 500 }), 20);
    expect(s.firstCall).toBe(40_003);
  });

  it("counts a rewrite after the cache expired, not one within its life", () => {
    let s = noteCall(
      newTokenState(false),
      call("m1", { cacheWrite: 200_000, write1h: 200_000 }),
      0,
    );
    s = noteCall(s, call("m1"), 60_000); // the call's last message: it ended here
    // 59 minutes later the cache is warm; a full rewrite then is not an expiry.
    const warm = noteCall(
      s,
      call("m2", { cacheWrite: 201_000, write1h: 201_000 }),
      60_000 + 59 * 60_000,
    );
    expect(warm.expired).toEqual({});
    // Past an hour: 200k written again, priced at the 1h write rate.
    s = noteCall(
      s,
      call("m2", { cacheRead: 5_000, cacheWrite: 196_000, write1h: 196_000 }),
      60_000 + HOUR,
    );
    expect(s.expired[OPUS]).toEqual({ count: 1, tokens: 195_000, write1h: 195_000 });
    s = result(s, {
      cacheCreationInputTokens: 1e6,
      cacheCreationEphemeral1hInputTokens: 1e6,
      costUSD: 8,
    });
    expect(tokenUseOf(s).expiredRewrites).toEqual({
      count: 1,
      tokens: 195_000,
      costUsd: expect.closeTo(1.56),
    });
  });

  it("leaves a call that mostly read its cache after the gap", () => {
    let s = noteCall(
      newTokenState(false),
      call("m1", { cacheWrite: 100_000, write1h: 100_000 }),
      0,
    );
    s = noteCall(
      s,
      call("m2", { cacheRead: 80_000, cacheWrite: 21_000, write1h: 21_000 }),
      2 * HOUR,
    );
    expect(s.expired).toEqual({});
  });

  it("uses a five-minute life when any writes were five-minute ones", () => {
    let s = noteCall(
      newTokenState(false),
      call("m1", { cacheWrite: 50_000, write1h: 40_000, write5m: 10_000 }),
      0,
    );
    s = noteCall(s, call("m2", { cacheWrite: 50_000, write5m: 50_000 }), 6 * 60_000);
    expect(s.expired[OPUS]?.count).toBe(1);
  });
});

it("reads a stored state, and a legacy row as a late start", () => {
  expect(parseTokenState(null)).toBeNull();
  expect(parseTokenState('{"late":true}')).toEqual(newTokenState(true));
  expect(parseTokenState("not json")?.late).toBe(true);
  expect(parseTokenState('{"v":2,"run":{}}')?.late).toBe(true);
});
