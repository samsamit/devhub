// What pulls.fileAt needs besides GitHub (code-references.md): a commit's file kept in memory
// for good (a commit never changes), and the old and new lines a PR's patch holds. Pure.

import { diffRows } from "./proposal-lines.ts";

export type SideLine = { line: number; text: string };

/**
 * The lines a unified diff patch holds, by side: `head` (the new file: context and `+`
 * lines) and `base` (the old file: context and `-` lines), each with its number; and the
 * numbers of the lines the patch adds (`added`, new numbering) and removes (`removed`, old).
 */
export function patchLines(patch: string): {
  head: SideLine[];
  base: SideLine[];
  added: number[];
  removed: number[];
} {
  const head: SideLine[] = [];
  const base: SideLine[] = [];
  const added: number[] = [];
  const removed: number[] = [];
  for (const row of diffRows(patch)) {
    if (row.new !== null) head.push({ line: row.new, text: row.text });
    if (row.old !== null) base.push({ line: row.old, text: row.text });
    if (row.kind === "add") added.push(row.new!);
    if (row.kind === "del") removed.push(row.old!);
  }
  return { head, base, added, removed };
}

/** A memory of values kept for good, dropping the least recently used past a count or size. */
export function createLru<T>(maxEntries: number, maxBytes: number, sizeOf: (value: T) => number) {
  const map = new Map<string, { value: T; size: number }>();
  let bytes = 0;
  return {
    get(key: string): T | undefined {
      const hit = map.get(key);
      if (!hit) return undefined;
      map.delete(key);
      map.set(key, hit);
      return hit.value;
    },
    set(key: string, value: T) {
      const size = sizeOf(value);
      if (size > maxBytes) return;
      const old = map.get(key);
      if (old) bytes -= old.size;
      map.delete(key);
      map.set(key, { value, size });
      bytes += size;
      for (const [k, entry] of map) {
        if (map.size <= maxEntries && bytes <= maxBytes) break;
        map.delete(k);
        bytes -= entry.size;
      }
    },
    get size() {
      return map.size;
    },
  };
}
