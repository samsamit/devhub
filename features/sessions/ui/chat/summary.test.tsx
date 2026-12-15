// @vitest-environment happy-dom
// Claude Code's tool-call summaries (chat.ts `summary` items): the pure
// folding of the calls a summary covers into one row, and the line it shows.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";
import type { ChatItem } from "../../chat.ts";
import { ChatTranscript } from "./ChatTranscript.tsx";
import { transcriptRows, type TranscriptRow } from "./rows.ts";
import { stubLayout } from "./test-dom.ts";

const at = "2026-01-01T00:00:00Z";
const said = (id: string, text: string): ChatItem => ({
  id,
  at,
  kind: "assistant",
  text,
  streaming: false,
});
const tool = (toolUseId: string, name = "Read", extra: Partial<ChatItem> = {}): ChatItem =>
  ({
    id: `tool:${toolUseId}`,
    at,
    kind: "tool",
    toolUseId,
    name,
    input: name === "Read" ? { file_path: `${toolUseId}.txt` } : { description: "Look around" },
    status: "done",
    result: "ok",
    subsessionId: null,
    ...extra,
  }) as ChatItem;
const summary = (id: string, text: string, toolUseIds: string[]): ChatItem => ({
  id,
  at,
  kind: "summary",
  text,
  toolUseIds,
});

const shape = (rows: TranscriptRow[]) =>
  rows.map((r) =>
    r.kind === "item"
      ? r.item.id
      : r.kind === "summary"
        ? { [r.item.id]: r.tools.map((t) => t.id) }
        : r.items.map((i) => i.id),
  );

// As Claude Code sends them: a batch's summary arrives after the next response began.
const items: ChatItem[] = [
  said("a1", "I'll read both files."),
  tool("A"),
  tool("B"),
  said("a2", "Now the folder."),
  tool("C", "Bash"),
  summary("s1", "Read a.txt and b.txt", ["A", "B"]),
  said("a3", "Done."),
];

describe("transcriptRows with summaries", () => {
  it("folds the calls a summary covers under it, where the first of them stood", () => {
    expect(shape(transcriptRows(items))).toEqual([
      "a1",
      { s1: ["tool:A", "tool:B"] },
      "a2",
      "tool:C",
      "a3",
    ]);
  });

  it("leaves calls without a summary as their own rows", () => {
    expect(shape(transcriptRows(items.filter((i) => i.kind !== "summary")))).toEqual([
      "a1",
      "tool:A",
      "tool:B",
      "a2",
      "tool:C",
      "a3",
    ]);
  });

  it("keeps a subagent's call as its own row, after the sentence", () => {
    const rows = transcriptRows([
      tool("A"),
      tool("G", "Agent", { subsessionId: "sub-1" } as Partial<ChatItem>),
      summary("s1", "Read a.txt and started a subagent", ["A", "G"]),
    ]);
    expect(shape(rows)).toEqual([{ s1: ["tool:A"] }, "tool:G"]);
  });

  it("shows a summary whose calls aren't in the transcript as a line of its own", () => {
    expect(
      shape(transcriptRows([said("a1", "Hi"), summary("s9", "Listed the folder", ["Z"])])),
    ).toEqual(["a1", { s9: [] }]);
  });

  it("leaves a relay's items to the relay line, summary and calls alike", () => {
    const relayed = (item: ChatItem): ChatItem => ({ ...item, relayFor: "sub-1" });
    const rows = transcriptRows([
      relayed(tool("A")),
      relayed(summary("s1", "Read a.txt", ["A"])),
      said("a1", "Next"),
    ]);
    expect(shape(rows)).toEqual([["tool:A", "s1"], "a1"]);
  });

  it("keeps unchanged rows, and replaces a summary row only when one of its calls changed", () => {
    const first = transcriptRows(items);
    const next = items.map((i) => (i.id === "tool:B" ? { ...i, result: "changed" } : i));
    const second = transcriptRows(next, first);
    expect(second.map((r, i) => r === first[i])).toEqual([true, false, true, true, true]);
    expect(transcriptRows([...next], second).every((r, i) => r === second[i])).toBe(true);
  });
});

describe("a summary in the transcript", () => {
  let restore: () => void;
  beforeAll(() => {
    restore = stubLayout();
  });
  afterAll(() => restore());
  afterEach(cleanup);

  it("shows the sentence with its calls one click away", () => {
    render(<ChatTranscript items={items} />);
    expect(screen.getByText("Read a.txt and b.txt")).toBeTruthy();
    expect(screen.getByText("2 calls")).toBeTruthy();
    // Folded: the covered calls aren't shown; the uncovered one is.
    expect(screen.queryByText("A.txt")).toBeNull();
    expect(screen.getByText("Now the folder.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Read a\.txt and b\.txt/ }));
    expect(screen.getByText("A.txt")).toBeTruthy();
    expect(screen.getByText("B.txt")).toBeTruthy();
  });

  it("marks a summary whose calls include a failed one", () => {
    const failed = items.map((i) =>
      i.id === "tool:B" ? ({ ...i, status: "error", result: "No such file" } as ChatItem) : i,
    );
    render(<ChatTranscript items={failed} />);
    expect(screen.getByText("2 calls, 1 failed")).toBeTruthy();
  });
});
