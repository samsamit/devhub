// Token use and estimated cost per session (T-102). Pure: the host feeds it
// each result's per-model running totals and each main-loop API call's usage,
// stores the state it returns, and the `sessions.tokenUse` verb reads it.
//
// Totals: a result's `modelUsage` is cumulative within a run (one query()
// call), so the latest replaces the run's figures. The host marks where a run
// begins (`startRun`). A resumed run continues from the totals its transcript
// saved, so its first result replaces the last run's; one whose first result
// is clearly smaller began from zero (no saved totals), and the run before it
// is folded into `done`. Within a run only `/clear` lowers the total: that
// folds too. Nothing is counted twice; a fresh run whose first result already
// exceeds the last run's whole total is the one case read as a continuation.
//
// Cost by kind: Claude Code's own costUSD per model is the total; it is split
// over the kinds by list-price ratios, so dev-hub keeps no price list and the
// total stays Claude Code's estimate.

import { z } from "zod";

const ModelTotals = z.object({
  input: z.number(),
  output: z.number(),
  cacheRead: z.number(),
  /** Every cache write; write1h and write5m are parts of it. */
  cacheWrite: z.number(),
  write1h: z.number(),
  write5m: z.number(),
  costUsd: z.number(),
  /** The model id Claude Code priced it as, when it said. */
  canonical: z.string().optional(),
});
/** One model's running totals, as a result's `modelUsage` reports them. */
export type ModelTotals = z.infer<typeof ModelTotals>;

/** The stored state; a field this version doesn't know is dropped, a newer version reads as late. */
const TokenState = z.object({
  v: z.literal(1).default(1),
  /** Earlier runs, folded. */
  done: z.record(z.string(), ModelTotals).default({}),
  /** The current run's latest totals. */
  run: z.record(z.string(), ModelTotals).default({}),
  /** The next result is a new run's first (the host started a query). */
  fresh: z.boolean().default(false),
  /** Context tokens at the session's first API call; null until then or when not seen. */
  firstCall: z.number().nullable().default(null),
  /**
   * Counting began after the session's first call, or its first call carried
   * history from elsewhere (an adopted session, a forked subagent): no first call.
   */
  late: z.boolean().default(false),
  /** The last main-loop call: its message id, when it ended (ms), its context and cache life. */
  last: z
    .object({ id: z.string(), at: z.number(), context: z.number(), ttlMs: z.number() })
    .nullable()
    .default(null),
  /** Rewrites after an expired cache, per model: their tokens, and those written for 1h. */
  expired: z
    .record(z.string(), z.object({ count: z.number(), tokens: z.number(), write1h: z.number() }))
    .default({}),
});
export type TokenState = z.infer<typeof TokenState>;

/** A main-loop API call's usage, from an assistant message. */
export type CallUsage = {
  /** The API message id: one call streams several assistant messages. */
  id: string;
  model: string;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  write1h: number;
  write5m: number;
};

/** The SDK's `ModelUsage` fields read here. */
export type SdkModelUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
  cacheCreationEphemeral1hInputTokens?: number;
  cacheCreationEphemeral5mInputTokens?: number;
  costUSD: number;
  canonicalModel?: string;
};

const HOUR = 60 * 60 * 1000;
const FIVE_MINUTES = 5 * 60 * 1000;
/** A call that wrote back more than this share of the previous context rewrote it. */
const REWRITE_SHARE = 0.3;
/** A new run's first total under this share of the last run's began from zero. */
const CONTINUED_SHARE = 0.9;

/** A session that starts counting now; `late` when its first call can't be its own. */
export const newTokenState = (late: boolean): TokenState => TokenState.parse({ late });

/** A query starts: its first result begins a run. */
export const startRun = (state: TokenState): TokenState => ({ ...state, fresh: true });

const totalsOf = (u: SdkModelUsage): ModelTotals => ({
  input: u.inputTokens,
  output: u.outputTokens,
  cacheRead: u.cacheReadInputTokens,
  cacheWrite: u.cacheCreationInputTokens,
  write1h: u.cacheCreationEphemeral1hInputTokens ?? 0,
  write5m: u.cacheCreationEphemeral5mInputTokens ?? 0,
  costUsd: u.costUSD,
  ...(u.canonicalModel ? { canonical: u.canonicalModel } : {}),
});

