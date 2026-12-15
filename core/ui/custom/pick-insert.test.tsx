// @vitest-environment happy-dom
// Pick mode's two ways to take an item (docs/specs/context-picker.md 1): text
// the item says to insert (a file's `@path`, only into a composer of its
// project) or a chip (lines of a file go to any chat); and a kind's own modes.

import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import { FileIcon } from "lucide-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { resetChatDrafts } from "../../client/chat-drafts.ts";
import {
  addToChat,
  currentPicking,
  setContextKinds,
  stopPicking,
  useContextDraft,
  type ContextKind,
  type ContextOption,
} from "../../client/context.ts";
import { TooltipProvider } from "../components/tooltip.tsx";
import { ContextChips, modesFor, useContextPick } from "./ContextPicker.tsx";

vi.mock("../../client/call-verb.ts", () => ({
  callVerb: () => Promise.reject(new Error("offline")),
}));

const lines: ContextKind = {
  kind: "file",
  label: "Lines",
  icon: FileIcon,
  search: () => [],
  defaultMode: "full",
  recent: false,
  modes: [
    { mode: "full", label: "Lines", hint: "The text, numbered" },
    { mode: "link", label: "Link only", hint: "Just the link" },
  ],
};
const path: ContextOption = {
  kind: "file",
  target: "src/a.ts",
  params: { project: "p1" },
  title: "src/a.ts",
  insert: "@src/a.ts",
};
const range: ContextOption = {
  kind: "file",
  target: "src/a.ts:L2-L4",
  params: { project: "p1", h: "abc" },
  title: "src/a.ts:2–4",
};

const chat = { kind: "session" as const, id: "s1" };

function picker(scope: { project?: string }, onInsert?: (text: string) => void) {
  const view = renderHook(() => {
    const draft = useContextDraft({ chat, label: "Build" });
    return { draft, pick: useContextPick({ draft, scope, onInsert }) };
  });
  act(() => view.result.current.pick.toggle());
  return { view, session: currentPicking()! };
}

beforeEach(() => {
  resetChatDrafts();
  setContextKinds([lines]);
});
afterEach(() => {
  stopPicking();
  cleanup();
  setContextKinds([]);
});

describe("an item with text to insert", () => {
  it("goes into a composer of its own project as text, not a chip", () => {
    const onInsert = vi.fn();
    const { view, session } = picker({ project: "p1" }, onInsert);
    expect(session.accepts(path)).toBe(true);
    expect(session.has(path)).toBe(false);
    expect(session.toggle(path)).toBe("added");
    expect(onInsert).toHaveBeenCalledWith("@src/a.ts");
    expect(view.result.current.draft.chips).toEqual([]);
  });

  it("is refused by a composer of another project, one with no project, or one that can't insert", () => {
    expect(picker({ project: "p2" }, vi.fn()).session.accepts(path)).toBe(false);
    stopPicking();
    expect(picker({}, vi.fn()).session.accepts(path)).toBe(false);
    stopPicking();
    expect(picker({ project: "p1" }).session.accepts(path)).toBe(false);
  });
});

describe("lines of a file", () => {
  it("go to any chat as a chip, in the kind's own mode", () => {
    const { view, session } = picker({ project: "other" });
    expect(session.accepts(range)).toBe(true);
    act(() => void session.toggle(range));
    expect(view.result.current.draft.chips.map((c) => [c.option.target, c.mode])).toEqual([
      ["src/a.ts:L2-L4", "full"],
    ]);
    expect(session.has(range)).toBe(true);
    let result: string | undefined;
    act(() => void (result = session.toggle(range)));
    expect(result).toBe("removed");
  });

  it("go to a composer with no project too", () => {
    expect(picker({}).session.accepts(range)).toBe(true);
  });

  it("are refused while their kind isn't running", () => {
    setContextKinds([]);
    expect(picker({ project: "p1" }, vi.fn()).session.accepts(range)).toBe(false);
  });
});

describe("a kind's own modes", () => {
  it("limit the modes a chip offers, and word them", () => {
    expect(modesFor(lines, undefined).map((m) => m.label)).toEqual(["Lines", "Link only"]);
    expect(modesFor(undefined, undefined).map((m) => m.mode)).toEqual(["brief", "full", "link"]);
    expect(modesFor(undefined, true).map((m) => m.mode)).toEqual(["changes", "brief", "full"]);
  });

  it("show on the chip as the kind words them", () => {
    function Chips() {
      const draft = useContextDraft({ chat });
      return <ContextChips draft={draft} />;
    }
    addToChat(chat, range);
    render(
      <TooltipProvider>
        <Chips />
      </TooltipProvider>,
    );
    expect(screen.getByRole("button", { name: /How .* goes: Lines/ })).toBeTruthy();
  });
});
