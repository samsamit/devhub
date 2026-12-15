// @vitest-environment happy-dom
// ActionsMenu: a header's "…" opening the action list, an afterClose item run once it closed.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { ActionsMenu, RowMenus } from "./RowMenus.tsx";

afterEach(cleanup);

it("opens its list from a button named by its label, and runs an afterClose item", async () => {
  const later = vi.fn();
  render(
    <ActionsMenu
      label="Ticket actions"
      actions={() => [{ type: "item", label: "Rename…", afterClose: true, onSelect: later }]}
    />,
  );
  const button = screen.getByRole("button", { name: "Ticket actions" });
  fireEvent.pointerDown(button, { button: 0, ctrlKey: false, pointerType: "mouse" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Rename…" }));
  await vi.waitFor(() => expect(later).toHaveBeenCalledOnce());
});

it("an overlay row's … takes no width: it floats over the row's end, and right-click opens the same list", async () => {
  render(
    <RowMenus
      label="T-1 Fix"
      overlay
      actions={() => [{ type: "item", label: "Open", onSelect: () => {} }]}
    >
      <button type="button">T-1 Fix</button>
    </RowMenus>,
  );
  const more = screen.getByRole("button", { name: "Actions for T-1 Fix" });
  // Out of the row's flex flow: an absolute layer at the row's end, which lets clicks through around the button.
  const layer = more.parentElement!;
  expect(layer.className).toMatch(/\babsolute\b/);
  expect(layer.className).toMatch(/\bpointer-events-none\b/);
  expect(more.className).toMatch(/\bpointer-events-auto\b/);
  fireEvent.contextMenu(screen.getByRole("button", { name: "T-1 Fix" }));
  expect(await screen.findByRole("menuitem", { name: "Open" })).toBeTruthy();
});

it("an overlay row's … leaves while the row holds a field or the page is picking", () => {
  render(
    <RowMenus label="Session" overlay actions={() => []}>
      <input aria-label="Rename session" />
    </RowMenus>,
  );
  const layer = screen.getByRole("button", { name: "Actions for Session" }).parentElement!;
  expect(layer.className).toContain("group-has-[input]/row:hidden");
  expect(layer.className).toContain("[[data-picking]_&]:hidden");
});
