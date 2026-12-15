// The transcript's rows: one per item, with two folds. Consecutive items
// tagged with the same `relayFor` (the parent passing the user's message on
// to a subagent, and commenting on its answer) fold into one relay row. The
// tool calls one of Claude Code's summaries covers fold under that sentence,
// where the first of them stood; a subagent's call stays its own row, as it
// carries the subagent's controls. Pure, so the virtualizer counts rows and
// each row stays memoizable (D13).

import type { ChatItem } from "../../chat.ts";

type ToolItem = Extract<ChatItem, { kind: "tool" }>;
type SummaryItem = Extract<ChatItem, { kind: "summary" }>;

export type TranscriptRow =
  | { kind: "item"; key: string; item: ChatItem }
  | { kind: "relay"; key: string; relayFor: string; items: readonly ChatItem[] }
  /** A summary and the tool calls folded under it (none: the sentence alone). */
  | { kind: "summary"; key: string; item: SummaryItem; tools: readonly ToolItem[] };

const sameItems = (a: readonly ChatItem[], b: readonly ChatItem[]) =>
  a.length === b.length && a.every((item, i) => item === b[i]);

/** Each summary's folded calls, in transcript order. Items of a relay fold into its row instead. */
function foldedTools(items: readonly ChatItem[]): Map<SummaryItem, ToolItem[]> {
  const byTool = new Map<string, SummaryItem>();
  const folded = new Map<SummaryItem, ToolItem[]>();
  for (const item of items) {
    if (item.kind !== "summary" || item.relayFor) continue;
    folded.set(item, []);
    for (const id of item.toolUseIds) byTool.set(id, item);
  }
  if (folded.size === 0) return folded;
  for (const item of items) {
    if (item.kind !== "tool" || item.relayFor || item.subsessionId) continue;
    const summary = byTool.get(item.toolUseId);
    if (summary) folded.get(summary)?.push(item);
  }
  return folded;
}

/**
 * Rows for `items` in display order. Pass the previous rows to keep a row
 * object whose content didn't change, so a memoized row skips re-rendering.
 */
export function transcriptRows(
  items: readonly ChatItem[],
  previous: readonly TranscriptRow[] = [],
): TranscriptRow[] {
  const before = new Map(previous.map((row) => [row.key, row]));
  const folded = foldedTools(items);
  const summaryOf = new Map<ToolItem, SummaryItem>();
  for (const [summary, tools] of folded) for (const tool of tools) summaryOf.set(tool, summary);
  const rows: TranscriptRow[] = [];

  const summaryRow = (item: SummaryItem) => {
    const tools = folded.get(item) ?? [];
    const old = before.get(item.id);
    rows.push(
      old?.kind === "summary" && old.item === item && sameItems(old.tools, tools)
        ? old
        : { kind: "summary", key: item.id, item, tools },
    );
  };

  let i = 0;
  while (i < items.length) {
    const item = items[i]!;
    const relayFor = item.relayFor;
    if (!relayFor) {
      i++;
      if (item.kind === "summary") {
        // With calls folded, the row stands where the first of them did.
        if (folded.get(item)?.length === 0) summaryRow(item);
        continue;
      }
      const summary = item.kind === "tool" ? summaryOf.get(item) : undefined;
      if (summary) {
        if (folded.get(summary)?.[0] === item) summaryRow(summary);
        continue;
      }
      const old = before.get(item.id);
      rows.push(
        old?.kind === "item" && old.item === item ? old : { kind: "item", key: item.id, item },
      );
      continue;
    }
    let end = i + 1;
    while (end < items.length && items[end]!.relayFor === relayFor) end++;
    const group = items.slice(i, end);
    const key = `relay:${item.id}`;
    const old = before.get(key);
    rows.push(
      old?.kind === "relay" && old.relayFor === relayFor && sameItems(old.items, group)
        ? old
        : { kind: "relay", key, relayFor, items: group },
    );
    i = end;
  }
  return rows;
}
