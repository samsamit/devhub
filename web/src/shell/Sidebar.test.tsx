// @vitest-environment happy-dom
// The sidebar: a `fill` section scrolls on its own so the sections after it
// keep their headers in view, its edges fading while rows sit past them,
// and an entry showing its view is marked current.

import { creators, layoutStore, type FeatureCommand } from "@dev-hub/core/client";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { installedUis, registerFeatureUis, shellUi } from "../features.ts";
import { focusInSidebar } from "./focus.ts";
import { Sidebar } from "./Sidebar.tsx";

afterEach(() => {
  cleanup();
  shellUi.sidebar = [];
  shellUi.sidebarTop = [];
  shellUi.sidebarFoot = [];
  shellUi.commands = [];
});

it("pins the features' foot rows under the sections, in order", () => {
  shellUi.sidebar = [{ id: "list", title: "List", Section: () => <p>Rows</p> }];
  shellUi.sidebarFoot = [
    { id: "b", order: 20, Row: () => <p>Second</p> },
    { id: "a", order: 10, Row: () => <p>First</p> },
  ];
  shellUi.sidebarFoot.sort((x, y) => (x.order ?? 0) - (y.order ?? 0));
  const { container } = render(<Sidebar />);
  const foot = container.querySelector("[data-sidebar-foot]")!;
  expect(foot.textContent).toBe("FirstSecond");
  expect(foot.className).toContain("mt-auto");
  expect(screen.getByRole("heading", { name: "List" }).compareDocumentPosition(foot)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  shellUi.sidebarFoot = [];
  const again = render(<Sidebar />);
  expect(again.container.querySelector("[data-sidebar-foot]")).toBeNull();
});

it("scrolls a fill section on its own and leaves the others whole", () => {
  shellUi.sidebar = [
    { id: "list", title: "List", fill: true, Section: () => <p>Many rows</p> },
    { id: "after", title: "After", Section: () => <p>One entry</p> },
  ];
  const { container } = render(<Sidebar />);
  const list = container.querySelector('[data-sidebar-section="list"]')!;
  const after = container.querySelector('[data-sidebar-section="after"]')!;
  expect(list.querySelector("[data-sidebar-scroll]")?.textContent).toBe("Many rows");
  expect(list.querySelector("h2")?.closest("[data-sidebar-scroll]")).toBeNull();
  expect(list.querySelector("[data-sidebar-scroll]")?.className).toContain("scroll-fade-y");
  expect(after.querySelector("[data-sidebar-scroll]")).toBeNull();
  expect(after.className).toMatch(/shrink-0/);
});

// One scroll area (T-30): a scroll box is positioned, so an absolutely placed
// piece inside it (a row's `sr-only` label) scrolls and clips with it instead
// of growing the shell's scroller around the sidebar into a second scrollbar.
// `pnpm shots` counts the sidebar's scrollers in a real browser.
it("positions every scroll box, so its rows' labels can't scroll the panel around it", () => {
  shellUi.sidebar = [{ id: "list", title: "List", fill: true, Section: () => <p>Many rows</p> }];
  const { container } = render(<Sidebar />);
  const boxes = [...container.querySelectorAll("[data-sidebar-scroll]")];
  expect(boxes.length).toBeGreaterThan(0);
  for (const box of boxes) expect(box.className.split(/\s+/)).toContain("relative");
});

it("scrolls in one place when the panel is too short for its scrolling parts", () => {
  shellUi.sidebarTop = [{ id: "tall", order: 1, Row: () => <p data-tall>Rows</p> }];
  shellUi.sidebar = [{ id: "list", title: "List", fill: true, Section: () => <p>Many rows</p> }];
  // A 300px panel whose top area alone is 280px tall: nothing left to scroll in.
  const client = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300);
  const offset = vi
    .spyOn(HTMLElement.prototype, "offsetHeight", "get")
    .mockImplementation(function (this: HTMLElement) {
      return this.matches("[data-sidebar-top]") ? 280 : 16;
    });
  try {
    const { container } = render(
      <div>
        <Sidebar />
      </div>,
    );
    const nav = screen.getByRole("navigation", { name: "Sidebar" });
    expect(nav.dataset.short).toBe("true");
    for (const box of container.querySelectorAll("[data-sidebar-scroll]"))
      expect(box.className).not.toContain("overflow-y-auto");
  } finally {
    client.mockRestore();
    offset.mockRestore();
  }
});

