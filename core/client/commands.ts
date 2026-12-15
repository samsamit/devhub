// The command registry and the palette's search, as pure functions. The
// shell's own commands come first, then each enabled feature's; the shell
// never names a feature.

import type { CommandContext, FeatureCommand } from "./feature-ui.ts";

/** Every command once, in order; a later command with a taken id or shortcut is dropped with a warning. */
export function collectCommands(
  lists: readonly { source: string; commands: readonly FeatureCommand[] }[],
  warn: (message: string) => void = (m) => console.warn(m),
): FeatureCommand[] {
  const ids = new Set<string>();
  const shortcuts = new Map<string, string>();
  const out: FeatureCommand[] = [];
  for (const { source, commands } of lists) {
    for (const command of commands) {
      if (ids.has(command.id)) {
        warn(`dev-hub: command "${command.id}" from ${source} is already taken; ignored`);
        continue;
      }
      const keys = shortcutsOf(command).map((s) => s.trim().toLowerCase());
      const key = keys.find((k) => shortcuts.has(k));
      if (key) {
        warn(
          `dev-hub: shortcut "${key}" of ${command.id} is taken by ${shortcuts.get(key)}; ignored`,
        );
        continue;
      }
      ids.add(command.id);
      for (const k of keys) shortcuts.set(k, command.id);
      out.push(command);
    }
  }
  return out;
}

/** Every shortcut that runs a command, the shown one first. */
export const shortcutsOf = (command: FeatureCommand): string[] => [
  ...(command.shortcut ? [command.shortcut] : []),
  ...(command.also ?? []),
];

export const isAvailable = (command: FeatureCommand, ctx: CommandContext) =>
  command.when ? command.when(ctx) : true;

/** The commands that make a new thing (`create`), in the New menu's order (ties keep theirs). */
export function creators(commands: readonly FeatureCommand[]): FeatureCommand[] {
  return commands
    .filter((c) => c.create)
    .sort((a, b) => (a.create?.order ?? 0) - (b.create?.order ?? 0));
}

/** Items in order of first appearance of their group, each group's items in their order. */
export function groupBy<T>(items: readonly T[], group: (item: T) => string): [string, T[]][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const g = group(item);
    const list = groups.get(g);
    if (list) list.push(item);
    else groups.set(g, [item]);
  }
  return [...groups];
}

// --- Palette search ------------------------------------------------------------

/**
 * How well `query` (one word, lower case) matches `text`; 0 when it doesn't.
 * A prefix beats a word start, which beats a substring, which beats the
 * letters in order (fuzzy).
 */
export function matchScore(query: string, text: string): number {
  if (!query) return 1;
  const t = text.toLowerCase();
  if (t.startsWith(query)) return 100;
  const at = t.indexOf(query);
  if (at > 0) return /[\s\-_./:]/.test(t[at - 1]!) ? 80 : 60;
  // Letters in order: closer together scores higher.
  let pos = -1;
  let gaps = 0;
  for (const ch of query) {
    const next = t.indexOf(ch, pos + 1);
    if (next < 0) return 0;
    if (pos >= 0) gaps += next - pos - 1;
    pos = next;
  }
  // Letters scattered over a long text match nearly anything: not a match.
  if (gaps > query.length * 2) return 0;
  return Math.max(1, 40 - gaps);
}

export type Searchable = { title: string; detail?: string; keywords?: readonly string[] };

/** The entry's score for a query; every word must match its title, detail or keywords. */
export function searchScore(query: string, entry: Searchable): number {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 1;
  let total = 0;
  for (const word of words) {
    const best = Math.max(
      matchScore(word, entry.title) * 1.2,
      entry.detail ? matchScore(word, entry.detail) * 0.8 : 0,
      ...(entry.keywords ?? []).map((k) => matchScore(word, k) * 0.9),
    );
    if (best <= 0) return 0;
    total += best;
  }
  return total;
}

/**
 * The entries matching `query`, best first (ties keep their order). An empty
 * query keeps every entry, up to `limit`.
 */
export function searchEntries<T extends Searchable>(
  query: string,
  entries: readonly T[],
  limit = Infinity,
): T[] {
  return entries
    .map((entry, i) => ({ entry, i, score: searchScore(query, entry) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.entry);
}
