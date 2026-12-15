// @vitest-environment happy-dom
// A chat's unsent draft survives its composer unmounting (T-64).

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  CHATS_KEPT,
  chatKey,
  clearChatDraft,
  resetChatDrafts,
  useKeptState,
} from "./chat-drafts.ts";
import { addToChatDraft, useContextDraft, type ContextOption } from "./context.ts";

vi.mock("./call-verb.ts", () => ({ callVerb: () => Promise.reject(new Error("offline")) }));

const a = { kind: "session" as const, id: "a" };
const b = { kind: "session" as const, id: "b" };
const room = { kind: "room" as const, id: "a" };
const ticket: ContextOption = { kind: "ticket", target: "T-1", title: "One" };

beforeEach(resetChatDrafts);
afterEach(cleanup);

describe("useKeptState", () => {
  it("restores a value after unmount for the same chat", () => {
    const first = renderHook(() => useKeptState(chatKey(a), "text", ""));
    act(() => first.result.current[1]("hello"));
    first.unmount();
    const second = renderHook(() => useKeptState(chatKey(a), "text", ""));
    expect(second.result.current[0]).toBe("hello");
  });

  it("keeps each chat apart, kind included", () => {
    const one = renderHook(() => useKeptState(chatKey(a), "text", ""));
    act(() => one.result.current[1]("for a"));
    expect(renderHook(() => useKeptState(chatKey(b), "text", "")).result.current[0]).toBe("");
    expect(renderHook(() => useKeptState(chatKey(room), "text", "")).result.current[0]).toBe("");
  });

  it("is plain state without a chat", () => {
    const one = renderHook(() => useKeptState(undefined, "text", ""));
    act(() => one.result.current[1]("x"));
    one.unmount();
    expect(renderHook(() => useKeptState(undefined, "text", "")).result.current[0]).toBe("");
  });

  it("is empty again once set back (a send) and after clearChatDraft", () => {
    const one = renderHook(() => useKeptState(chatKey(a), "text", ""));
    act(() => one.result.current[1]("hello"));
    act(() => one.result.current[1]((now) => (now === "hello" ? "" : now)));
    one.unmount();
    expect(renderHook(() => useKeptState(chatKey(a), "text", "")).result.current[0]).toBe("");
    const two = renderHook(() => useKeptState(chatKey(a), "text", ""));
    act(() => two.result.current[1]("again"));
    two.unmount();
    clearChatDraft(a);
    expect(renderHook(() => useKeptState(chatKey(a), "text", "")).result.current[0]).toBe("");
  });
});

describe("an old instance's updater", () => {
  it("works on what the chat holds now, not on its own stale copy", () => {
    const old = renderHook(() => useKeptState(chatKey(a), "text", ""));
    act(() => old.result.current[1]("sent text"));
    const oldSet = old.result.current[1];
    old.unmount();
    const fresh = renderHook(() => useKeptState(chatKey(a), "text", ""));
    act(() => fresh.result.current[1]("typed after"));
    // The old send finishes: clear only if the text is still what was sent.
    act(() => oldSet((now) => (now === "sent text" ? "" : now)));
    expect(fresh.result.current[0]).toBe("typed after");
    act(() => oldSet((now) => `${now}!`));
    expect(fresh.result.current[0]).toBe("typed after!");
  });
});

describe("clearing a mounted chat", () => {
  it("shows the empty value, not undefined", () => {
    const one = renderHook(() => useKeptState(chatKey(a), "text", ""));
    act(() => one.result.current[1]("hello"));
    act(() => clearChatDraft(a));
    expect(one.result.current[0]).toBe("");
  });
});

describe("kept drafts are capped", () => {
  it("forgets the least recently used chat past the cap", () => {
    for (let i = 0; i < CHATS_KEPT + 1; i++) {
      const h = renderHook(() =>
        useKeptState(chatKey({ kind: "session", id: `c${i}` }), "text", ""),
      );
      act(() => h.result.current[1](`draft ${i}`));
      h.unmount();
    }
    const first = renderHook(() =>
      useKeptState(chatKey({ kind: "session", id: "c0" }), "text", ""),
    );
    expect(first.result.current[0]).toBe("");
    const last = renderHook(() =>
      useKeptState(chatKey({ kind: "session", id: `c${CHATS_KEPT}` }), "text", ""),
    );
    expect(last.result.current[0]).toBe(`draft ${CHATS_KEPT}`);
  });
});

describe("a context draft", () => {
  it("keeps its picked chips for the chat, and takes one added while unmounted", () => {
    const first = renderHook(() => useContextDraft({ chat: a }));
    act(() => void first.result.current.add(ticket));
    first.unmount();
    expect(addToChatDraft(a, { kind: "ticket", target: "T-2", title: "Two" })).toBe(true);
    expect(addToChatDraft(a, ticket)).toBe(false);
    const second = renderHook(() => useContextDraft({ chat: a }));
    expect(second.result.current.chips.map((c) => c.option.target)).toEqual(["T-1", "T-2"]);
    expect(renderHook(() => useContextDraft({ chat: b })).result.current.chips).toEqual([]);
  });

  it("shows a chip added while mounted", () => {
    const mounted = renderHook(() => useContextDraft({ chat: a }));
    act(() => void addToChatDraft(a, ticket));
    expect(mounted.result.current.chips).toHaveLength(1);
  });
});
