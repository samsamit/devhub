// @vitest-environment happy-dom
// The session badge outlets: whatever another feature registers for
// "session" shows passive in the tree row and clickable in the info bar, and
// with nothing registered the sessions UI renders as before.

import { fromItems, setBadges, setItemActions, type BadgeComponent } from "@dev-hub/core/client";
import { Button, TooltipProvider } from "@dev-hub/core/ui";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { SessionSummary } from "../chat.ts";
import type { SessionTree } from "./apply.ts";
import { sessionsStore } from "./data.ts";
import { SessionNode } from "./SessionNode.tsx";
import { SessionInfo } from "./SessionView.tsx";

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: () => new Promise(() => {}),
    listenToHub: () => () => {},
  };
});

afterEach(() => {
  cleanup();
  setBadges(new Map());
  setItemActions(new Map());
});

const session: SessionSummary = {
  id: "s1",
  claudeSessionId: null,
  projectId: "p1",
  parentId: null,
  kind: "session",
  title: "Fix the login",
  agentType: null,
  agentId: null,
  continuation: null,
  status: "idle",
  model: null,
  effort: null,
  permissionMode: "default",
  groupId: null,
  context: null,
  createdAt: "2026-11-18T10:00:00.000Z",
  updatedAt: "2026-11-18T10:00:00.000Z",
};
const tree: SessionTree = { roots: new Map(), grouped: new Map(), children: new Map() };

const opened = vi.fn();
/** A fake badge: a plain span when passive, else a labelled button. */
const Mark: BadgeComponent = ({ id, passive }) =>
  passive ? (
    <span>T-1 {id}</span>
  ) : (
    <Button
      variant="ghost"
      size="xs"
      aria-label={`Open ticket T-1 of ${id}`}
      onClick={() => opened(id)}
    >
      T-1 {id}
    </Button>
  );
const register = (...badges: BadgeComponent[]) =>
  act(() => setBadges(new Map([["session", badges]])));

function renderRow(sessions = [session], rows = tree) {
  sessionsStore.reset(fromItems(sessions, (s) => s.id));
  render(
    <TooltipProvider>
      <ul>
        <SessionNode id="s1" tree={rows} />
      </ul>
    </TooltipProvider>,
  );
  return document.querySelector<HTMLElement>("[data-tree-item]")!;
}

it("shows a session badge passive inside the tree row, which stays one control", () => {
  const row = renderRow();
  expect(row.textContent).not.toContain("T-1");
  register(Mark);
  expect(row.contains(screen.getByText("T-1 s1"))).toBe(true);
  expect(row.querySelector("button, a, input, [tabindex]")).toBeNull();
});

it("gives a subsession's row its own id", () => {
  const parent = { ...session, status: "running" as const }; // Working: its subsessions show.
  const sub = { ...session, id: "sub1", parentId: "s1", title: "Look into it" };
  renderRow([parent, sub], { ...tree, children: new Map([["s1", ["sub1"]]]) });
  register(Mark);
  expect(screen.getByText("T-1 s1")).toBeTruthy();
  expect(screen.getByText("T-1 sub1")).toBeTruthy();
});

it("adds nothing to the tree row while no badge is registered", () => {
  const row = renderRow();
  const before = row.innerHTML;
  register(() => null); // A badge with nothing to show for this session.
  expect(row.innerHTML).toBe(before);
  register();
  expect(row.innerHTML).toBe(before);
});

it("shows a session badge clickable in the session's info bar", () => {
  const { container } = render(<SessionInfo session={session} />);
  const before = container.innerHTML;
  register(Mark);
  fireEvent.click(screen.getByRole("button", { name: "Open ticket T-1 of s1" }));
  expect(opened).toHaveBeenCalledWith("s1");
  register();
  expect(container.innerHTML).toBe(before);
});

// Other features' menu entries for a session (T-38: tickets' Link to ticket…).
const linkTo = vi.fn();
const entries = (labelFor: (id: string) => string | null) => [
  {
    on: "session",
    actions: (id: string) => {
      const label = labelFor(id);
      return label ? [{ type: "item" as const, label, onSelect: () => linkTo(id) }] : [];
    },
  },
];
const openMenu = (button: HTMLElement) =>
  fireEvent.pointerDown(button, { button: 0, ctrlKey: false, pointerType: "mouse" });

it("adds other features' entries to the row's menu, before Delete", async () => {
  act(() => setItemActions(new Map([["session", entries(() => "Link to ticket…")]])));
  renderRow();
  openMenu(screen.getByRole("button", { name: /More actions|Actions/ }));
  const items = (await screen.findAllByRole("menuitem")).map((i) => i.textContent);
  const at = items.findIndex((t) => t?.includes("Link to ticket…"));
  expect(at).toBeGreaterThan(0);
  expect(items.at(-1)).toMatch(/Delete/);
  fireEvent.click(screen.getByRole("menuitem", { name: /Link to ticket…/ }));
  expect(linkTo).toHaveBeenCalledWith("s1");
});

it("gives the info bar a Session actions menu only when an entry is there", async () => {
  act(() =>
    setItemActions(
      new Map([["session", entries((id) => (id === "s1" ? "Link to ticket…" : null))]]),
    ),
  );
  render(
    <TooltipProvider>
      <SessionInfo session={session} />
      <SessionInfo session={{ ...session, id: "sub", parentId: "s1" }} />
    </TooltipProvider>,
  );
  const menus = screen.getAllByRole("button", { name: "Session actions" });
  expect(menus).toHaveLength(1);
  openMenu(menus[0]!);
  expect(await screen.findByRole("menuitem", { name: /Link to ticket…/ })).toBeTruthy();
});
