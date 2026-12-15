// A PR's text with its media as Markdown images (pr-media.md 1): GitHub's `<img>` and `<video>`
// tags (only their src, alt, width and height are read; core's Markdown drops raw HTML), a line
// that is just a media URL, and a link to a video file, which keeps its link and gets the
// player after it. What the view needs beyond the URL rides in the image's title (`mediaHints`).
// Code (fenced or inline) is left as written. Pure. Every pattern is bounded, so hostile text
// (65,536 `[`, a tag that never closes) costs linear time.

import { isVideoFile, mediaSource } from "../media-source.ts";

const ENTITIES: Record<string, string> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">" };
const unescape = (s: string) =>
  s.replace(/&(amp|quot|apos|lt|gt|#39);/g, (_, e: string) => (e === "#39" ? "'" : ENTITIES[e]!));

/** A tag's attributes by lowercase name. */
function attributes(tag: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of tag.matchAll(
    /(?<![A-Za-z-])([A-Za-z-]{1,40})\s{0,20}=\s{0,20}(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g,
  )) {
    const name = m[1]!.toLowerCase();
    if (!out.has(name)) out.set(name, unescape(m[2] ?? m[3] ?? m[4] ?? ""));
  }
  return out;
}

/** What a medium's title carries: the size GitHub's tag gave, and whether a link precedes it. */
export type MediaHints = { width?: number; height?: number; afterLink: boolean };

/** The widest and tallest (as a share of the width) a hint may make a medium's box. */
const MAX_WIDTH = 4000;
const MAX_RATIO = 4;

const size = (v: string | undefined) =>
  v && /^\d{1,5}$/.test(v) && Number(v) > 0 && Number(v) <= MAX_WIDTH ? Number(v) : undefined;

/** The hints in an image's title, as `image` writes them; nothing from any other title. */
export function mediaHints(title: string | undefined): MediaHints {
  const m = /^(?:(\d{1,5})(?:x(\d{1,5}))? ?)?(after-link)?$/.exec(title ?? "");
  if (!m) return { afterLink: false };
  const width = size(m[1]);
  // A height out of all proportion to the width (a hostile 1x4000) holds no room.
  const height = size(m[2]);
  const fair = width && height && height <= width * MAX_RATIO ? height : undefined;
  return { width, height: fair, afterLink: !!m[3] };
}

/** `![alt](<url> "hints")`, or null when the URL can't sit in one (not https, or odd characters). */
function image(url: string, alt: string, hints: Partial<MediaHints> = {}): string | null {
  if (!/^https:\/\/[^\s<>]+$/i.test(url)) return null;
  const text = alt.replace(/[\\[\]]/g, "\\$&").replace(/\s+/g, " ");
  const dims = hints.width ? `${hints.width}${hints.height ? `x${hints.height}` : ""}` : "";
  const title = [dims, hints.afterLink ? "after-link" : ""].filter(Boolean).join(" ");
  return `![${text}](<${url}>${title ? ` "${title}"` : ""})`;
}

const isMedia = (url: string) => mediaSource(url, "") !== null;

/** One run of text outside code. */
function rewrite(text: string): string {
  return (
    text
      // <video …src…>…</video>, or a bare <video …>.
      .replace(/<video\b[^>]{0,4000}>(?:[\s\S]{0,4000}?<\/video\s*>)?/gi, (tag) => {
        const src = attributes(tag).get("src") ?? "";
        return image(src, "") ?? tag;
      })
      .replace(/<img\b[^>]{0,4000}>/gi, (tag) => {
        const a = attributes(tag);
        const hints = { width: size(a.get("width")), height: size(a.get("height")) };
        return image(a.get("src") ?? "", a.get("alt") ?? "", hints) ?? tag;
      })
      // A line that is only a media URL (or `<url>`): GitHub shows the image or a player.
      .replace(/^([ \t]*)<?(https:\/\/[^\s<>]+?)>?[ \t]*$/gm, (line, indent: string, url: string) =>
        isMedia(url) ? `${indent}${image(url, "") ?? url}` : line,
      )
      // A link to a video file: the link, then its player.
      .replace(
        /(?<![![])\[([^[\]\n]{0,1000})\]\(<?(https:\/\/[^\s<>()]{1,4000})>?\)/g,
        (link, label: string, url: string) =>
          isMedia(url) && isVideoFile(url)
            ? `${link} ${image(url, label, { afterLink: true }) ?? ""}`
            : link,
      )
  );
}

/**
 * Rewrites outside inline code spans of one non-fenced run: a span opens with a run of
 * backticks and closes with the next run of the same length (CommonMark); a run with no match
 * is text.
 */
/** Placeholder marks for code spans: private-use characters. */
const HOLD = "\uE000";
const HOLD_END = "\uE001";

function outsideInlineCode(text: string): string {
  // Text that already holds the marks is left as written rather than risk mixing them up.
  if (text.includes(HOLD) || text.includes(HOLD_END)) return text;
  const runs = [...text.matchAll(/`+/g)].map((m) => ({ at: m.index, n: m[0].length }));
  // Each run's next run of the same length, found in one pass from the end.
  const next: number[] = [];
  const seen = new Map<number, number>();
  for (let i = runs.length - 1; i >= 0; i--) {
    next[i] = seen.get(runs[i]!.n) ?? -1;
    seen.set(runs[i]!.n, i);
  }
  // Spans stand aside as placeholders, so the rest is rewritten with its lines whole.
  const spans: string[] = [];
  let out = "";
  let from = 0;
  for (let i = 0; i < runs.length; i++) {
    const open = runs[i]!;
    if (open.at < from) continue;
    const close = next[i]!;
    if (close < 0) continue;
    const end = runs[close]!.at + open.n;
    out += `${text.slice(from, open.at)}${HOLD}${spans.length}${HOLD_END}`;
    spans.push(text.slice(open.at, end));
    from = end;
    i = close;
  }
  return rewrite(out + text.slice(from)).replace(
    new RegExp(`${HOLD}(\\d+)${HOLD_END}`, "g"),
    (_, n: string) => spans[Number(n)]!,
  );
}

/** The text with its media as Markdown images, code untouched. */
export function withMedia(text: string): string {
  const out: string[] = [];
  let run: string[] = [];
  let fence: string | null = null;
  const flush = () => {
    if (run.length) out.push(outsideInlineCode(run.join("\n")));
    run = [];
  };
  for (const line of text.split("\n")) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence === null && marker) {
      flush();
      fence = marker;
      out.push(line);
    } else if (fence !== null) {
      out.push(line);
      // A closing fence is the marker alone: one with an info string doesn't close it.
      if (marker?.startsWith(fence) && /^\s*(`+|~+)\s*$/.test(line)) fence = null;
    } else run.push(line);
  }
  flush();
  return out.join("\n");
}
