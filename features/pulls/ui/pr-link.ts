// The `pr` mention's link form (code-references.md 1): `devhub:pr/123` is a PR's page;
// `devhub:pr/123/src/a.ts:L10-L24?commit=<sha>&side=head|base&project=<name>` is lines of one
// file in it. Pure: it reads a target and its params, and writes them back.

import {
  formatLineRange,
  formatMention,
  splitLineRange,
  type LineRange,
} from "@dev-hub/core/client";
import { checkPath } from "../path.ts";

export type PrRef = {
  number: number;
  path?: string;
  range?: LineRange;
  /** 7 to 40 lower-case hex characters, when the link names one. */
  commit?: string;
  side: "head" | "base";
};

const NUMBER = /^[1-9]\d{0,9}$/;
const COMMIT = /^[0-9a-f]{7,40}$/;

/** A PR's number, or null for anything the verb wouldn't take (1 to 2^31−1). */
export function prNumber(text: string): number | null {
  if (!NUMBER.test(text)) return null;
  const n = Number(text);
  return n <= 2 ** 31 - 1 ? n : null;
}

/** What a `pr` mention names, or null when it is no valid link (then it shows as its text). */
export function parsePrTarget(target: string, params: Record<string, string>): PrRef | null {
  const slash = target.indexOf("/");
  const number = prNumber(slash < 0 ? target : target.slice(0, slash));
  if (number === null) return null;
  const side = params.side ?? "head";
  if (side !== "head" && side !== "base") return null;
  if (slash < 0) return { number, side: "head" };
  const { base: path, range } = splitLineRange(target.slice(slash + 1));
  if (checkPath(path) !== null) return null;
  const ref: PrRef = { number, path, side };
  if (range) ref.range = range;
  if (params.commit !== undefined) {
    const commit = params.commit.toLowerCase();
    if (!COMMIT.test(commit)) return null;
    ref.commit = commit;
  }
  return ref;
}

/** What the old side's labels say after the lines: their numbers are the diff's − side. */
export const OLD = " (old)";

export const rangeText = (r: LineRange) => (r.from === r.to ? String(r.from) : `${r.from}–${r.to}`);

/** The chip's label: `#123`, or `#123 a.ts:10–24` for lines of a file. */
export function prLabel(ref: PrRef): string {
  if (!ref.path) return `#${ref.number}`;
  const name = ref.path.split("/").at(-1);
  return `#${ref.number} ${name}${ref.range ? `:${rangeText(ref.range)}` : ""}${ref.side === "base" ? OLD : ""}`;
}

/** The link for a ref, naming the project; the head side and no commit are left out. */
export function prLinkOf(ref: PrRef, project: string): string {
  const target = ref.path
    ? `${ref.number}/${formatLineRange(ref.path, ref.range)}`
    : String(ref.number);
  return formatMention("pr", target, {
    ...(ref.commit ? { commit: ref.commit } : {}),
    ...(ref.side === "base" ? { side: "base" } : {}),
    project,
  });
}

/** The `pulls.lines` view's params for a ref (a file's, so `path` is there). */
export function linesParams(
  project: string,
  ref: PrRef & { path: string },
): Record<string, string> {
  return {
    project,
    number: String(ref.number),
    path: ref.path,
    side: ref.side,
    ...(ref.commit ? { commit: ref.commit } : {}),
    ...(ref.range ? { from: String(ref.range.from), to: String(ref.range.to) } : {}),
  };
}

/** The range a `pulls.lines` view's params hold. */
export function rangeOfLines(params: Record<string, string>): LineRange | undefined {
  const num = (v: string | undefined) => (v && /^\d+$/.test(v) ? Number(v) : 0);
  const from = num(params.from);
  if (!from) return undefined;
  const to = num(params.to) || from;
  return { from: Math.min(from, to), to: Math.max(from, to) };
}
