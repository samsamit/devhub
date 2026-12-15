// A room message's summary line and its short form: what the room view shows
// of a folded message and what rooms.messages gives agents by default
// (docs/specs/room-view.md 3, 7). Pure: the server and the UI both use it.

/** At most this many characters in a summary line. */
export const SUMMARY_LINE_MAX = 160;
/** At most this many characters in a message rooms.messages gives in short. */
export const SHORT_MAX = 400;

const clip = (text: string, max: number) => {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${space > max / 2 ? cut.slice(0, space) : cut}…`;
};

/** Markdown's inline marks taken off a line, for a summary that reads as text. */
export const plain = (line: string) =>
  line
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~]+/g, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "")
    .replace(/^\s*>\s?/, "")
    .trim();

/** A heading's words without the hashes that may close it; its start, when it goes on and on. */
function unhashed(heading: string): string {
  const text = heading.slice(0, 1000).trimEnd();
  let end = text.length;
  while (end > 0 && text[end - 1] === "#") end--;
  return text.slice(0, end).trimEnd();
}

/** The message's first Markdown heading as plain text, outside code; null without one. */
export function headingOf(text: string): string | null {
  let inCode = false;
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) inCode = !inCode;
    else if (!inCode) {
      const heading = /^\s{0,3}#{1,6}\s+(\S.*)$/.exec(line);
      if (heading) return clip(plain(unhashed(heading[1]!)), SUMMARY_LINE_MAX);
    }
  }
  return null;
}

/**
 * The message's summary line: its first Markdown heading, else its first
 * sentence (or first line, whichever is shorter), at most 160 characters.
 */
export function summaryLine(text: string): string {
  const heading = headingOf(text);
  if (heading !== null) return heading;
  const lines = text.split("\n");
  let inCode = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      inCode = !inCode;
      continue;
    }
    // Table rules and rows say little on their own; the first prose line does.
    if (inCode || /^\s*\|/.test(line) || /^\s*[-=_*]{3,}\s*$/.test(line)) continue;
    const words = plain(line);
    if (!words) continue;
    const sentence = /^(.+?[.!?])(\s|$)/.exec(words);
    return clip(sentence ? sentence[1]! : words, SUMMARY_LINE_MAX);
  }
  return clip(plain(text.trim().split("\n")[0] ?? ""), SUMMARY_LINE_MAX);
}

/**
 * A message's text for a reader in a hurry: whole when it is short, else its
 * start (led by its summary line when that comes later), at most 400 characters.
 */
export function shortText(text: string): { text: string; truncated: boolean } {
  if (text.length <= SHORT_MAX) return { text, truncated: false };
  const line = summaryLine(text);
  // Compared as plain text: a heading's marks or a link don't make it a different line.
  const head = text.slice(0, 200).split("\n").map(plain).join("\n");
  const start = head.includes(line.replace(/…$/, "")) ? "" : `${line}\n\n`;
  return { text: clip(start + text, SHORT_MAX), truncated: true };
}