it("keeps the tree and fill sections scrolling on their own when there is room", () => {
  shellUi.sidebar = [{ id: "list", title: "List", fill: true, Section: () => <p>Many rows</p> }];
  const client = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(900);
  const offset = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(16);
  try {
    const { container } = render(
      <div>
        <Sidebar />
      </div>,
    );
    expect(screen.getByRole("navigation", { name: "Sidebar" }).dataset.short).toBeUndefined();
    expect(container.querySelector("[data-sidebar-scroll]")!.className).toContain(
      "overflow-y-auto",
    );
  } finally {
    client.mockRestore();
    offset.mockRestore();
  }
});

it("splits the spare height among fill sections by their weight, 1 by default", () => {
  shellUi.sidebar = [
    { id: "a", title: "A", fill: true, Section: () => <p>Many rows</p> },
    { id: "b", title: "B", fill: { weight: 2 }, Section: () => <p>More rows</p> },
    { id: "c", title: "C", Section: () => <p>One entry</p> },
  ];
  const { container } = render(<Sidebar />);
  const section = (id: string) =>
    container.querySelector<HTMLElement>(`[data-sidebar-section="${id}"]`)!;
  expect(section("a").style.flexGrow).toBe("1");
  expect(section("b").style.flexGrow).toBe("2");
  expect(section("c").style.flexGrow).toBe("");
});

it("styles every current entry alike, whichever section it is in", () => {
  shellUi.sidebar = [
    {
      id: "one",
      title: "One",
      Section: () => (
        <button type="button" aria-current="page">
          Shown
        </button>
      ),
    },
  ];
  render(<Sidebar />);
  const nav = screen.getByRole("navigation", { name: "Sidebar" });
  expect(nav.className).toContain("[&_[aria-current=page]]:bg-sidebar-accent");
  expect(screen.getByRole("button", { name: "Shown" }).getAttribute("aria-current")).toBe("page");
});

