// @vitest-environment happy-dom
// The file view's Add bar (docs/specs/context-picker.md 4): the marked lines,
// the chat they go to (picking, opener, center, none), the add itself, Back to
// chat, Copy link, Clear and the From/To fields.

import {
  addToChat,
  closeView,
  forgetChatTargets,
  layoutStore,
  linesHash,
  openView,
  readKeptChips,
  recordOpenedFrom,
  setContextKinds,
  setCoveredPane,
  registerComposer,
  resetChatDrafts,
  startPicking,
  stopPicking,
  type ContextChat,
  type PickSession,
} from "@dev-hub/core/client";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { FileView } from "./FileView.tsx";
import { filesContext } from "./lines.ts";

const callVerb = vi.hoisted(() => vi.fn());
vi.mock("@dev-hub/core/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dev-hub/core/client")>()),
  callVerb,
  listenToHub: () => () => {},
}));

const lines = Array.from({ length: 80 }, (_, i) => `line ${i + 1}`);
const text = lines.join("\n");
const s1: ContextChat = { kind: "session", id: "s1" };
const s2: ContextChat = { kind: "session", id: "s2" };
const params = { project: "p1", path: "src/a.ts", from: "10", to: "24" };
const fileRef = { kind: "projects.file", params };
const chatView = { kind: "sessions.chat", params: { id: "s2" } };

const show = async (more: Record<string, string> = {}, source = text) => {
  callVerb.mockImplementation(async (name: string) =>
    name === "projects.readFile"
      ? {
          path: "a.ts",
          absolute: "/w/a.ts",
          size: 700,
          text: source,
          truncated: false,
          binary: false,
        }
      : name === "projects.editor"
        ? { editor: null }
        : { projects: [] },
  );
  const view = render(<FileView params={{ ...params, ...more }} pane="right" />);
  await vi.waitFor(() => expect(view.container.querySelector("[data-line]")).not.toBeNull());
  return view;
};
const gutter = (root: HTMLElement, n: number) =>
  root.querySelector<HTMLElement>(`[data-line="${n}"] [data-gutter]`)!;
const status = () => screen.getByRole("status").textContent;
const kept = (chat: ContextChat) => readKeptChips(chat);

beforeEach(() => {
  resetChatDrafts();
  forgetChatTargets();
  closeView("center");
  closeView("right");
  setContextKinds([filesContext]);
});
afterEach(() => {
  setContextKinds([]);
  stopPicking();
  cleanup();
  callVerb.mockReset();
});

describe("the marked lines", () => {
  it("name the cited lines, then the ones marked", async () => {
    const { container } = await show();
    expect(screen.getByRole("group", { name: "Add lines to a chat" }).textContent).toContain(
      "Cited lines 10–24",
    );
    fireEvent.click(gutter(container, 12));
    fireEvent.click(gutter(container, 18), { shiftKey: true });
    expect(screen.getByRole("button", { name: /^Lines 12–18/ })).toBeTruthy();
    expect(status()).toBe("Lines 12–18 selected");
  });

  it("start as one cited line, named as one", async () => {
    await show({ from: "7", to: "7" });
    expect(screen.getByRole("button", { name: /^Cited line 7/ })).toBeTruthy();
  });

  it("clear to nothing, which can't be added or copied", async () => {
    await show();
    registerComposer({ chat: s1, label: "Build", pane: "center" });
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(status()).toBe("No lines selected");
    expect(screen.getByRole("button", { name: "Copy link" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: /^Add to/ })).toHaveProperty("disabled", true);
  });

  it("are set by number in a popover, the keyboard way: a field is taken on Enter or when left", async () => {
    await show();
    fireEvent.click(screen.getByRole("button", { name: /Choose the lines by number/ }));
    const from = await screen.findByLabelText("From");
    const to = screen.getByLabelText("To");
    const trigger = (name: RegExp) => screen.getByRole("button", { name, hidden: true });
    fireEvent.change(from, { target: { value: "30" } });
    fireEvent.blur(from);
    fireEvent.change(to, { target: { value: "33" } });
    fireEvent.keyDown(to, { key: "Enter" });
    await waitFor(() => expect(trigger(/^Lines 30–33/)).toBeTruthy());
    // A From past To moves To with it.
    fireEvent.change(from, { target: { value: "40" } });
    fireEvent.blur(from);
    expect(trigger(/^Line 40/)).toBeTruthy();
    // Nothing outside the file is taken: the field goes back.
    fireEvent.change(to, { target: { value: "500" } });
    fireEvent.blur(to);
    expect(trigger(/^Line 40/)).toBeTruthy();
    expect((to as HTMLInputElement).value).toBe("40");
  });

  it("don't move the other end while a number is typed digit by digit", async () => {
    await show({ from: "12", to: "18" });
    fireEvent.click(screen.getByRole("button", { name: /Choose the lines by number/ }));
    const to = await screen.findByLabelText("To");
    fireEvent.change(to, { target: { value: "3" } });
    fireEvent.change(to, { target: { value: "30" } });
    expect(screen.getByRole("button", { name: /^Cited lines 12–18/, hidden: true })).toBeTruthy();
    fireEvent.blur(to);
    expect(screen.getByRole("button", { name: /^Lines 12–30/, hidden: true })).toBeTruthy();
  });
});

