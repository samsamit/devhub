// Which chat a view's "Add to chat" goes to (docs/specs/context-picker.md 4):
// the composer picking, the chat whose chip opened the view, the chat shown in
// the center, else none.

import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { ViewRef } from "./feature-ui.ts";
import { clearChatDraft } from "./chat-drafts.ts";
import { backToChat } from "./add-to-chat.ts";
import {
  forgetChatTargets,
  forgetOpenedFrom,
  setCoveredPane,
  openedFrom,
  recordOpenedFrom,
  registerComposer,
  resolveTarget,
} from "./chat-targets.ts";

const file: ViewRef = {
  kind: "projects.file",
  params: { project: "p", path: "a.ts", from: "1", to: "2" },
};
const other: ViewRef = { kind: "projects.file", params: { project: "p", path: "b.ts" } };
const s1 = { kind: "session", id: "s1" } as const;
const s2 = { kind: "session", id: "s2" } as const;
const r1 = { kind: "room", id: "r1" } as const;

beforeEach(forgetChatTargets);

describe("the target of an add", () => {
  it("is none without a picking composer, an opener or a chat in the center", () => {
    registerComposer({ chat: s1, label: "Right chat", pane: "right" });
    expect(resolveTarget(file, null)).toBeNull();
  });

  it("is the chat shown in the center", () => {
    registerComposer({ chat: s1, label: "Center chat", pane: "center" });
    expect(resolveTarget(file, null)).toMatchObject({
      chat: s1,
      label: "Center chat",
      via: "center",
    });
  });

  it("prefers the chat whose chip opened the view over the center's", () => {
    registerComposer({ chat: s1, label: "Center chat", pane: "center" });
    recordOpenedFrom(file, {
      chat: s2,
      label: "Other chat",
      view: { kind: "session", params: { id: "s2" } },
    });
    expect(resolveTarget(file, null)).toMatchObject({ chat: s2, via: "opener" });
    // Another view was opened by no chip: the center's chat.
    expect(resolveTarget(other, null)).toMatchObject({ chat: s1, via: "center" });
  });

  it("prefers the composer picking over both", () => {
    registerComposer({ chat: s1, label: "Center chat", pane: "center" });
    registerComposer({ chat: r1, label: "The room", pane: "right" });
    recordOpenedFrom(file, { chat: s2, label: "Other chat", view: null });
    expect(resolveTarget(file, { target: { chat: r1, label: "The room" } })).toMatchObject({
      chat: r1,
      label: "The room",
      via: "picking",
      mounted: true,
    });
  });

  it("knows whether the chat is on screen", () => {
    recordOpenedFrom(file, { chat: s2, label: "Other chat", view: null });
    expect(resolveTarget(file, null)).toMatchObject({ mounted: false });
    const off = registerComposer({ chat: s2, label: "Other chat", pane: "right" });
    expect(resolveTarget(file, null)).toMatchObject({ mounted: true });
    off();
    expect(resolveTarget(file, null)).toMatchObject({ mounted: false });
  });

  it("forgets a composer that went away", () => {
    const off = registerComposer({ chat: s1, label: "Center chat", pane: "center" });
    off();
    expect(resolveTarget(file, null)).toBeNull();
  });

  it("keeps only the latest opener for a view, and a bounded number of views", () => {
    recordOpenedFrom(file, { chat: s1, label: "A", view: null });
    recordOpenedFrom(file, { chat: s2, label: "B", view: null });
    expect(openedFrom(file)?.label).toBe("B");
    for (let i = 0; i < 80; i++) {
      recordOpenedFrom(
        { kind: "x", params: { i: String(i) } },
        { chat: s1, label: "A", view: null },
      );
    }
    expect(openedFrom(file)).toBeUndefined();
  });

  it("forgets an opener when the view is opened some other way", () => {
    recordOpenedFrom(file, { chat: s2, label: "Other chat", view: null });
    forgetOpenedFrom(file);
    expect(resolveTarget(file, null)).toBeNull();
  });

  it("forgets the openers of a chat that is gone", () => {
    recordOpenedFrom(file, { chat: s2, label: "Other chat", view: null });
    recordOpenedFrom(other, { chat: s1, label: "Kept", view: null });
    clearChatDraft(s2);
    expect(resolveTarget(file, null)).toBeNull();
    expect(resolveTarget(other, null)).toMatchObject({ chat: s1 });
  });

  it("does not count a chat under a covering pane as on screen, and uncovers it to go back", () => {
    const uncover = vi.fn();
    registerComposer({ chat: s1, label: "Center chat", pane: "center" });
    setCoveredPane("center", uncover);
    const target = resolveTarget(file, null)!;
    expect(target).toMatchObject({ chat: s1, mounted: false, pane: "center" });
    expect(backToChat(target, "right")).toBe(true);
    expect(uncover).toHaveBeenCalledOnce();
    setCoveredPane(null);
    expect(resolveTarget(file, null)).toMatchObject({ mounted: true });
  });
});