const KEYS = [
  "input",
  "output",
  "cacheRead",
  "cacheWrite",
  "write1h",
  "write5m",
  "costUsd",
] as const;

const add = (a: ModelTotals | undefined, b: ModelTotals): ModelTotals =>
  a ? { ...b, ...Object.fromEntries(KEYS.map((k) => [k, a[k] + b[k]])) } : b;

function merge(a: Record<string, ModelTotals>, b: Record<string, ModelTotals>) {
  const out = { ...a };
  for (const [model, t] of Object.entries(b)) out[model] = add(out[model], t);
  return out;
}

const costOf = (models: Record<string, ModelTotals>) =>
  Object.values(models).reduce((sum, t) => sum + t.costUsd, 0);

/**
 * A result's running totals. Null when nothing changes: a zeroed result (a
 * crash or start-up failure carries no figures) or the same totals again.
 */
export function noteResult(
  state: TokenState,
  modelUsage: Record<string, SdkModelUsage> | undefined,
): TokenState | null {
  const next = Object.fromEntries(
    Object.entries(modelUsage ?? {}).map(([model, u]) => [model, totalsOf(u)]),
  );
  const empty = Object.values(next).every((t) => KEYS.every((k) => t[k] === 0));
  if (empty) return null;
  if (!state.fresh && JSON.stringify(next) === JSON.stringify(state.run)) return null;
  const was = costOf(state.run);
  const now = costOf(next);
  const restarted = state.fresh ? now < CONTINUED_SHARE * was : now < was;
  return restarted
    ? { ...state, fresh: false, done: merge(state.done, state.run), run: next }
    : { ...state, fresh: false, run: next };
}

/**
 * A main-loop API call, at `at` (ms). Its first assistant message counts the
 * call: the first call's context, and a rewrite when the cache had expired
 * since the last call. A later message of a call already counted only moves
 * its end time.
 */
export function noteCall(state: TokenState, call: CallUsage, at: number): TokenState {
  if (state.last?.id === call.id) return { ...state, last: { ...state.last, at } };
  const context = call.input + call.cacheRead + call.cacheWrite;
  // The cache lives as long as its shortest writes; a call that wrote nothing keeps the last one's.
  const ttlMs =
    call.write5m > 0 ? FIVE_MINUTES : call.write1h > 0 ? HOUR : (state.last?.ttlMs ?? HOUR);
  const last = { id: call.id, at, context, ttlMs };
  const prev = state.last;
  if (!prev) {
    return {
      ...state,
      firstCall: state.late || state.firstCall !== null ? state.firstCall : context,
      last,
    };
  }
  const rewritten = Math.max(0, Math.min(prev.context, context) - call.cacheRead);
  const expired = at - prev.at >= prev.ttlMs && rewritten > REWRITE_SHARE * prev.context;
  if (!expired) return { ...state, last };
  const old = state.expired[call.model] ?? { count: 0, tokens: 0, write1h: 0 };
  // Priced at the rate its own writes were made at.
  const write1h =
    call.cacheWrite > 0 ? Math.round((rewritten * call.write1h) / call.cacheWrite) : 0;
  return {
    ...state,
    last,
    expired: {
      ...state.expired,
      [call.model]: {
        count: old.count + 1,
        tokens: old.tokens + rewritten,
        write1h: old.write1h + write1h,
      },
    },
  };
}

/** A cache read's price against an input token: 0.05× on the 5.5 models, 0.1× before. */
const readRatio = (model: string) => (/-5-5\b/.test(model) ? 0.05 : 0.1);
const OUTPUT = 5;
const WRITE_1H = 2;
const WRITE_5M = 1.25;

const Part = z.object({
  tokens: z.number().describe("Tokens."),
  costUsd: z.number().describe("Estimated cost in USD at list price."),
});

