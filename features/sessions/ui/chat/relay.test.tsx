// @vitest-environment happy-dom
// Relay items (chat.ts `relayFor`) in a parent's transcript: the pure grouping
// into rows, and the one quiet line they render as.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import type { ChatItem } from "../../chat.ts";
import { ChatTranscript } from "./ChatTranscript.tsx";
import { transcriptRows } from "./rows.ts";
import { stubLayout } from "./test-dom.ts";

const at = "2026-01-01T00:00:00Z";
const user = (id: string, text: string): ChatItem => ({
  id,
  at,
  kind: "user",
  text,
  attachments: [],
});
const said = (id: string, text: string, relayFor?: string): ChatItem => ({
  id,
  at,
  kind: "assistant",
  text,
  streaming: false,
  ...(relayFor ? { relayFor } : {}),
});
const notice = (id: string, relayFor: string): ChatItem => ({
  id,
  at,
  kind: "system",
  text: "Passed a message from you on to the subagent.",
  relayFor,
});
const done = (id: string, relayFor?: string): ChatItem => ({
  id,
  at,
  kind: "result",
  isError: false,
  durationMs: 900,
  costUsd: null,
  ...(relayFor ? { relayFor } : {}),
});

const items: ChatItem[] = [
  user("u1", "Fix the bug"),
  said("a1", "Fixed."),
  done("r1"),
  notice("n1", "sub-1"),
  said("a2", "Passed on.", "sub-1"),
  done("r2", "sub-1"),
  said("a3", "The subagent found it.", "sub-1"),
  done("r3", "sub-1"),
  notice("n2", "sub-2"),
  said("a4", "Passed on.", "sub-2"),
  user("u2", "Thanks"),
];

describe("transcriptRows", () => {
  it("folds consecutive items with the same relayFor into one row", () => {
    const rows = transcriptRows(items);
    expect(rows.map((r) => (r.kind === "relay" ? r.items.map((i) => i.id) : r.item.id))).toEqual([
      "u1",
      "a1",
      "r1",
      ["n1", "a2", "r2", "a3", "r3"],
      ["n2", "a4"],
      "u2",
    ]);
    expect(rows[3]).toMatchObject({ kind: "relay", key: "relay:n1", relayFor: "sub-1" });
  });

  it("keeps unchanged rows and replaces only the row whose items changed", () => {
    const first = transcriptRows(items);
    const next = items.map((i) => (i.id === "a4" ? { ...i, text: "Passed on!" } : i));
    const second = transcriptRows(next, first);
    expect(second.slice(0, 4).every((row, i) => row === first[i])).toBe(true);
    expect(second[4]).not.toBe(first[4]);
    expect(second[5]).toBe(first[5]);
  });

  it("gives untagged transcripts one row per item", () => {
    const plain = items.filter((i) => !i.relayFor);
    expect(transcriptRows(plain).map((r) => r.kind)).toEqual(plain.map(() => "item"));
  });
});

describe("ChatTranscript relay line", () => {
  let restore: () => void;
  beforeAll(() => {
    restore = stubLayout();
  });
  afterAll(() => restore());
  afterEach(cleanup);

  const Title = ({ id }: { id: string }) => (id === "sub-1" ? "Find config" : "Other");

  it("shows one collapsed line per relay, opens the subsession and expands to its steps", () => {
    const onOpenSubsession = vi.fn();
    render(
      <ChatTranscript items={items} subsessionTitle={Title} onOpenSubsession={onOpenSubsession} />,
    );
    expect(screen.getByText("Fixed.")).toBeTruthy();
    expect(screen.getByText("Find config")).toBeTruthy();
    expect(screen.getByText("5 steps")).toBeTruthy();
    // Collapsed: none of the relay's items show.
    expect(screen.queryByText("Passed on.")).toBeNull();
    expect(screen.queryByText("The subagent found it.")).toBeNull();

    const [open] = screen.getAllByRole("button", { name: "Open" });
    fireEvent.click(open!);
    expect(onOpenSubsession).toHaveBeenCalledWith("sub-1");

    const trigger = screen.getByRole("button", { name: /You wrote to Find config/ });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Passed on.")).toBeTruthy();
    expect(screen.getByText("The subagent found it.")).toBeTruthy();
  });
});
