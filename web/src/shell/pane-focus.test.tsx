// @vitest-environment happy-dom
// Which pane back and forward act on (docs/specs/pane-history.md 4, 5): the
// whole shell, pressed and typed into as a person does.

import {
  closeView,
  followViewRequests,
  getActivePane,
  isMac,
  layoutStore,
  openView,
  type HubListener,
} from "@dev-hub/core/client";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { App } from "../App.tsx";
import { shellUi } from "../features.ts";

const note = (id: string) => ({ kind: "note", params: { id } });
const shown = () => {
  const { center, right } = layoutStore.getState().views;
  return [center?.params.id ?? null, right?.params.id ?? null];
};
const pane = (id: "center" | "right") => document.querySelector(`[data-pane="${id}"]`)!;
const press = (el: Element, button = 0) =>
  act(() => void fireEvent.pointerDown(el, { button, pointerType: "mouse" }));
/** A key as the page gets it; whether the browser may still act on it. */
const key = (init: KeyboardEventInit, el: Element = document.body) =>
  fireEvent.keyDown(el, { ...init });
const mod = isMac ? { metaKey: true } : { ctrlKey: true };
const back = { key: "[", code: "BracketLeft", ...mod };

beforeEach(() => {
  shellUi.views = new Map([
    [
      "note",
      {
        kind: "note",
        title: (p) => `Note ${p.id}`,
        View: ({ params }) => (
          <div>
            <button type="button" onClick={() => openView(note(`${params.id}-chip`), "right")}>
              {`Chip ${params.id}`}
            </button>
            <textarea aria-label={`Field ${params.id}`} />
          </div>
        ),
      },
    ],
  ]);
  shellUi.sidebarTop = [
    { id: "row", order: 1, Row: () => <button onClick={() => openView(note("row"))}>Row</button> },
  ];
  for (const id of ["a", "b"]) openView(note(id));
  for (const id of ["x", "y"]) openView(note(id), "right");
  render(<App />);
  press(pane("center"));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  closeView("center");
  closeView("right");
  shellUi.views = new Map();
  shellUi.sidebarTop = [];
});

it("acts on the pane last pressed, its header too, and marks that one", () => {
  press(pane("right").querySelector("header")!);
  expect(document.querySelector("[data-focused-pane]")?.closest("[data-pane]")).toBe(pane("right"));
  expect(key(back)).toBe(false);
  expect(shown()).toEqual(["b", "x"]);
  // While typing too, in the pane typed in.
  const field = screen.getByRole("textbox", { name: "Field b" });
  act(() => field.focus());
  expect(key(back, field)).toBe(false);
  expect(shown()).toEqual(["a", "x"]);
});

it("takes ⌘[ at a pane's start and when held, so the browser doesn't step as well", () => {
  key(back);
  expect(shown()[0]).toBe("a");
  for (let i = 0; i < 5; i++) expect(key(back)).toBe(false);
  expect(key({ ...back, repeat: true })).toBe(false);
  expect(key({ key: "]", code: "BracketRight", ...mod })).toBe(false);
  expect(shown()).toEqual(["b", "y"]);
});

it("takes Alt+[ outside a field and leaves it to the field inside one", () => {
  const alt = { key: "“", code: "BracketLeft", altKey: true };
  expect(key(alt, screen.getByRole("textbox", { name: "Field b" }))).toBe(true);
  expect(shown()[0]).toBe("b");
  expect(key(alt)).toBe(false);
  expect(shown()[0]).toBe("a");
});

it("a mouse's side button neither moves focus nor steps: the browser's Back does", () => {
  press(pane("right"), 3);
  expect(getActivePane()).toBe("center");
  expect(fireEvent.mouseDown(pane("right"), { button: 3 })).toBe(false);
  expect(fireEvent.mouseUp(pane("right"), { button: 3 })).toBe(true);
  expect(shown()).toEqual(["b", "y"]);
});