export const TokenUse = z.object({
  costUsd: z
    .number()
    .describe(
      "Estimated cost in USD at list price, as Claude Code reports it; on a subscription it " +
        "shows proportions, not a bill.",
    ),
  kinds: z
    .object({
      input: Part.describe("Uncached input."),
      output: Part.describe("Output, thinking included."),
      cacheRead: Part.describe("Cache reads: the history read again each call."),
      cacheWrite: Part.describe("Cache writes."),
    })
    .describe("Tokens and cost by kind; compaction and subagents included."),
  firstCallTokens: z
    .number()
    .nullable()
    .describe(
      "Context tokens at the session's first API call (its starting size: prompt, tools and " +
        "first message); null when not known (it began before dev-hub counted, or carried " +
        "history from elsewhere).",
    ),
  expiredRewrites: z
    .object({
      count: z.number().describe("How many calls."),
      tokens: z.number().describe("Tokens they wrote again."),
      costUsd: z.number().describe("Their estimated cost in USD at the cache-write rate."),
    })
    .describe(
      "Calls that wrote the context to the cache again because it expired while the session " +
        "was idle (part of cacheWrite).",
    ),
});
export type TokenUse = z.infer<typeof TokenUse>;

/** What one token-weight costs: cost over list-price weight, per model or overall. */
function unitOf(t: ModelTotals, model: string) {
  const w5m = t.cacheWrite - t.write1h; // Unknown life is priced at the 5-minute rate, as Claude Code does.
  const read = readRatio(t.canonical ?? model);
  const weight =
    t.input + OUTPUT * t.output + read * t.cacheRead + WRITE_1H * t.write1h + WRITE_5M * w5m;
  return { unit: weight > 0 ? t.costUsd / weight : 0, read, w5m, weight };
}

/** The state's figures: totals and cost by kind, first call and expired rewrites. */
export function tokenUseOf(state: TokenState): TokenUse {
  const models = merge(state.done, state.run);
  const use: TokenUse = {
    costUsd: 0,
    kinds: {
      input: { tokens: 0, costUsd: 0 },
      output: { tokens: 0, costUsd: 0 },
      cacheRead: { tokens: 0, costUsd: 0 },
      cacheWrite: { tokens: 0, costUsd: 0 },
    },
    firstCallTokens: state.firstCall,
    expiredRewrites: { count: 0, tokens: 0, costUsd: 0 },
  };
  let weights = 0;
  const units = new Map<string, number>();
  for (const [model, t] of Object.entries(models)) {
    const { unit, read, w5m, weight } = unitOf(t, model);
    units.set(model, unit);
    weights += weight;
    const parts = {
      input: [t.input, t.input * unit],
      output: [t.output, OUTPUT * t.output * unit],
      cacheRead: [t.cacheRead, read * t.cacheRead * unit],
      cacheWrite: [t.cacheWrite, (WRITE_1H * t.write1h + WRITE_5M * w5m) * unit],
    } as const;
    for (const [kind, [tokens, cost]] of Object.entries(parts)) {
      const part = use.kinds[kind as keyof TokenUse["kinds"]];
      part.tokens += tokens;
      part.costUsd += cost;
    }
    use.costUsd += t.costUsd;
  }
  // A rewrite's model may be named otherwise in the totals (an alias): the session's average then.
  const overall = weights > 0 ? use.costUsd / weights : 0;
  for (const [model, rw] of Object.entries(state.expired)) {
    use.expiredRewrites.count += rw.count;
    use.expiredRewrites.tokens += rw.tokens;
    use.expiredRewrites.costUsd +=
      (WRITE_1H * rw.write1h + WRITE_5M * (rw.tokens - rw.write1h)) * (units.get(model) ?? overall);
  }
  return use;
}

/** The estimated cost so far, for the session's summary. */
export const tokenCostOf = (state: TokenState) => costOf(merge(state.done, state.run));

/** A stored state; one this dev-hub can't read (a newer one wrote it) reads as a late start. */
export function parseTokenState(json: string | null): TokenState | null {
  if (json === null) return null;
  try {
    return TokenState.safeParse(JSON.parse(json)).data ?? newTokenState(true);
  } catch {
    return newTokenState(true);
  }
}
