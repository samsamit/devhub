// Reading a page in parts (T-119, docs/specs/pages.md 3.1): its outline, one
// section or range of its HTML (or that part's text), and where a text is in
// it. An agent's tool output can't hold a long page whole. Pure: offsets are
// characters of the HTML as stored, so a part's HTML is what pages.update's
// edits find.

import {
  FIND_CONTEXT,
  FIND_MAX,
  OUTLINE_CHARS,
  READ_MAX,
  type Match,
  type Outline,
  type OutlineEntry,
  type Part,
} from "./contract.ts";
import { findSections, rangeText, type Section } from "./sections.ts";

/** The innermost section holding character `at`: sections nest, a later one inside an earlier. */
function sectionAt(sections: readonly Section[], at: number): Section | undefined {
  return sections.findLast((s) => s.start <= at && at < s.end);
}

/** The innermost section before the `i`th that holds it whole. */
function containerOf(sections: readonly Section[], i: number): Section | undefined {
  const { start, end } = sections[i]!;
  for (let k = i - 1; k >= 0; k--) {
    const s = sections[k]!;
    if (s.start <= start && end <= s.end) return s;
  }
  return undefined;
}

const entrySize = (entry: OutlineEntry) => JSON.stringify(entry).length + 1;

/**
 * The sections that start between `from` and `to` (default: the whole page)
 * with their places in the HTML, kept to OUTLINE_CHARS of JSON: past that the
 * nested ones go first, then the last ones, `next` saying where to read on.
 */
export function outlineOf(html: string, range: { from?: number; to?: number } = {}): Outline {
  const from = range.from ?? 0;
  const to = range.to ?? html.length;
  const all = findSections(html);
  const entries: OutlineEntry[] = [];
  all.forEach((s, i) => {
    if (s.start < from || s.start >= to) return;
    const parent = containerOf(all, i);
    entries.push({
      anchor: s.anchor,
      kind: s.kind,
      title: s.title,
      from: s.start,
      to: s.end,
      chars: s.end - s.start,
      ...(parent && { in: parent.anchor }),
    });
  });
  const total = (list: OutlineEntry[]) => list.reduce((n, e) => n + entrySize(e), 0);
  let listed = entries;
  if (total(listed) > OUTLINE_CHARS) listed = listed.filter((e) => e.in === undefined);
  let next: number | undefined;
  if (total(listed) > OUTLINE_CHARS) {
    let used = 0;
    const kept = listed.findIndex((e) => (used += entrySize(e)) > OUTLINE_CHARS);
    next = listed[kept]!.from;
    listed = listed.slice(0, kept);
  }
  const more = entries.length - listed.length;
  return {
    sections: listed,
    ...(more > 0 && { more }),
    ...(next !== undefined && { next }),
  };
}

/**
 * Where a read of `from` to `to` stops when it is longer than `limit`: at the
 * last tag's start in the read's second half, so a tag isn't cut, else at the
 * limit.
 */
function cut(html: string, from: number, to: number, limit: number): number {
  if (to - from <= limit) return to;
  const lt = html.lastIndexOf("<", from + limit);
  return lt > from + limit / 2 ? lt : from + limit;
}

export type PartAsked = { section?: string; from?: number; to?: number; text?: boolean };

/**
 * A section by its anchor, or the characters `from` to `to` (each clamped to
 * the page; `to` left out runs to its end), as HTML or text; a part longer
 * than READ_MAX (its text, with `text`) is cut, with `next` where the rest starts. Null for an anchor
 * the page doesn't have.
 */
export function partOf(html: string, asked: PartAsked): Part | null {
  let from: number;
  let end: number;
  if (asked.section !== undefined) {
    const section = findSections(html).find((s) => s.anchor === asked.section);
    if (!section) return null;
    from = section.start;
    end = section.end;
  } else {
    from = Math.min(Math.max(0, asked.from ?? 0), html.length);
    end = Math.min(Math.max(from, asked.to ?? html.length), html.length);
  }
  const text = asked.text === true;
  let to = cut(html, from, end, READ_MAX);
  let content = html.slice(from, to);
  if (text) {
    // Text is shorter than its HTML: take up to four reads' worth of HTML,
    // less while its text is still longer than one read (never below one read of HTML).
    let limit = 4 * READ_MAX;
    for (;;) {
      to = cut(html, from, end, limit);
      content = rangeText(html, from, to);
      if (content.length <= READ_MAX || limit === READ_MAX) break;
      limit = Math.max(READ_MAX, Math.floor(((limit * READ_MAX) / content.length) * 0.9));
    }
  }
  return {
    ...(asked.section !== undefined && { section: asked.section }),
    from,
    to,
    text,
    content,
    ...(to < end && { next: to, end }),
  };
}

/** Where `query` is in the HTML, ignoring case: the first FIND_MAX places and how many there are. */
export function findIn(html: string, query: string): { matches: Match[]; total: number } {
  // Matched in the HTML itself, so offsets hold where lower-casing changes a text's length.
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
  const sections = findSections(html);
  const matches: Match[] = [];
  let total = 0;
  for (const m of html.matchAll(pattern)) {
    total++;
    if (matches.length === FIND_MAX) continue;
    const at = m.index;
    matches.push({
      at,
      section: sectionAt(sections, at)?.anchor ?? null,
      context: html.slice(Math.max(0, at - FIND_CONTEXT), at + m[0].length + FIND_CONTEXT),
    });
  }
  return { matches, total };
}