it("opening from the sidebar focuses where it opens; a chip or an agent's view doesn't", () => {
  press(pane("right"));
  const row = screen.getByRole("button", { name: "Row" });
  press(row);
  fireEvent.click(row);
  expect(getActivePane()).toBe("center");

  // Also one that is shown already.
  press(pane("right"));
  press(row);
  fireEvent.click(row);
  expect(getActivePane()).toBe("center");

  const chip = screen.getByRole("button", { name: "Chip row" });
  press(chip);
  fireEvent.click(chip);
  expect(shown()).toEqual(["row", "row-chip"]);
  expect(getActivePane()).toBe("center");

  let hub: HubListener | undefined;
  const stop = followViewRequests((l) => {
    hub = l;
    return () => {};
  });
  press(row);
  act(() => hub!.onEvent({ type: "hub.openView", ...note("agent") }));
  expect(shown()).toEqual(["row", "agent"]);
  expect(getActivePane()).toBe("center");
  stop();
});

it("closing the right pane focuses the center, and p r or a button brings its view back", async () => {
  press(pane("right"));
  fireEvent.click(pane("right").querySelector('[aria-label="Close"]')!);
  expect(getActivePane()).toBe("center");
  expect(document.querySelector("[data-focused-pane]")).toBeNull();
  // Not in its field, where the keys would be typed.
  await vi.waitFor(() => expect(pane("center").contains(document.activeElement)).toBe(true));
  expect(document.activeElement?.tagName).not.toBe("TEXTAREA");
  expect(screen.getByRole("button", { name: "Reopen right pane" })).toBeTruthy();
  key({ key: "p" });
  key({ key: "r" });
  expect(shown()).toEqual(["b", "y"]);
  await vi.waitFor(() => expect(getActivePane()).toBe("right"));
});

it("moving a view takes focus along", async () => {
  fireEvent.click(screen.getByRole("button", { name: "Move to right pane" }));
  expect(shown()).toEqual(["y", "b"]);
  await vi.waitFor(() => expect(getActivePane()).toBe("right"));
});

it("a press inside a framed page focuses its pane", async () => {
  const frame = pane("right")
    .querySelector("[data-pane-view]")!
    .appendChild(document.createElement("iframe"));
  vi.spyOn(document, "activeElement", "get").mockReturnValue(frame);
  fireEvent.blur(window);
  await act(() => new Promise((resolve) => setTimeout(resolve)));
  vi.restoreAllMocks();
  frame.remove();
  expect(getActivePane()).toBe("right");
});

it("names the keys on the focused pane's buttons only", () => {
  press(pane("right"));
  const keys = (id: "center" | "right") =>
    pane(id).querySelector('[aria-label="Back in this pane"]')!.getAttribute("aria-keyshortcuts");
  expect(keys("right")).toMatch(/\+\[ Alt\+\[$/);
  expect(keys("center")).toBeNull();
});

it("on a phone the pane on screen is the focused one", () => {
  cleanup();
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  render(<App />);
  expect(getActivePane()).toBe("right");
  expect(document.querySelector("[data-focused-pane]")).toBeNull();
  // At its start, Back shows what it covers instead of leaving dev-hub.
  const right = shown()[1];
  const { back: steps } = layoutStore.getSteps("right");
  act(() => {
    for (let i = 0; i <= steps.length; i++) layoutStore.back("right");
  });
  expect(getActivePane()).toBe("center");
  expect(layoutStore.getBackCount()).toBe(layoutStore.getSteps("center").back.length);
  fireEvent.click(screen.getByRole("button", { name: "Show right pane" }));
  act(() => {
    for (const _ of steps) layoutStore.forward("right");
  });
  expect(shown()[1]).toBe(right);
  // What it covers can't be reached.
  expect(pane("center").closest("[inert]")).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Hide right pane" }));
  expect(getActivePane()).toBe("center");
  fireEvent.click(screen.getByRole("button", { name: "Show right pane" }));
  // A view moved to the center is the one shown.
  fireEvent.click(screen.getByRole("button", { name: "Move to center" }));
  expect(shown()).toEqual(["y", "b"]);
  expect(getActivePane()).toBe("center");
});
