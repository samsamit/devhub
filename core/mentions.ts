// Live mentions (docs/specs/mentions.md, ADR 0004): the link form agents write
// to name something dev-hub knows, `devhub:<kind>/<target>`, and the pure
// recognition the browser runs over a chat's plain text. Core owns the form
// and the sentence agents read about it; features own the kinds (their
// `mentions` in `defineFeatureUi`). Shared by the server and the browser.

export const MENTION_SCHEME = "devhub:";

/** A mention: its kind (`ticket`), its target (`T-12`) and optional params (`project`). */
export type MentionRef = { kind: string; target: string; params: Record<string, string> };

const KIND = /^[a-z][a-z0-9-]*$/;

const decode = (text: string): string | null => {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
};

/**
 * Reads a `devhub:` link, or null for any other URL. The target is everything
 * after the first `/` up to a `?`, percent-decoded; the query gives params.
 */
export function parseMention(href: string): MentionRef | null {
  if (!href.toLowerCase().startsWith(MENTION_SCHEME)) return null;
  const rest = href.slice(MENTION_SCHEME.length);
  const slash = rest.indexOf("/");
  if (slash <= 0) return null;
  const kind = rest.slice(0, slash).toLowerCase();
  if (!KIND.test(kind)) return null;
  const tail = rest.slice(slash + 1);
  const q = tail.indexOf("?");
  const target = decode(q < 0 ? tail : tail.slice(0, q));
  if (!target) return null;
  const params: Record<string, string> = {};
  if (q >= 0) {
    for (const pair of tail.slice(q + 1).split("&")) {
      if (!pair) continue;
      const eq = pair.indexOf("=");
      const key = decode(eq < 0 ? pair : pair.slice(0, eq));
      const value = decode(eq < 0 ? "" : pair.slice(eq + 1).replace(/\+/g, " "));
      if (key && value !== null) params[key] = value;
    }
  }
  return { kind, target, params };
}

/** Writes a mention as a `devhub:` link; `/`, `:` and `~` stay readable in the target. */
export function formatMention(kind: string, target: string, params: Record<string, string> = {}) {
  const encoded = encodeURIComponent(target).replace(/%2F/gi, "/").replace(/%3A/gi, ":");
  const query = Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
  return `${MENTION_SCHEME}${kind}/${encoded}${query ? `?${query}` : ""}`;
}

/** Lines cited in a file: 1-based and inclusive; one line has `from === to`. */
export type LineRange = { from: number; to: number };

const MAX_LINE = 1_000_000;
// `:42`, `:42:7` (column ignored), `:L10`, `:10-24` (a hyphen or an en dash), `:L10-L24`; or `#L10`, `#L10-L24`.
const COLON_RANGE = /:L?(\d+)(?:[-–]L?(\d+)|:\d+)?$/;
// A base that itself ends in `:N` makes the suffix ambiguous (`a.ts:1:2:3`): no range.
const NUMBERED_BASE = /:L?\d+$/;
const HASH_RANGE = /#L(\d+)(?:[-–]L?(\d+))?$/;

/**
 * Reads the line range a target ends in and returns what is before it. A
 * suffix with a number under 1 or over a million is dropped without a range;
 * any other `#` stays in the base. Pure: the server and the browser share it.
 */
export function splitLineRange(target: string): { base: string; range?: LineRange } {
  const m = COLON_RANGE.exec(target) ?? HASH_RANGE.exec(target);
  if (!m) return { base: target };
  const base = target.slice(0, m.index);
  if (NUMBERED_BASE.test(base)) return { base: target };
  const a = Number(m[1]);
  const b = m[2] === undefined ? a : Number(m[2]);
  if (!base || [a, b].some((n) => !Number.isInteger(n) || n < 1 || n > MAX_LINE)) return { base };
  return { base, range: { from: Math.min(a, b), to: Math.max(a, b) } };
}

/** `base:L10-L24`, or `base:L10` for one line; the form agents are told to write. */
export function formatLineRange(base: string, range?: LineRange): string {
  if (!range) return base;
  return range.from === range.to ? `${base}:L${range.from}` : `${base}:L${range.from}-L${range.to}`;
}

/** What a chat tells a kind's `find` about where the text is: its project, when it has one. */
export type MentionScope = { project?: string };

/** One mention found in plain text: where it is and what it names. */
export type MentionMatch = {
  index: number;
  length: number;
  target: string;
  params?: Record<string, string>;
};

/** A kind's recogniser: every place in `text` it names something (best-effort, D: spec 2). */
export type MentionFinder = (text: string, scope: MentionScope) => MentionMatch[];

/** A found mention with its kind. */
export type FoundMention = MentionMatch & { kind: string };

/**
 * Every kind's matches in `text`, without overlaps: the earliest wins, then
 * the longest, then the kind listed first.
 */
export function findMentions(
  text: string,
  finders: readonly { kind: string; find: MentionFinder }[],
  scope: MentionScope = {},
): FoundMention[] {
  const all: (FoundMention & { rank: number })[] = [];
  finders.forEach(({ kind, find }, rank) => {
    for (const match of find(text, scope)) {
      if (match.length > 0 && match.index >= 0 && match.index + match.length <= text.length) {
        all.push({ ...match, kind, rank });
      }
    }
  });
  all.sort((a, b) => a.index - b.index || b.length - a.length || a.rank - b.rank);
  const kept: FoundMention[] = [];
  let end = 0;
  for (const { rank: _rank, ...match } of all) {
    if (match.index < end) continue;
    kept.push(match);
    end = match.index + match.length;
  }
  return kept;
}

/** Every match of a global regular expression, with the target its function reads. */
export function matchAll(
  text: string,
  pattern: RegExp,
  read: (m: RegExpExecArray) => { target: string; offset?: number; length?: number } | null,
): MentionMatch[] {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  const re = new RegExp(pattern.source, flags);
  const out: MentionMatch[] = [];
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[0] === "") {
      re.lastIndex += 1;
      continue;
    }
    const got = read(m);
    if (!got) continue;
    const index = m.index + (got.offset ?? 0);
    out.push({ index, length: got.length ?? m[0].length - (got.offset ?? 0), target: got.target });
  }
  return out;
}

/**
 * What agents read about mentions: every dev-hub session's `devhub` tools
 * carry it (the lead's and roles' included).
 */
export const MENTION_GUIDE =
  "In your replies, mark what dev-hub knows as a mention link and the user gets a live chip " +
  "with a summary and a click that opens it: [T-12](devhub:ticket/T-12), " +
  "[the plan](devhub:page/<page id>), [the review](devhub:session/<session id>), " +
  "[invoices.ts:42](devhub:file/src/routes/invoices.ts:42) (a file in this project; " +
  ":L10-L24 cites lines; add ?project=<project name> for another), [shots](devhub:path//tmp/t12-shots) " +
  "(any absolute path on this machine), [Settings → Projects](devhub:settings/Projects) and " +
  "[it waits for you](devhub:request/<session id>), " +
  "[#12 a.ts:10-24](devhub:pr/12/src/a.ts:L10-L24?commit=<sha>) (lines of PR #12 at the commit " +
  "you read: pulls.fileAt's commit or headOid; add &side=base for old lines). Plain ticket keys, PR numbers in a project's chat (PR #12) " +
  "and absolute paths are recognised too, except in code blocks.";
