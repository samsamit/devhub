// @vitest-environment happy-dom
// What sessions puts in the sidebar's top area: the search field (above the
// shell's New button) with its results right under it, Needs you and the
// account warning (below it); "New session" is offered by the New button, and
// "New group" by a project's menu in the tree.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";

const hub = vi.hoisted(() => ({ calls: [] as [string, unknown][] }));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string, input: unknown) => {
      hub.calls.push([name, input]);
      return { group: { id: "g1", name: "New group", position: 0 } };
    },
    listenToHub: () => () => {},
  };
});
vi.mock(import("./data.ts"), async (load) => ({
  ...(await load()),
  useSessionsList: () => ({ state: "ready" }) as const,
}));
vi.mock(import("./SessionSearch.tsx"), async (load) => ({
  ...(await load()),
  SearchResults: ({ query }: { query: string }) => <p>Results for {query}</p>,
}));

const { default: ui } = await import("./index.tsx");
const { NEW_SESSION_SHORTCUT } = await import("./commands.ts");
const { searchQuery } = await import("./section-state.ts");
const { SearchRow } = await import("./SearchRow.tsx");
const { sessionsTree } = await import("./tree-part.ts");

afterEach(() => {
  cleanup();
  act(() => searchQuery.set(""));
  hub.calls.length = 0;
});

it("registers search above the New button, then Needs you and the account warning", () => {
  const rows = (ui.sidebarTop ?? []).map((r) => [r.id, Math.sign(r.order ?? 0)]);
  expect(rows).toEqual([
    ["sessions.search", -1],
    ["sessions.queue", 1],
    ["sessions.account", 1],
  ]);
  const orders = (ui.sidebarTop ?? []).map((r) => r.order ?? 0);
  expect(orders).toEqual([...orders].sort((a, b) => a - b));
});

it("offers New session through the New button, keeping its command and shortcut", () => {
  const command = ui.commands?.find((c) => c.id === "sessions.new");
  expect(command).toMatchObject({
    title: "New session",
    shortcut: NEW_SESSION_SHORTCUT,
    create: { label: "Session" },
  });
});

it("keeps the search field's label and shortcut", () => {
  render(<SearchRow />);
  const field = screen.getByRole("textbox", { name: "Search sessions" });
  expect(field.getAttribute("aria-keyshortcuts")).toBe("/");
  expect(field.hasAttribute("data-sessions-search")).toBe(true);
  expect(screen.queryByRole("button", { name: "New group" })).toBeNull();
});

it("shows the results right under the field while it holds a query; Escape and Clear empty it", () => {
  render(<SearchRow />);
  const field = screen.getByRole("textbox", { name: "Search sessions" });
  expect(screen.queryByText(/Results for/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
  fireEvent.change(field, { target: { value: " dunning " } });
  expect(screen.getByText("Results for dunning")).toBeTruthy();
  expect(field.getAttribute("aria-controls")).toBeTruthy();
  fireEvent.keyDown(field, { key: "Escape" });
  expect(screen.queryByText(/Results for/)).toBeNull();
  fireEvent.change(field, { target: { value: "x" } });
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  expect((field as HTMLInputElement).value).toBe("");
  expect(screen.queryByText(/Results for/)).toBeNull();
});

it("offers New session and New group in a project's menu; New group makes it in that project", async () => {
  const entries = sessionsTree.rootActions!.find((a) => a.on === "project")!.actions("p1");
  const labels = entries.flatMap((a) => (a.type === "item" ? [a.label] : []));
  expect(labels).toEqual(["New session…", "New group…", "Archived sessions"]);
  const make = entries.find((a) => a.type === "item" && a.label === "New group…");
  await act(async () => (make as { onSelect: () => void }).onSelect());
  expect(hub.calls[0]).toEqual(["sessions.createGroup", { name: "New group", projectId: "p1" }]);
});
