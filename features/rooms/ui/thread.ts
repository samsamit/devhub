// How a room's log reads (docs/specs/room-view.md 2, 5): which message
// answers which, threads in the order they were last active, the filters and
// the marks (verdicts, blockers, for you or the lead, failed deliveries).
// Pure, so the view and its tests share it.

import { ALL, LEAD, USER, type Message } from "../contract.ts";

type Msg = Pick<Message, "seq" | "from" | "to" | "replyTo" | "recipients">;

/**
 * Each answering message's parent seq: its replyTo when it names an earlier
 * message; else, for a message from X to Y, Y's latest earlier message to X
 * (or to all) that nothing answered yet.
 */
export function parentsOf(log: readonly Msg[]): Map<number, number> {
  const parents = new Map<number, number>();
  const answered = new Set<number>();
  const seen = new Set<number>();
  for (const [index, msg] of log.entries()) {
    let parent: number | undefined;
    if (msg.replyTo != null && seen.has(msg.replyTo)) parent = msg.replyTo;
    else if (msg.replyTo == null && msg.to !== ALL) {
      for (let i = index - 1; i >= 0; i--) {
        const earlier = log[i]!;
        if (earlier.from !== msg.to) continue;
        if (earlier.to !== msg.from && earlier.to !== ALL) continue;
        if (!answered.has(earlier.seq)) parent = earlier.seq;
        break;
      }
    }
    if (parent !== undefined) {
      parents.set(msg.seq, parent);
      answered.add(parent);
    }
    seen.add(msg.seq);
  }
  return parents;
}

export type Layout = "threads" | "timeline";

export type Row = {
  seq: number;
  /** 0: a thread's root (or every message in the timeline); 1: a reply under it. */
  depth: 0 | 1;
};

/**
 * The rows the log shows. Threads: each root followed by its replies in seq
 * order, threads ordered by their latest message, so the newest is always at
 * the end. With `keep`, only threads (or, in the timeline, messages) it keeps.
 */
export function threadRows<T extends Msg>(
  log: readonly T[],
  layout: Layout,
  keep?: (message: T) => boolean,
): Row[] {
  if (layout === "timeline") {
    return log.filter((x) => !keep || keep(x)).map((x) => ({ seq: x.seq, depth: 0 }));
  }
  const parents = parentsOf(log);
  const rootOf = (seq: number): number => {
    let at = seq;
    for (let p = parents.get(at); p !== undefined; p = parents.get(at)) at = p;
    return at;
  };
  const threads = new Map<number, T[]>();
  for (const msg of log) {
    const root = rootOf(msg.seq);
    const thread = threads.get(root);
    if (thread) thread.push(msg);
    else threads.set(root, [msg]);
  }
  return [...threads.values()]
    .filter((thread) => !keep || thread.some(keep))
    .toSorted((a, b) => a.at(-1)!.seq - b.at(-1)!.seq)
    .flatMap((thread) => thread.map((x, i) => ({ seq: x.seq, depth: i === 0 ? 0 : 1 }) as Row));
}

export type Filter =
  | { kind: "everyone" }
  | { kind: "member"; name: string }
  | { kind: "to"; name: typeof LEAD };

/** Whether a message passes the filter: from or to the member, or addressed to the lead. */
export function matches(msg: Msg, filter: Filter): boolean {
  switch (filter.kind) {
    case "everyone":
      return true;
    case "member":
      return msg.from === filter.name || msg.to === filter.name || filter.name in msg.recipients;
    case "to":
      return msg.to === LEAD || (msg.to === ALL && LEAD in msg.recipients);
  }
}

export type Marks = {
  /** Addressed to the lead or the person; null otherwise. */
  to: typeof LEAD | typeof USER | null;
  verdict: "ready" | "not ready" | null;
  blocker: boolean;
  /** A recipient's delivery failed. */
  failed: boolean;
};

/** A verdict's words: negated or "changes" first, else the ready ones. */
const NOT_READY =
  /\b(?:not(?: yet)?|isn't|is not|aren't)\s+(?:ready|approved)\b|\b(?:changes requested|needs? changes|rejected|request changes)\b/i;
const READY = /\b(ready|approved|lgtm)\b/i;
/** A line that says it is the verdict: "Verdict: …", "## Verdict", "**Verdict**". */
const VERDICT_LINE = /^\s*(?:#{1,6}\s*)?[*_]*\s*verdict\b/i;
/** A line that opens with a verdict word: "LGTM, one nit", "Approved with suggestions." */
const VERDICT_START =
  /^\s*[*_]*\s*(not ready|ready(?! ?\?)|approved|lgtm|changes requested|needs changes)\b/i;
/** A blocker named, unless the line says there is none. */
const BLOCKER = /\b(blockers?|blocked)\b/i;
const NO_BLOCKER =
  /\b(?:no|not|none|zero|without)\s+(?:\w+\s+)?(?:blockers?|blocked)\b|\bblockers?\W*\s*(?:none|no|0)\b/i;

/** The prose lines of a message: code blocks left out. */
export function proseLines(text: string): string[] {
  const out: string[] = [];
  let code = false;
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) code = !code;
    else if (!code) out.push(line);
  }
  return out;
}

/** The verdict a line gives, if it gives one. */
function verdictIn(line: string): Marks["verdict"] {
  if (NOT_READY.test(line)) return "not ready";
  return READY.test(line) ? "ready" : null;
}

export function marksOf(msg: Msg & { text: string }): Marks {
  const lines = proseLines(msg.text).filter((line) => line.trim() !== "");
  let verdict: Marks["verdict"] = null;
  for (const [i, line] of lines.entries()) {
    if (VERDICT_LINE.test(line)) {
      // "## Verdict" on its own line: the verdict is the next line.
      verdict = verdictIn(line) ?? (lines[i + 1] ? verdictIn(lines[i + 1]!) : null);
    } else if (VERDICT_START.test(line)) verdict = verdictIn(line);
    if (verdict) break;
  }
  return {
    to: msg.to === LEAD ? LEAD : msg.to === USER ? USER : null,
    verdict,
    blocker: lines.some((line) => BLOCKER.test(line) && !NO_BLOCKER.test(line)),
    failed: Object.values(msg.recipients).includes("not delivered"),
  };
}
