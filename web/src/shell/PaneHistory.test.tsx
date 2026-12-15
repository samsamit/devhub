// @vitest-environment happy-dom
// T-60: each pane's header steps that pane's own history, and lists its recent views.

import { layoutStore, openView, type FeatureView } from "@dev-hub/core/client";
import { TooltipProvider } from "@dev-hub/core/ui";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { useLayout } from "@dev-hub/core/client";
import { Pane } from "./Pane.tsx";

vi.mock("../features.ts", () => {
  const view: FeatureView = { kind: "note", title: (p) => `Note ${p.id}`, View: () => null };
  const shellUi = { sidebar: [], views: new Map([["note", view]]) };
  return { shellUi, useShellUi: () => shellUi };
});

afterEach(cleanup);

const note = (id: string) => ({ kind: "note", params: { id } });

function Center() {
  const views = useLayout();
  return (
    <TooltipProvider>
      <Pane pane="center" view={views.center} />
    </TooltipProvider>
  );
}

const title = () => screen.getByRole("heading", { level: 2 }).textContent;
const back = () => screen.getByRole("button", { name: "Back in this pane" });
const forward = () => screen.getByRole("button", { name: "Forward in this pane" });

describe("pane back and forward", () => {
  it("are disabled at the ends and step the pane's own history", () => {
    act(() => openView(note("a")));
    render(<Center />);
    expect(back().getAttribute("aria-disabled")).toBe("true");
    expect(forward().getAttribute("aria-disabled")).toBe("true");

    act(() => openView(note("b")));
    act(() => openView(note("x"), "right"));
    expect(back().getAttribute("aria-disabled")).toBe(null);
    fireEvent.click(back());
    expect(title()).toBe("Note a");
    // The right pane's view stays: a pane steps only its own history.
    expect(layoutStore.getState().views.right).toEqual(note("x"));
    expect(forward().getAttribute("aria-disabled")).toBe(null);
    fireEvent.click(forward());
    expect(title()).toBe("Note b");
    expect(forward().getAttribute("aria-disabled")).toBe("true");
  });

  it("lists recent views on a right-click and jumps to one", async () => {
    act(() => {
      openView(note("c"));
      openView(note("d"));
    });
    render(<Center />);
    fireEvent.contextMenu(back());
    await screen.findByText("Go back to");
    const items = screen.getAllByRole("menuitem").map((item) => item.textContent);
    expect(items.slice(0, 3)).toEqual(["Note c", "Note b", "Note a"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Note a" }));
    expect(title()).toBe("Note a");
  });

  it("keeps focus on a button that reaches the end, and a step there does nothing", () => {
    act(() => {
      openView(note("e"));
      openView(note("f"));
    });
    render(<Center />);
    back().focus();
    fireEvent.click(back());
    fireEvent.click(back());
    fireEvent.click(back());
    fireEvent.click(back());
    fireEvent.click(back());
    fireEvent.click(back());
    expect(back().getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(back());
    const at = title();
    fireEvent.click(back());
    expect(title()).toBe(at);
  });

  it("opens the list from the keyboard with ↓", async () => {
    act(() => openView(note("g")));
    render(<Center />);
    fireEvent.keyDown(back(), { key: "ArrowDown" });
    await screen.findByText("Go back to");
    expect((await screen.findAllByRole("menuitem"))[0]?.textContent).toBe("Note a");
  });
});
