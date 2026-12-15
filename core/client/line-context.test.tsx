// @vitest-environment happy-dom
// What the context seam gives a kind that adds a piece of something (lines of a
// file): its own default mode and labelled modes, no Recent, an add to a chat
// that is or isn't on screen, and a refusal that says why (T-64).

import { act, cleanup, renderHook } from "@testing-library/react";
import { FileIcon } from "lucide-react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { resetChatDrafts } from "./chat-drafts.ts";
import { forgetChatTargets, PaneProvider, resolveTarget } from "./chat-targets.ts";
import {
  addToChat,
  recentContext,
  setContextKinds,
  useContextDraft,
  type ContextKind,
  type ContextOption,
} from "./context.ts";

const callVerb = vi.hoisted(() => vi.fn());
vi.mock("./call-verb.ts", () => ({ callVerb }));

const lines: ContextKind = {
  kind: "file",
  label: "Lines",
  icon: FileIcon,
  search: () => [],
  defaultMode: "full",
  modes: [
    { mode: "full", label: "Lines", hint: "The text, numbered" },
    { mode: "link", label: "Link only", hint: "Just the link" },
  ],
  recent: false,
};

const range = (from: number, to: number): ContextOption => ({
  kind: "file",
  target: `src/a.ts:L${from}-L${to}`,
  params: { project: "p", h: "abc12345" },
  title: `src/a.ts:${from}–${to}`,
});
const chat = { kind: "session" as const, id: "s1" };

beforeEach(() => {
  resetChatDrafts();
  forgetChatTargets();
  callVerb.mockRejectedValue(new Error("offline"));
  setContextKinds([lines]);
});
afterEach(() => {
  cleanup();
  setContextKinds([]);
});

describe("a kind's own modes", () => {
  it("adds a chip in the kind's default mode", () => {
    const draft = renderHook(() => useContextDraft({ chat }));
    act(() => void draft.result.current.add(range(1, 2)));
    expect(draft.result.current.chips[0]!.mode).toBe("full");
  });

  it("adds to a chat that is not mounted in the kind's default mode too", () => {
    expect(addToChat(chat, range(1, 2))).toBe("added");
    const draft = renderHook(() => useContextDraft({ chat }));
    expect(draft.result.current.chips.map((c) => [c.option.target, c.mode])).toEqual([
      ["src/a.ts:L1-L2", "full"],
    ]);
  });

  it("leaves a kind without modes in Brief", () => {
    setContextKinds([{ ...lines, defaultMode: undefined, modes: undefined }]);
    addToChat(chat, range(1, 2));
    const draft = renderHook(() => useContextDraft({ chat }));
    expect(draft.result.current.chips[0]!.mode).toBe("brief");
  });
});

describe("Recent", () => {
  it("skips a kind that opts out", () => {
    const draft = renderHook(() => useContextDraft({ chat }));
    act(() => void draft.result.current.add(range(1, 2)));
    expect(recentContext.get().some((o) => o.kind === "file")).toBe(false);
  });

  it("still remembers other kinds", () => {
    setContextKinds([lines, { ...lines, kind: "ticket", recent: undefined }]);
    const draft = renderHook(() => useContextDraft({ chat }));
    act(() => void draft.result.current.add({ kind: "ticket", target: "T-1", title: "One" }));
    expect(recentContext.get().some((o) => o.kind === "ticket")).toBe(true);
  });
});

describe("addToChat", () => {
  it("says whether it added, the chat has it already, or the message is full", () => {
    expect(addToChat(chat, range(1, 2))).toBe("added");
    expect(addToChat(chat, range(1, 2))).toBe("has");
    for (let i = 2; i <= 10; i++) expect(addToChat(chat, range(i * 10, i * 10 + 1))).toBe("added");
    expect(addToChat(chat, range(500, 501))).toBe("full");
  });

  it("puts the chip into a mounted composer at once", () => {
    const draft = renderHook(() => useContextDraft({ chat }));
    act(() => void addToChat(chat, range(3, 4)));
    expect(draft.result.current.chips).toHaveLength(1);
  });

  it("sizes a chip it added while the composer was away, once the composer is back", async () => {
    callVerb.mockResolvedValue({
      text: "",
      items: [
        { title: "src/a.ts:1–2", tokens: 40 },
        { title: "src/a.ts:1–2", tokens: 40 },
        { title: "src/a.ts:1–2", tokens: 5 },
      ],
    });
    addToChat(chat, range(1, 2));
    const draft = renderHook(() => useContextDraft({ chat }));
    await vi.waitFor(() => expect(draft.result.current.chips[0]!.sizes?.full).toBe(40));
  });
});

