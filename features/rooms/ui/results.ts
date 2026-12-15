// What the room produced (docs/specs/room-one-chat.md 5.1), read from its log:
// the members' titled reports (a message with a heading, however short: a ready
// verdict is a line or two) and the pages any message links. Pure.

import { parseMention } from "@dev-hub/core/client";
import { LEAD, MAIN_LEAD, USER, type Message, type Room } from "../contract.ts";
import { headingOf } from "../summary.ts";
import { marksOf, proseLines } from "./thread.ts";

type Said = { seq: number; from: string; createdAt: string };
export type Result =
  | (Said & { kind: "report"; title: string; verdict: "ready" | "not ready" | null })
  /** A page, where it was linked last. */
  | (Said & { kind: "page"; page: string });

/** A link's target, whatever its words (a page's title may hold brackets). */
const PAGE_LINK = /\]\((devhub:page\/[^)\s]+)/g;

/** Text without its code spans: a run of backticks to the next run as long. */
function withoutCode(text: string): string {
  const runs = [...text.matchAll(/`+/g)];
  // For each run, the next one of its length.
  const closing = new Map<number, number>();
  const closes = runs.map(() => -1);
  for (let i = runs.length - 1; i >= 0; i--) {
    const { length } = runs[i]![0];
    closes[i] = closing.get(length) ?? -1;
    closing.set(length, i);
  }
  let out = "";
  let at = 0;
  for (let i = 0; i < runs.length; i++) {
    const close = closes[i]!;
    if (close < 0) continue;
    out += text.slice(at, runs[i]!.index);
    at = runs[close]!.index + runs[close]![0].length;
    i = close;
  }
  return out + text.slice(at);
}

/** The room's results, newest first. */
export function resultsOf(log: readonly Message[], room: Pick<Room, "members">): Result[] {
  const members = new Set(room.members.map((m) => m.name).filter((name) => name !== LEAD));
  const results: Result[] = [];
  const pages = new Set<string>();
  for (const message of log.toReversed()) {
    if (message.change) continue;
    const { seq, from, text, createdAt } = message;
    const said = { seq, from, createdAt };
    if (text.includes("devhub:page/")) {
      for (const [, href = ""] of withoutCode(proseLines(text).join("\n")).matchAll(PAGE_LINK)) {
        const page = parseMention(href)?.target;
        if (!page || pages.has(page)) continue;
        pages.add(page);
        results.push({ ...said, kind: "page", page });
      }
    }
    if (!members.has(from) || from === USER || from === MAIN_LEAD) continue;
    const title = headingOf(text);
    if (title) {
      results.push({ ...said, kind: "report", title, verdict: marksOf(message).verdict ?? null });
    }
  }
  return results;
}