describe("the chat they go to", () => {
  it("is none without a chat: Add is off with a hint, and Copy link still works", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await show();
    expect(screen.getByRole("button", { name: "Add to chat" })).toHaveProperty("disabled", true);
    expect(screen.getByText("Open a chat to add these lines")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    expect(writeText).toHaveBeenCalledWith("devhub:file/src/a.ts:L10-L24?project=p1");
    await waitFor(() => expect(status()).toContain("Copied"));
  });

  it("is the chat in the center", async () => {
    registerComposer({ chat: s1, label: "Build T-64", pane: "center" });
    await show();
    expect(screen.getByRole("button", { name: 'Add to "Build T-64"' })).toBeTruthy();
  });

  it("is the chat whose chip opened the view, before the center's", async () => {
    registerComposer({ chat: s1, label: "Center chat", pane: "center" });
    recordOpenedFrom(fileRef, { chat: s2, label: "Opener chat", view: chatView });
    await show();
    expect(screen.getByRole("button", { name: 'Add to "Opener chat"' })).toBeTruthy();
  });

  it("is the composer that is picking, before both", async () => {
    registerComposer({ chat: s1, label: "Center chat", pane: "center" });
    recordOpenedFrom(fileRef, { chat: s2, label: "Opener chat", view: chatView });
    await show();
    const session: PickSession = {
      target: { chat: { kind: "room", id: "r1" }, label: "The room" },
      accepts: () => true,
      has: () => false,
      toggle: () => "added",
    };
    act(() => startPicking(session));
    expect(screen.getByRole("button", { name: 'Add to "The room"' })).toBeTruthy();
  });
});

describe("Add", () => {
  it("puts the lines into the chat's draft as a chip with their hash, and says so", async () => {
    registerComposer({ chat: s1, label: "Build T-64", pane: "center" });
    await show();
    fireEvent.click(screen.getByRole("button", { name: 'Add to "Build T-64"' }));
    const [chip] = kept(s1);
    expect(chip!.option).toMatchObject({
      kind: "file",
      target: "src/a.ts:L10-L24",
      params: { project: "p1", h: linesHash(lines.slice(9, 24)) },
    });
    expect(chip!.mode).toBe("full");
    expect(status()).toBe("Added lines 10–24 to Build T-64");
    expect(screen.getByText("Added to Build T-64")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back to chat" })).toBeNull();
  });

  it("says when the chat has them already, and when the message is full", async () => {
    registerComposer({ chat: s1, label: "Build", pane: "center" });
    await show();
    fireEvent.click(screen.getByRole("button", { name: 'Add to "Build"' }));
    fireEvent.click(screen.getByRole("button", { name: 'Add to "Build"' }));
    expect(screen.getByRole("alert").textContent).toContain("already has");
    for (let i = 1; i <= 9; i++) {
      addToChat(s1, { kind: "ticket", target: `T-${i}`, title: `T-${i}` });
    }
    fireEvent.click(gutter(document.body, 28));
    fireEvent.click(screen.getByRole("button", { name: 'Add to "Build"' }));
    expect(screen.getByRole("alert").textContent).toBe("This message already has 10 items");
  });

  it("refuses more than 40,000 characters, rather than cutting them", async () => {
    registerComposer({ chat: s1, label: "Build", pane: "center" });
    const long = Array.from({ length: 80 }, () => "x".repeat(700)).join("\n");
    await show({ from: "1", to: "80" }, long);
    fireEvent.click(screen.getByRole("button", { name: 'Add to "Build"' }));
    expect(screen.getByRole("alert").textContent).toMatch(/one message carries 40,000/);
    expect(kept(s1)).toEqual([]);
  });

  it("leaves room for the server's heading and notes in the 40,000", async () => {
    registerComposer({ chat: s1, label: "Build", pane: "center" });
    // 57 lines come to about 39,730 characters numbered; with the heading and notes, over.
    const near = Array.from({ length: 57 }, () => "x".repeat(690)).join("\n");
    await show({ from: "1", to: "57" }, near);
    fireEvent.click(screen.getByRole("button", { name: 'Add to "Build"' }));
    expect(screen.getByRole("alert").textContent).toMatch(/one message carries 40,000/);
  });

  it("keeps lines added to a chat that is not on screen for when it is back, with Back to chat", async () => {
    openView(chatView, "right");
    openView(fileRef, "right");
    recordOpenedFrom(fileRef, { chat: s2, label: "Opener chat", view: chatView });
    await show();
    fireEvent.click(screen.getByRole("button", { name: 'Add to "Opener chat"' }));
    expect(kept(s2)).toHaveLength(1);
    // The chat was replaced in the right pane: one step back shows it again.
    fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));
    expect(layoutStore.getState().views.right).toEqual(chatView);
  });

  it("opens the chat in the center when a step back would not return to it", async () => {
    const elsewhere = { kind: "sessions.chat", params: { id: "elsewhere" } };
    openView(fileRef, "right");
    recordOpenedFrom(fileRef, { chat: s2, label: "Opener chat", view: elsewhere });
    await show();
    fireEvent.click(screen.getByRole("button", { name: 'Add to "Opener chat"' }));
    fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));
    expect(layoutStore.getState().views.center).toEqual(elsewhere);
    expect(layoutStore.getState().views.right).toEqual(fileRef);
  });

  it("offers no way back when the chat is on screen", async () => {
    recordOpenedFrom(fileRef, { chat: s2, label: "Opener chat", view: chatView });
    registerComposer({ chat: s2, label: "Opener chat", pane: "center" });
    await show();
    fireEvent.click(screen.getByRole("button", { name: 'Add to "Opener chat"' }));
    expect(screen.queryByRole("button", { name: "Back to chat" })).toBeNull();
  });
});