describe("a composer registers its chat", () => {
  const view = { kind: "projects.file", params: { path: "a.ts" } };
  const inCenter = ({ children }: { children: ReactNode }) => (
    <PaneProvider pane="center">{children}</PaneProvider>
  );

  it("while it is mounted, with its name and pane", () => {
    const draft = renderHook(() => useContextDraft({ chat, label: "Build T-64" }), {
      wrapper: inCenter,
    });
    expect(resolveTarget(view, null)).toMatchObject({ chat, label: "Build T-64", via: "center" });
    draft.unmount();
    expect(resolveTarget(view, null)).toBeNull();
  });

  it("falls back to the chat's id for a name", () => {
    renderHook(() => useContextDraft({ chat }), { wrapper: inCenter });
    expect(resolveTarget(view, null)?.label).toBe("s1");
  });
});

describe("the 10 items a message carries", () => {
  const pinnedKind = (n: number): ContextKind => ({
    kind: "page",
    label: "Pages",
    icon: FileIcon,
    search: () => [],
    pinned: {
      subscribe: () => () => {},
      get: () =>
        Array.from({ length: n }, (_, i) => ({ kind: "page", target: `p${i}`, title: `P${i}` })),
      pin: async () => {},
      unpin: async () => {},
    },
  });

  it("counts the chat's pinned items, so an add isn't reported and then dropped", () => {
    setContextKinds([lines, pinnedKind(3)]);
    for (let i = 1; i <= 7; i++) expect(addToChat(chat, range(i * 10, i * 10 + 1))).toBe("added");
    expect(addToChat(chat, range(500, 501))).toBe("full");
  });

  it("says a chat has an item that is pinned to it already", () => {
    setContextKinds([lines, pinnedKind(1)]);
    expect(addToChat(chat, { kind: "page", target: "p0", title: "P0" })).toBe("has");
  });
});

describe("Use Brief", () => {
  it("moves only the chips whose kind offers Brief", async () => {
    setContextKinds([lines, { ...lines, kind: "ticket", modes: undefined, defaultMode: "full" }]);
    const draft = renderHook(() => useContextDraft({ chat }));
    act(() => void draft.result.current.add(range(1, 2)));
    act(() => void draft.result.current.add({ kind: "ticket", target: "T-1", title: "One" }));
    act(() => draft.result.current.allBrief());
    expect(draft.result.current.chips.map((c) => [c.option.kind, c.mode])).toEqual([
      ["file", "full"],
      ["ticket", "brief"],
    ]);
  });
});

describe("sizes", () => {
  it("are asked again for a chip removed and added back", async () => {
    callVerb.mockResolvedValue({
      text: "",
      items: [
        { title: "t", tokens: 4 },
        { title: "t", tokens: 4 },
        { title: "t", tokens: 1 },
      ],
    });
    const draft = renderHook(() => useContextDraft({ chat }));
    act(() => void addToChat(chat, range(1, 2)));
    await vi.waitFor(() => expect(draft.result.current.chips[0]!.sizes?.full).toBe(4));
    const calls = callVerb.mock.calls.length;
    act(() => draft.result.current.remove("file:src/a.ts:L1-L2:p"));
    expect(draft.result.current.chips).toEqual([]);
    act(() => void addToChat(chat, range(1, 2)));
    await vi.waitFor(() => expect(callVerb.mock.calls.length).toBeGreaterThan(calls));
    await vi.waitFor(() => expect(draft.result.current.chips[0]!.sizes?.full).toBe(4));
  });
});
