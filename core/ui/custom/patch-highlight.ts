// Syntax colours for PatchView (T-59). A patch's hunks are fragments, so each side is
// tokenized as the text it is: the old side (context and removed lines) and the new side
// (context and added lines) as separate streams, so a comment or string that runs across
// lines keeps its colour on both. A hunk starts afresh, since the lines between hunks are
// unknown; a chunk that won't tokenize whole goes a line at a time. Big patches stay
// plain, and a side is tokenized in chunks of CHUNK_LINES, one per task, the grammar
// carried from chunk to chunk, so even a file at the cap never freezes the page.

import { useEffect, useState } from "react";
import { loadTokenizer, type Token } from "../lib/highlighter.tsx";
import type { PatchLine } from "./PatchView.tsx";

export type { Token };
/** Core's tokenizer (loadTokenizer), or any with its shape: `state` continues the grammar. */
export type Tokenizer<S = unknown> = {
  tokenize(code: string, state?: S): { lines: Token[][]; state?: S };
};

/** Lines tokenized in one step (one task in the browser): ~20 ms of TypeScript. */
export const CHUNK_LINES = 200;

/** One side's lines in a hunk: their numbers on that side and their text. */
export type Stream = { numbers: number[]; texts: string[] };

/** Each side's tokens by line number: old for context and removed lines, new for context and added. */
export type PatchColours = { old: Map<number, Token[]>; new: Map<number, Token[]> };

/** Past either, a file's diff shows plain. */
export const HIGHLIGHT_CAP = { lines: 2000, chars: 100_000 };

/**
 * How much of the page's text colour goes into a token's colour in a diff. GitHub's code
 * colours don't all reach 4.5:1 on the added and removed tints (nor some on the page);
 * a quarter of the text colour brings every preset's to it in both modes (a test holds it).
 */
export const DIFF_CODE_MIX = 0.25;

/**
 * A token's colour in a diff: its own (`--token`, a `var(--code-*)`) mixed with the text
 * colour by DIFF_CODE_MIX. A class, so Tailwind sees it whole; the test reads its share.
 */
export const DIFF_CODE_CLASS =
  "text-[color-mix(in_oklab,var(--token,var(--code-foreground))_75%,var(--foreground))]";

/** The old and new streams of a patch, one per hunk on each side. */
export function patchStreams(lines: readonly PatchLine[]): { old: Stream[]; new: Stream[] } {
  const old: Stream[] = [];
  const next: Stream[] = [];
  for (const line of lines) {
    if (line.kind === "hunk") {
      old.push({ numbers: [], texts: [] });
      next.push({ numbers: [], texts: [] });
      continue;
    }
    if (line.kind === "note") continue;
    if (line.kind !== "add") {
      old.at(-1)!.numbers.push(line.old);
      old.at(-1)!.texts.push(line.text);
    }
    if (line.kind !== "del") {
      next.at(-1)!.numbers.push(line.new);
      next.at(-1)!.texts.push(line.text);
    }
  }
  const some = (s: Stream) => s.numbers.length > 0;
  return { old: old.filter(some), new: next.filter(some) };
}

/** Tokenizes a chunk from `state`; a chunk that fails goes a line at a time, afresh. */
function tokenizeChunk<S>(texts: string[], tokenizer: Tokenizer<S>, state: S | undefined) {
  try {
    const out = tokenizer.tokenize(texts.join("\n"), state);
    if (out.lines.length === texts.length) return out;
  } catch {
    // A line at a time below.
  }
  const lines = texts.map((text) => {
    try {
      return tokenizer.tokenize(text).lines[0] ?? [{ content: text }];
    } catch {
      return [{ content: text }];
    }
  });
  return { lines, state: undefined };
}

/**
 * The patch's tokens on each side, one chunk per step; the generator's result is the
 * colours, or null when the patch is past the cap (shown plain).
 */
export function* highlightSteps<S>(
  lines: readonly PatchLine[],
  tokenizer: Tokenizer<S>,
  cap = HIGHLIGHT_CAP,
): Generator<void, PatchColours | null> {
  if (tooLarge(lines, cap)) return null;
  const streams = patchStreams(lines);
  const colours: PatchColours = { old: new Map(), new: new Map() };
  for (const [list, out] of [
    [streams.old, colours.old],
    [streams.new, colours.new],
  ] as const) {
    for (const stream of list) {
      let state: S | undefined;
      for (let at = 0; at < stream.texts.length; at += CHUNK_LINES) {
        const chunk = tokenizeChunk(stream.texts.slice(at, at + CHUNK_LINES), tokenizer, state);
        state = chunk.state;
        chunk.lines.forEach((tokens, i) => out.set(stream.numbers[at + i]!, tokens));
        yield;
      }
    }
  }
  return colours;
}

/** All of highlightSteps at once. */
export function highlightPatch<S>(
  lines: readonly PatchLine[],
  tokenizer: Tokenizer<S>,
  cap = HIGHLIGHT_CAP,
): PatchColours | null {
  const steps = highlightSteps(lines, tokenizer, cap);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

function tooLarge(lines: readonly PatchLine[], cap: typeof HIGHLIGHT_CAP): boolean {
  if (lines.length > cap.lines) return true;
  let chars = 0;
  for (const l of lines) chars += l.text.length;
  return chars > cap.chars;
}

// One step at a time, each in its own task, so the page answers between them.
let queue = Promise.resolve();
function later(job: () => void) {
  queue = queue.then(
    () =>
      new Promise<void>((done) =>
        setTimeout(() => {
          try {
            job();
          } finally {
            done();
          }
        }, 0),
      ),
  );
}

/** The patch's colours once its language has loaded; null until then, and for plain text. */
export function usePatchColours(
  lines: readonly PatchLine[],
  language: string | null | undefined,
): PatchColours | null {
  const [done, setDone] = useState<{
    lines: readonly PatchLine[];
    language: string;
    colours: PatchColours | null;
  } | null>(null);
  useEffect(() => {
    if (!language || tooLarge(lines, HIGHLIGHT_CAP)) return;
    let cancelled = false;
    loadTokenizer(language)
      .then((tokenizer) => {
        if (!tokenizer || cancelled) return;
        const steps = highlightSteps(lines, tokenizer);
        const step = () => {
          if (cancelled) return;
          const next = steps.next();
          if (next.done) setDone({ lines, language, colours: next.value });
          else later(step);
        };
        later(step);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [lines, language]);
  return done && done.lines === lines && done.language === language ? done.colours : null;
}
