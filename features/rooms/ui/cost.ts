// A room's token use (T-102): its lead's and members' sessions added up, the
// removed members' included, from sessions.tokenUse. Pure; RoomCost.tsx shows it.

import { LEAD, type Room } from "../contract.ts";

/** sessions.tokenUse's answer, as rooms reads it (features can't import each other). */
export type TokenUse = {
  costUsd: number;
  kinds: Record<Kind, { tokens: number; costUsd: number }>;
  firstCallTokens: number | null;
  expiredRewrites: { count: number; tokens: number; costUsd: number };
};
export type Kind = "input" | "output" | "cacheRead" | "cacheWrite";

export const KINDS: readonly [Kind, string][] = [
  ["input", "Input"],
  ["output", "Output"],
  ["cacheRead", "Cache reads"],
  ["cacheWrite", "Cache writes"],
];

/** One member's part: null when its session's use couldn't be read. */
export type MemberUse = { name: string; removed: boolean; use: TokenUse | null };

/** The members with a session, the lead first, then in the order they joined. */
export const costedMembers = (room: Room) =>
  room.members
    .filter((m): m is typeof m & { sessionId: string } => m.sessionId !== null)
    .toSorted((a, b) => Number(b.name === LEAD) - Number(a.name === LEAD));

/** The members' use added up; a room has no one first call. */
export function roomTotal(members: readonly MemberUse[]): TokenUse {
  const total: TokenUse = {
    costUsd: 0,
    kinds: {
      input: { tokens: 0, costUsd: 0 },
      output: { tokens: 0, costUsd: 0 },
      cacheRead: { tokens: 0, costUsd: 0 },
      cacheWrite: { tokens: 0, costUsd: 0 },
    },
    firstCallTokens: null,
    expiredRewrites: { count: 0, tokens: 0, costUsd: 0 },
  };
  for (const { use } of members) {
    if (!use) continue;
    total.costUsd += use.costUsd;
    for (const [kind] of KINDS) {
      total.kinds[kind].tokens += use.kinds[kind].tokens;
      total.kinds[kind].costUsd += use.kinds[kind].costUsd;
    }
    total.expiredRewrites.count += use.expiredRewrites.count;
    total.expiredRewrites.tokens += use.expiredRewrites.tokens;
    total.expiredRewrites.costUsd += use.expiredRewrites.costUsd;
  }
  return total;
}

/** Every token, all kinds together. */
export const totalTokens = (use: TokenUse) =>
  KINDS.reduce((sum, [kind]) => sum + use.kinds[kind].tokens, 0);

/** A cost as shown: cents under $100, whole dollars above, "<$0.01" for a trace. */
export function formatUsd(usd: number): string {
  if (usd > 0 && usd < 0.005) return "<$0.01";
  return usd >= 100 ? `$${Math.round(usd)}` : `$${usd.toFixed(2)}`;
}

/** Tokens as shown: 950, 41k, 1.2M. */
export function formatTokens(tokens: number): string {
  const trim = (n: number) => (n >= 100 ? String(Math.round(n)) : String(Math.round(n * 10) / 10));
  if (tokens >= 1_000_000) return `${trim(tokens / 1_000_000)}M`;
  if (tokens >= 1000) return `${trim(tokens / 1000)}k`;
  return String(tokens);
}
