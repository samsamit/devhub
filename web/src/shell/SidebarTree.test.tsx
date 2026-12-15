// @vitest-environment happy-dom
// The sidebar's one tree, put together from the real features' parts
// (projects, sessions, tickets, rooms) over one fake hub: a project holds its
// tickets, a ticket its linked room and session, a room its members, a group
// its sessions, and the rest sit under the project. A feature switched off
// drops its nodes at once and what it claimed goes back to its own place. One
// project at a time shows only that project, with its row as the switcher.

import { projectsMode, treeExpansion, type HubEvent } from "@dev-hub/core/client";
import { TooltipProvider } from "@dev-hub/core/ui";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, beforeAll, expect, it, vi } from "vite-plus/test";

const session = (id: string, projectId: string, extra: object = {}) => ({
  id,
  claudeSessionId: null,
  projectId,
  parentId: null,
  kind: "session",
  title: `Session ${id}`,
  agentType: null,
  agentId: null,
  continuation: null,
  status: "idle",
  model: null,
  effort: null,
  permissionMode: "default",
  groupId: null,
  context: null,
  createdAt: `2026-11-30T10:0${id.at(-1)}:00.000Z`,
  updatedAt: "2026-11-30T10:00:00.000Z",
  ...extra,
});

const hub = vi.hoisted(() => ({ listeners: new Set<(e: HubEvent) => void>() }));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    useCustomisation: () => undefined,
    callVerb: async () => ({
      projects: [
        { id: "p1", name: "dev-hub", path: "/w/dev-hub", addedAt: "", hidden: false },
        { id: "p2", name: "other", path: "/w/other", addedAt: "", hidden: false },
      ],
      sessions: [
        session("s1", "p1"),
        session("s2", "p1"),
        session("s3", "p1", { groupId: "g1" }),
        session("s4", "p1"),
        session("s5", "p2"),
      ],
      groups: [{ id: "g1", name: "Experiments", order: 0, projectId: "p1" }],
      tickets: [
        {
          id: "t1",
          projectId: "p1",
          number: 1,
          key: "T-1",
          title: "Fix the login",
          state: "todo",
          category: "open",
          stateKnown: true,
          createdAt: "",
          updatedAt: "",
          sessionIds: ["s1"],
          roomIds: ["r1"],
          commentCount: 0,
          source: null,
          fields: {},
        },
      ],
      rooms: [
        {
          id: "r1",
          projectId: "p1",
          title: "Review crew",
          goal: "",
          status: "open",
          proposedBy: "user",
          sincePerson: 0,
          members: [{ name: "dev", role: "lib:dev", sessionId: "s2" }],
          createdAt: "",
          updatedAt: "",
        },
      ],
      requests: [],
      features: [{ name: "tickets" }, { name: "rooms" }],
      pauseAfter: 20,
      limits: {},
    }),
    listenToHub: (l: { onEvent: (e: HubEvent) => void }) => {
      hub.listeners.add(l.onEvent);
      return () => hub.listeners.delete(l.onEvent);
    },
  };
});

const { registerFeatureUis, useShellUi } = await import("../features.ts");
const { SidebarTree } = await import("./SidebarTree.tsx");

const ALL = ["projects", "sessions", "tickets", "rooms"];

/** The node a node's element sits in, or null at a root. */
function parentOf(key: string): string | null {
  const el = document.querySelector(`[data-tree-node="${key}"]`);
  if (!el) throw new Error(`${key} isn't shown`);
  return el.parentElement?.closest("[data-tree-node]")?.getAttribute("data-tree-node") ?? null;
}
const shown = (key: string) => document.querySelector(`[data-tree-node="${key}"]`) !== null;

/** The tree as the sidebar draws it, following the running features. */
function Live() {
  return <SidebarTree tree={useShellUi().tree} />;
}

function draw() {
  cleanup();
  render(
    <TooltipProvider>
      <Live />
    </TooltipProvider>,
  );
}

async function settle() {
  await act(async () => new Promise((r) => setTimeout(r, 20)));
  // The stores apply loads at the next frame; let them.
  await act(async () => new Promise((r) => setTimeout(r, 20)));
}