describe("the top area", () => {
  const row = (id: string, order: number) => ({ id, order, Row: () => <p>{id}</p> });
  const creator = (
    id: string,
    label: string,
    extra: Partial<FeatureCommand> = {},
  ): FeatureCommand => ({
    id,
    title: `New ${label.toLowerCase()}`,
    group: "G",
    create: { label },
    run: () => ran.push(id),
    ...extra,
  });
  let ran: string[] = [];
  beforeEach(() => {
    ran = [];
  });
  const top = (container: HTMLElement) =>
    [...container.querySelector("[data-sidebar-top]")!.children].map(
      (el) => el.textContent || el.getAttribute("data-sidebar-new"),
    );
  const openMenu = async () => {
    // The menu's button is the sidebar's one row too (T-1).
    expect(screen.getByRole("button", { name: "New" }).dataset.slot).toBe("sidebar-button");
    await act(async () => {
      fireEvent.pointerDown(screen.getByRole("button", { name: "New" }), {
        button: 0,
        ctrlKey: false,
        pointerType: "mouse",
      });
    });
    return screen.findAllByRole("menuitem");
  };

  it("draws the features' rows in order, without headers, the New button at 0 among them", () => {
    shellUi.sidebarTop = [row("search", -10), row("needs you", 10), row("chat", 20)];
    shellUi.commands = [creator("a.new", "Thing")];
    shellUi.sidebar = [{ id: "list", title: "List", Section: () => <p>Rows</p> }];
    const { container } = render(<Sidebar />);
    expect(top(container)).toEqual(["search", "New thing", "needs you", "chat"]);
    const area = container.querySelector("[data-sidebar-top]")!;
    expect(area.querySelector("h2")).toBeNull();
    // The sections follow, with their headers.
    expect(area.compareDocumentPosition(screen.getByRole("heading", { name: "List" }))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it("has no New button when no running feature makes anything, and no top area when empty", () => {
    shellUi.sidebarTop = [row("search", -10)];
    const { container, rerender } = render(<Sidebar />);
    expect(top(container)).toEqual(["search"]);
    shellUi.sidebarTop = [];
    rerender(<Sidebar />);
    expect(container.querySelector("[data-sidebar-top]")).toBeNull();
    expect(screen.getByText("No enabled feature adds to the sidebar.")).toBeTruthy();
  });

  it("runs the one thing to make directly, under its own name and with its shortcut", () => {
    shellUi.commands = [
      creator("a.new", "Thing", { shortcut: "mod+shift+o" }),
      { id: "a.other", title: "Other", group: "G", run: () => ran.push("other") },
    ];
    render(<Sidebar />);
    const button = screen.getByRole("button", { name: /^New thing/ });
    // Drawn as the sidebar's one row, so it lines up with the features' rows (T-1).
    expect(button.dataset.slot).toBe("sidebar-button");
    expect(button.getAttribute("aria-keyshortcuts")).toMatch(/\+O$/);
    expect(button.querySelector("kbd")).not.toBeNull();
    expect(button.getAttribute("aria-haspopup")).toBeNull();
    fireEvent.click(button);
    expect(ran).toEqual(["a.new"]);
  });

  it("offers a menu when several can be made: each by its label, in order, with its shortcut", async () => {
    const acted = vi.fn();
    shellUi.commands = [
      creator("b.new", "Beta", { create: { label: "Beta", order: 10 } }),
      creator("a.new", "Alpha", { shortcut: "g a" }),
    ];
    render(<Sidebar onAction={acted} />);
    expect(screen.getByRole("button", { name: "New" }).getAttribute("aria-haspopup")).toBe("menu");
    const items = await openMenu();
    expect(items.map((i) => i.textContent)).toEqual(["AlphaG A", "Beta"]);
    await act(async () => fireEvent.click(items[1]!));
    await vi.waitFor(() => expect(ran).toEqual(["b.new"]));
    expect(acted).toHaveBeenCalledOnce();
  });

  it("disables the one button while its command doesn't apply, following the layout", () => {
    let applies = false;
    shellUi.commands = [creator("a.new", "Thing", { when: () => applies })];
    render(<Sidebar />);
    const button = () => screen.getByRole<HTMLButtonElement>("button", { name: "New thing" });
    expect(button().disabled).toBe(true);
    applies = true;
    act(() => layoutStore.openView({ kind: "anything", params: {} }, "center"));
    expect(button().disabled).toBe(false);
    fireEvent.click(button());
    expect(ran).toEqual(["a.new"]);
    act(() => layoutStore.closeView("center"));
  });

  it("disables what doesn't apply now, read when the menu opens", async () => {
    shellUi.commands = [
      creator("a.new", "Alpha"),
      creator("b.new", "Beta", { when: () => false }),
      creator("c.new", "Gamma"),
    ];
    render(<Sidebar />);
    const items = await openMenu();
    expect(items.map((i) => [i.textContent, i.getAttribute("aria-disabled")])).toEqual([
      ["Alpha", null],
      ["Beta", "true"],
      ["Gamma", null],
    ]);
  });

  const makers = Object.entries(installedUis).filter(([, ui]) =>
    (ui.commands ?? []).some((c) => c.create),
  );

  it.skipIf(makers.length < 2)(
    "adds and drops a feature's entry as it is switched, down to one button and none",
    async () => {
      const [first, second] = makers.map(([path]) => path.split("/").at(-3)!);
      registerFeatureUis([first!, second!]);
      render(<Sidebar />);
      expect((await openMenu()).length).toBeGreaterThanOrEqual(2);
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      act(() => registerFeatureUis([first!]));
      const only = creators(installedUis[makers[0]![0]]!.commands ?? []);
      if (only.length === 1) {
        expect(screen.getByRole("button", { name: new RegExp(`^${only[0]!.title}`) })).toBeTruthy();
        expect(screen.queryByRole("button", { name: "New" })).toBeNull();
      }
      act(() => registerFeatureUis([]));
      expect(document.querySelector("[data-sidebar-new]")).toBeNull();
    },
  );
});

it("puts focus on the entry shown, else on the New button, else on the first control", () => {
  shellUi.sidebarTop = [{ id: "search", order: -10, Row: () => <input aria-label="Search" /> }];
  shellUi.commands = [
    { id: "a.new", title: "New thing", group: "G", create: { label: "Thing" }, run: () => {} },
  ];
  shellUi.sidebar = [
    { id: "one", title: "One", Section: () => <button type="button">Entry</button> },
  ];
  const { rerender } = render(<Sidebar />);
  focusInSidebar();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "New thing" }));
  shellUi.sidebar = [
    {
      id: "one",
      title: "One",
      Section: () => (
        <button type="button" aria-current="page">
          Entry
        </button>
      ),
    },
  ];
  rerender(<Sidebar />);
  focusInSidebar();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Entry" }));
  shellUi.sidebar = [];
  shellUi.commands = [];
  rerender(<Sidebar />);
  focusInSidebar();
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Search" }));
});

const withSection = Object.entries(installedUis).find(([, ui]) => (ui.sidebar ?? []).length > 0);

it.skipIf(!withSection)(
  "adds and drops a feature's sections as it is switched, without a reload",
  () => {
    const [path, ui] = withSection!;
    const id = ui.sidebar![0]!.id;
    registerFeatureUis([]);
    const { container } = render(<Sidebar />);
    const section = () => container.querySelector(`[data-sidebar-section="${id}"]`);
    expect(section()).toBeNull();
    act(() => registerFeatureUis([path.split("/").at(-3)!]));
    expect(section()).not.toBeNull();
    act(() => registerFeatureUis([]));
    expect(section()).toBeNull();
  },
);