describe("a chat under the right pane (a phone)", () => {
  it("is away: the add is seen, and Back to chat shows it by uncovering it", async () => {
    const uncover = vi.fn();
    registerComposer({ chat: s1, label: "Build", pane: "center" });
    setCoveredPane("center", uncover);
    await show();
    fireEvent.click(screen.getByRole("button", { name: 'Add to "Build"' }));
    expect(screen.getByText("Added to Build")).toBeTruthy();
    expect(kept(s1)).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));
    expect(uncover).toHaveBeenCalledOnce();
  });
});

describe("a long chat name", () => {
  it("is cut in the button, whole in its name", async () => {
    const title = `${"A very long title ".repeat(6)}end`;
    registerComposer({ chat: s1, label: title, pane: "center" });
    await show();
    const button = screen.getByRole("button", { name: `Add to "${title}"` });
    expect(button.querySelector("span")!.className).toContain("truncate");
  });
});

describe("the project", () => {
  it("is named when it differs from the chat's", async () => {
    registerComposer({ chat: s1, label: "Build", pane: "center", project: "other" });
    await show();
    expect(
      screen.getByText(
        /These lines are from .*; Build works in .*\. They go with their project named\./,
      ),
    ).toBeTruthy();
  });

  it("goes in the copied link unless the chat is in it already", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    registerComposer({ chat: s1, label: "Build", pane: "center", project: "p1" });
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    expect(writeText).toHaveBeenCalledWith("devhub:file/src/a.ts:L10-L24");
  });
});

describe("narrow", () => {
  it("names Copy link and Clear for assistive tech and a tooltip, as icons below the width", async () => {
    await show();
    for (const name of ["Copy link", "Clear"]) {
      const button = screen.getByRole("button", { name });
      expect(button.className).toContain("@max-[26rem]:px-2");
      expect(button.querySelector("span")?.className).toContain("@max-[26rem]:hidden");
    }
  });
});

describe("pick mode on the heading", () => {
  const heading = (root: HTMLElement) =>
    JSON.parse(root.querySelector("[data-context]")!.getAttribute("data-context")!);

  it("picks the marked lines of a ranged view as a line chip", async () => {
    const { container } = await show();
    fireEvent.click(gutter(container, 12));
    expect(heading(container)).toMatchObject({
      kind: "file",
      target: "src/a.ts:L12",
      params: { project: "p1", h: linesHash([lines[11]!]) },
    });
    expect(heading(container).insert).toBeUndefined();
  });

  it("names the marked lines in its heading, not the cited ones", async () => {
    const { container } = await show();
    expect(container.querySelector("h2")!.textContent).toContain(":10–24");
    fireEvent.click(gutter(container, 12));
    expect(container.querySelector("h2")!.textContent).toContain(":12");
    expect(container.querySelector("h2")!.textContent).not.toContain("10–24");
  });

  it("stays @path for a view of the whole file", async () => {
    const { container } = await show({ from: "", to: "" });
    expect(heading(container)).toMatchObject({ target: "src/a.ts", insert: "@src/a.ts" });
  });
});
