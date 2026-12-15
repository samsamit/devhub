// @vitest-environment happy-dom
// SidebarButton: the one row every sidebar top and foot row is drawn with, so
// they line up by construction (T-1).

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PlusIcon } from "lucide-react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../index.ts";
import { SidebarButton } from "./SidebarButton.tsx";

afterEach(cleanup);

it("draws its icon, label and trailing part in one button, marked as the sidebar's row", () => {
  const onClick = vi.fn();
  render(
    <SidebarButton
      icon={<PlusIcon data-testid="icon" />}
      trailing={<span>5</span>}
      onClick={onClick}
    >
      Needs you
    </SidebarButton>,
  );
  const button = screen.getByRole("button", { name: "Needs you 5" });
  expect(button.dataset.slot).toBe("sidebar-button");
  expect(button.contains(screen.getByTestId("icon"))).toBe(true);
  fireEvent.click(button);
  expect(onClick).toHaveBeenCalledOnce();
});

it("passes aria-current through, so the shell marks the entry shown like any row", () => {
  render(<SidebarButton aria-current="page">Lead</SidebarButton>);
  expect(screen.getByRole("button", { name: "Lead" }).getAttribute("aria-current")).toBe("page");
});

it("opens a menu as its trigger", async () => {
  render(
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <SidebarButton>New</SidebarButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem>Session</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>,
  );
  const trigger = screen.getByRole("button", { name: "New" });
  expect(trigger.dataset.slot).toBe("sidebar-button");
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
  expect(await screen.findByRole("menuitem", { name: "Session" })).toBeTruthy();
});