beforeAll(() => {
  for (const key of ["ticket:t1", "room:r1"]) treeExpansion.set(key, true);
});
afterAll(() => {
  cleanup();
  treeExpansion.forget(["ticket:t1", "room:r1"]);
  projectsMode.set({ mode: "all", current: null });
});

it("puts each project's tickets, rooms, groups and sessions where they belong", async () => {
  registerFeatureUis(ALL);
  draw();
  await settle();
  expect(parentOf("project:p1")).toBeNull();
  expect(parentOf("ticket:t1")).toBe("project:p1");
  expect(parentOf("room:r1")).toBe("ticket:t1");
  // A room's members fold into its one line (T-81).
  expect(shown("session:s2")).toBe(false);
  expect(parentOf("session:s1")).toBe("ticket:t1");
  expect(parentOf("sessions.group:g1")).toBe("project:p1");
  expect(parentOf("session:s3")).toBe("sessions.group:g1");
  expect(parentOf("session:s4")).toBe("project:p1");
  expect(parentOf("session:s5")).toBe("project:p2");
  // Within a project: tickets, then groups, then sessions, then Elsewhere.
  const order = [...document.querySelectorAll('[data-tree-node="project:p1"] > * [data-tree-node]')]
    .map((el) => el.getAttribute("data-tree-node"))
    .filter((k) => el(k!)?.parentElement?.closest("[data-tree-node]") === el("project:p1"));
  expect(order).toEqual(["ticket:t1", "sessions.group:g1", "session:s4", "sessions.elsewhere:p1"]);
});

const el = (key: string) => document.querySelector(`[data-tree-node="${key}"]`);

it("drops a switched-off feature's nodes at once, and what it claimed goes back", async () => {
  act(() => registerFeatureUis(["projects", "sessions", "tickets"]));
  await settle();
  // Rooms off: its member shows as a plain session under the project.
  expect(shown("room:r1")).toBe(false);
  expect(parentOf("session:s2")).toBe("project:p1");
  expect(parentOf("session:s1")).toBe("ticket:t1");

  act(() => registerFeatureUis(["projects", "sessions"]));
  await settle();
  // Tickets off too: project → groups, rooms and sessions.
  expect(shown("ticket:t1")).toBe(false);
  expect(parentOf("session:s1")).toBe("project:p1");

  act(() => registerFeatureUis(ALL));
  await settle();
  expect(shown("session:s2")).toBe(false);
  expect(parentOf("room:r1")).toBe("ticket:t1");
});

it("shows one project at a time, its row the switcher, and back to all", async () => {
  act(() => projectsMode.set({ mode: "one", current: "project:p2" }));
  expect(shown("project:p1")).toBe(false);
  expect(parentOf("session:s5")).toBe("project:p2");
  const switcher = screen.getByRole("button", { name: "Project other: switch project" });
  await act(async () => {
    fireEvent.pointerDown(switcher, { button: 0, ctrlKey: false, pointerType: "mouse" });
  });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "dev-hub" }));
  await settle();
  expect(projectsMode.get()).toEqual({ mode: "one", current: "project:p1" });
  expect(shown("project:p2")).toBe(false);
  expect(parentOf("ticket:t1")).toBe("project:p1");

  // ArrowDown on the switcher goes into the tree; it doesn't open the menu.
  const row = screen.getByRole("button", { name: "Project dev-hub: switch project" });
  row.focus();
  fireEvent.keyDown(row, { key: "ArrowDown" });
  expect(document.activeElement?.closest("[data-tree-node]")?.getAttribute("data-tree-node")).toBe(
    "ticket:t1",
  );
  expect(screen.queryByRole("menu")).toBeNull();

  act(() => projectsMode.set({ mode: "all" }));
  expect(shown("project:p1") && shown("project:p2")).toBe(true);
});

it("moves between every feature's rows with the arrow keys", async () => {
  const ticket = screen.getByRole("button", { name: /^T-1 Fix the login/ });
  ticket.focus();
  fireEvent.keyDown(ticket, { key: "ArrowDown" });
  expect(document.activeElement?.closest("[data-tree-node]")?.getAttribute("data-tree-node")).toBe(
    "room:r1",
  );
  // A room has no children to close: the press goes to its parent.
  fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
  expect(document.activeElement?.closest("[data-tree-node]")?.getAttribute("data-tree-node")).toBe(
    "ticket:t1",
  );
});
