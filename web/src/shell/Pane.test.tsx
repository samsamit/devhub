// @vitest-environment happy-dom
// A pane gives each distinct view its own state: switching to another session
// must not carry the previous one's draft over.

import type { FeatureView } from "@dev-hub/core/client";
import { TooltipProvider } from "@dev-hub/core/ui";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { IconButton, Pane, PANE_MIN_WIDTH, viewKey } from "./Pane.tsx";

function Draft() {
  const [text, setText] = useState("");
  return <input aria-label="Draft" value={text} onChange={(e) => setText(e.target.value)} />;
}

vi.mock("../features.ts", () => {
  const view: FeatureView = { kind: "note", title: (p) => `Note ${p.id}`, View: Draft };
  const book: FeatureView = { ...view, kind: "book", key: (p) => p.book! };
  const shellUi = {
    sidebar: [],
    views: new Map([
      ["note", view],
      ["book", book],
    ]),
  };
  return { shellUi, useShellUi: () => shellUi };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** The window as wide (false) or phone-narrow (true) for the shell's `md` query. */
const narrowWindow = (narrow: boolean) =>
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query) =>
      ({
        matches: narrow,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );

const note = (id: string) => ({ kind: "note", params: { id } });

describe("Pane", () => {
  it("keeps a view mounted while its own key stays the same, not past it", () => {
    const at = (book: string, page: string) => (
      <TooltipProvider>
        <Pane pane="right" view={{ kind: "book", params: { book, page } }} />
      </TooltipProvider>
    );
    const draft = () => screen.getByLabelText<HTMLInputElement>("Draft").value;
    const { rerender } = render(at("a", "1"));
    fireEvent.change(screen.getByLabelText("Draft"), { target: { value: "kept" } });
    rerender(at("a", "2"));
    expect(draft()).toBe("kept");
    rerender(at("b", "2"));
    expect(draft()).toBe("");
  });

  it("keeps its view at least PANE_MIN_WIDTH wide beside other panes, scrolling sideways", () => {
    narrowWindow(false);
    render(
      <TooltipProvider>
        <Pane pane="right" view={note("a")} />
      </TooltipProvider>,
    );
    const content = document.querySelector("[data-pane-content]")!;
    expect(content.className).toMatch(/\boverflow-x-auto\b/);
    expect((content.firstElementChild as HTMLElement).style.minWidth).toBe(`${PANE_MIN_WIDTH}px`);
  });

  // T-36: the frame scrolled down as well, so anything in a view past the pane's
  // height (an absolute sr-only label deep in the view's own scroller) gave the
  // pane a second vertical scrollbar beside the view's.
  it("never scrolls down itself: the view gets a clipped box of the pane's height", () => {
    narrowWindow(false);
    render(
      <TooltipProvider>
        <Pane pane="center" view={note("a")} />
      </TooltipProvider>,
    );
    const content = document.querySelector("[data-pane-content]")!;
    expect(content.className).toMatch(/\boverflow-y-hidden\b/);
    expect(content.className).not.toMatch(/\boverflow-(auto|scroll|y-auto|y-scroll)\b/);
    const box = content.firstElementChild!;
    expect(box.hasAttribute("data-pane-view")).toBe(true);
    // A containing block for the view's absolute boxes, the pane's height, cut off below.
    expect(box.className.split(/\s+/)).toEqual(
      expect.arrayContaining(["relative", "h-full", "overflow-y-clip"]),
    );
  });

  it("sets no minimum on a phone, where the pane is the screen", () => {
    narrowWindow(true);
    render(
      <TooltipProvider>
        <Pane pane="center" view={note("a")} />
      </TooltipProvider>,
    );
    const content = document.querySelector("[data-pane-content]")!;
    expect((content.firstElementChild as HTMLElement).style.minWidth).toBe("");
  });

  it("shows the shell's own agent page, which no feature registers", async () => {
    narrowWindow(false);
    // The page reads its agent through verbs; here they never answer.
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    render(
      <TooltipProvider>
        <Pane pane="center" view={{ kind: "hub.agent", params: { agent: "lead" } }} />
      </TooltipProvider>,
    );
    expect(screen.getByRole("heading", { name: "Agent: lead" })).toBeTruthy();
    expect(screen.getByLabelText("Loading the agent")).toBeTruthy();
    expect(screen.queryByText("This view isn't available")).toBeNull();
    vi.unstubAllGlobals();
  });

  it("remounts the view when its params change, and keeps it when they don't", () => {
    const show = (id: string) => (
      <TooltipProvider>
        <Pane pane="center" view={note(id)} />
      </TooltipProvider>
    );
    const { rerender } = render(show("a"));
    fireEvent.change(screen.getByLabelText("Draft"), { target: { value: "for a" } });

    rerender(show("a"));
    expect((screen.getByLabelText("Draft") as HTMLInputElement).value).toBe("for a");

    rerender(show("b"));
    expect((screen.getByLabelText("Draft") as HTMLInputElement).value).toBe("");
  });

  it("gives the move and close buttons no aria-keyshortcuts: sequences can't be said there", () => {
    render(
      <TooltipProvider>
        <Pane pane="center" view={note("a")} />
      </TooltipProvider>,
    );
    // "p x" is a sequence; aria-keyshortcuts="P X" would mean P or X.
    expect(screen.getByLabelText("Close").hasAttribute("aria-keyshortcuts")).toBe(false);
    expect(screen.getByLabelText("Move to right pane").hasAttribute("aria-keyshortcuts")).toBe(
      false,
    );
  });

  it("says a one-chord shortcut in aria-keyshortcuts", () => {
    render(
      <TooltipProvider>
        <IconButton label="Toggle" shortcut="mod+b">
          x
        </IconButton>
      </TooltipProvider>,
    );
    expect(screen.getByLabelText("Toggle").getAttribute("aria-keyshortcuts")).toMatch(
      /^(Meta|Control)\+B$/,
    );
  });

  it("keys views by kind and params, whatever the params' order", () => {
    expect(viewKey({ kind: "x", params: { a: "1", b: "2" } })).toBe(
      viewKey({ kind: "x", params: { b: "2", a: "1" } }),
    );
    expect(viewKey(note("a"))).not.toBe(viewKey(note("b")));
    expect(viewKey(note("a"))).not.toBe(viewKey({ kind: "other", params: { id: "a" } }));
  });
});
