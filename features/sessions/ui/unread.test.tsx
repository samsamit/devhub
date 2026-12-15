// @vitest-environment happy-dom
// Unread in the sessions UI (T-56): the dot on a top-level row only, below
// needs you and errors; the counts; the title's count; the menu's marks.

import { fromItems } from "@dev-hub/core/client";
import { TooltipProvider } from "@dev-hub/core/ui";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { SessionSummary } from "../chat.ts";
import type { SessionTree } from "./apply.ts";
import { sessionsStore } from "./data.ts";
import { titleCount } from "./notifications.ts";
import { SessionNode } from "./SessionNode.tsx";
import { showsUnread, unreadCount } from "./unread.ts";

const calls: { name: string; input: unknown }[] = [];
vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: (name: string, input: unknown) => {
      calls.push({ name, input });
      return new Promise(() => {});
    },
    listenToHub: () => () => {},
  };
});

afterEach(() => {
  cleanup();
  calls.length = 0;
});

const session = (over: Partial<SessionSummary> = {}): SessionSummary => ({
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
  ...over,
});

describe("showsUnread", () => {
  it("shows on an unread top-level session, idle, stopped or running", () => {
    for (const status of ["idle", "stopped", "running"] as const) {
      expect(showsUnread(session({ status, unread: true }))).toBe(true);
    }
    expect(showsUnread(session({ unread: false }))).toBe(false);
    expect(showsUnread(session())).toBe(false);
  });

  it("gives way to needs you and errors, and never shows on a subsession", () => {
    expect(showsUnread(session({ status: "waiting", unread: true }))).toBe(false);
    expect(showsUnread(session({ status: "error", unread: true }))).toBe(false);
    expect(showsUnread(session({ parentId: "s0", kind: "subagent", unread: true }))).toBe(false);
  });
});

it("counts unread sessions where asked", () => {
  const all = [
    session({ id: "a", unread: true, groupId: "g1" }),
    session({ id: "b", unread: true }),
    session({ id: "c", unread: true, status: "waiting" }),
    session({ id: "d", unread: true, projectId: "p2" }),
    session({ id: "e" }),
  ];
  expect(unreadCount(all)).toBe(3);
  expect(unreadCount(all, (s) => s.projectId === "p1")).toBe(2);
  expect(unreadCount(all, (s) => s.groupId === "g1")).toBe(1);
});

it("counts each session once in the title: needing you, or unread", () => {
  const attention = new Map([
    ["a", "waiting" as const],
    ["b", "finished" as const],
  ]);
  const sessions = [
    session({ id: "a", status: "waiting" }),
    session({ id: "b", unread: true }),
    session({ id: "c", unread: true }),
    session({ id: "d" }),
  ];
  expect(titleCount(attention, sessions)).toBe(3);
  expect(titleCount(new Map(), [])).toBe(0);
});

const tree: SessionTree = { roots: new Map(), grouped: new Map(), children: new Map() };

function renderRow(sessions: SessionSummary[], id = "s1", rows = tree) {
  sessionsStore.reset(fromItems(sessions, (s) => s.id));
  render(
    <TooltipProvider>
      <ul>
        <SessionNode id={id} tree={rows} />
      </ul>
    </TooltipProvider>,
  );
}
const openMenu = (name: RegExp) =>
  fireEvent.pointerDown(screen.getAllByRole("button", { name })[0]!, {
    button: 0,
    ctrlKey: false,
    pointerType: "mouse",
  });

describe("the sidebar row", () => {
  it("shows the dot on an unread session, and not once it is read", () => {
    renderRow([session({ unread: true })]);
    expect(screen.getByText("Unread")).toBeTruthy();
    cleanup();
    renderRow([session()]);
    expect(screen.queryByText("Unread")).toBeNull();
  });

  it("shows needs you, not the dot, on an unread session waiting for you", () => {
    renderRow([session({ status: "waiting", unread: true })]);
    expect(screen.queryByText("Unread")).toBeNull();
    expect(screen.getAllByText("Needs you").length).toBeGreaterThan(0);
  });

  it("offers Mark as read on an unread session and calls the person's verb", async () => {
    renderRow([session({ unread: true })]);
    openMenu(/More actions|Actions/);
    fireEvent.click(await screen.findByRole("menuitem", { name: /Mark as read/ }));
    expect(calls).toContainEqual({ name: "sessions.markRead", input: { id: "s1" } });
  });

  it("offers Mark as unread on a read session", async () => {
    renderRow([session()]);
    openMenu(/More actions|Actions/);
    fireEvent.click(await screen.findByRole("menuitem", { name: /Mark as unread/ }));
    expect(calls).toContainEqual({ name: "sessions.markUnread", input: { id: "s1" } });
  });

  it("offers neither mark on a subsession", async () => {
    const parent = session({ status: "running" });
    const sub = session({ id: "sub1", parentId: "s1", kind: "subagent", unread: true });
    renderRow([parent, sub], "sub1");
    expect(screen.queryByText("Unread")).toBeNull();
    openMenu(/More actions|Actions/);
    const items = (await screen.findAllByRole("menuitem")).map((i) => i.textContent ?? "");
    expect(items.some((t) => t.includes("Mark as"))).toBe(false);
  });
});
