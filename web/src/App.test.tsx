// @vitest-environment happy-dom
// The wide shell's panel handles. react-resizable-panels finds a drag's
// separator from the laid-out handles; one with display:none breaks that, and
// the sidebar's edge could no longer be dragged. So the right pane's handle,
// while that pane is empty, is disabled and invisible but stays laid out.
// And the phone's sheet: opening it doesn't put focus in the search field.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { App } from "./App.tsx";
import { shellUi } from "./features.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  shellUi.sidebarTop = [];
  shellUi.commands = [];
});

it("keeps an empty right pane's handle laid out, disabled and invisible", () => {
  render(<App />);
  const sidebar = screen.getByRole("separator", { name: "Resize sidebar" });
  const right = screen.getByRole("separator", { name: "Resize right pane", hidden: true });
  expect(sidebar.getAttribute("aria-disabled")).not.toBe("true");
  expect(right.className.split(/\s+/)).not.toContain("hidden");
  expect(right.className.split(/\s+/)).toContain("invisible");
  expect(right.getAttribute("aria-disabled") ?? right.dataset.disabled).toBeTruthy();
});

it("opens the phone's sheet with focus on the New button, not in the search field above it", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  shellUi.sidebarTop = [{ id: "search", order: -10, Row: () => <input aria-label="Search" /> }];
  shellUi.commands = [
    { id: "a.new", title: "New thing", group: "G", create: { label: "Thing" }, run: () => {} },
  ];
  render(<App />);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Open sidebar" })));
  await vi.waitFor(() =>
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "New thing" })),
  );
});

it("closes the phone's sheet when an entry of the New menu is chosen, and runs it", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const ran: string[] = [];
  const make = (id: string, label: string) => ({
    id,
    title: `New ${label}`,
    group: "G",
    create: { label },
    run: () => void ran.push(id),
  });
  shellUi.commands = [make("a.new", "Alpha"), make("b.new", "Beta")];
  render(<App />);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Open sidebar" })));
  const trigger = await screen.findByRole("button", { name: "New" });
  await act(async () => {
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
  });
  // The menu opening leaves the sheet open.
  expect(document.querySelector("[data-shell-sidebar]")).not.toBeNull();
  await act(async () => fireEvent.click(await screen.findByRole("menuitem", { name: "Beta" })));
  await vi.waitFor(() => expect(ran).toEqual(["b.new"]));
  await vi.waitFor(() => expect(document.querySelector("[data-shell-sidebar]")).toBeNull());
});

// The page never scrolls (T-11): the shell is the viewport, clipped and
// positioned, and its scrollers are positioned, so an absolutely placed piece
// (an `sr-only` label far down the sidebar) can't grow the page. `pnpm shots`
// checks the real layout in a browser; this keeps the structure from drifting.
// The pane frame scrolls sideways only (T-36) and stays one of them.
const classes = (el: Element | null) => el?.className.split(/\s+/) ?? [];
const scrollers = () =>
  [...document.querySelectorAll("[data-shell-root] *")].filter((el) =>
    classes(el).some((c) => /^overflow-([xy]-)?auto$/.test(c)),
  );

it.each([
  ["wide", false],
  ["phone", true],
])("keeps the %s shell to the viewport with positioned scrollers", (_, narrow) => {
  vi.stubGlobal("matchMedia", () => ({
    matches: narrow,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  render(<App />);
  const root = document.querySelector("[data-shell-root]");
  expect(classes(root)).toEqual(expect.arrayContaining(["relative", "h-dvh", "overflow-clip"]));
  const own = scrollers();
  expect(own.length).toBeGreaterThan(0);
  for (const el of own) {
    expect(classes(el)).toEqual(expect.arrayContaining(["relative", "min-h-0"]));
  }
});
