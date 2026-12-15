// @vitest-environment happy-dom
// The lead's helpers in the sidebar (T-65), from the real features' parts
// over one fake hub: a session a lead chat's agent started, not on a ticket,
// nests under the lead's entry with its project named and leaves its
// project's list; the user's own and a schedule's stay in their project; one
// linked to a ticket goes under it. A helper that waits, fails or finished
// unseen says so on the lead's entry, and a project's unread count leaves it out.

import { projectsMode, revealInTree, treeExpansion, type HubEvent } from "@dev-hub/core/client";
import { TooltipProvider } from "@dev-hub/core/ui";
import { act, cleanup, render, screen, within } from "@testing-library/react";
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
  createdAt: `2026-12-14T10:0${id.at(-1)}:00.000Z`,
  updatedAt: "2026-12-14T10:00:00.000Z",
  ...extra,
});

const byLead = { startedBy: "chat", startedDirectly: true };
const ticket = (sessionIds: string[]) => ({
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
  sessionIds,
  roomIds: [],
  commentCount: 0,
  source: null,
  fields: {},
});

const hub = vi.hoisted(() => ({ listeners: new Set<(e: HubEvent) => void>() }));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    useCustomisation: () => undefined,
    callVerb: async (name: string) => {
      if (name === "lead.visible") {
        return {
          projectIds: ["p1", "p2"],
          lead: { projectId: "home", sessionId: "chat", status: "idle" },
        };
      }
      if (name === "lead.wakeGuard") {
        return { on: true, count: 0, pauseAfter: 10, paused: false, held: 0 };
      }
      return {
        projects: [
          { id: "p1", name: "dev-hub", path: "/w/dev-hub", addedAt: "", hidden: false },
          { id: "p2", name: "other", path: "/w/other", addedAt: "", hidden: false },
        ],
        sessions: [
          session("chat", "home"),
          session("h1", "p1", byLead),
          session("h2", "p2", byLead),
          session("h3", "p1", byLead),
          session("m4", "p1"),
          session("s5", "p1", { startedBy: "chat", startedDirectly: false }),
          session("r6", "p1", byLead),
          session("g7", "p1", { ...byLead, groupId: "g1" }),
        ],
        groups: [{ id: "g1", name: "Experiments", order: 0, projectId: "p1" }],
        tickets: [ticket(["h3"])],
        rooms: [
          {
            id: "r1",
            projectId: "p1",
            title: "Review crew",
            goal: "",
            status: "open",
            proposedBy: "user",
            sincePerson: 0,
            members: [{ name: "dev", role: "lib:dev", sessionId: "r6" }],
            createdAt: "",
            updatedAt: "",
          },
        ],
        pauseAfter: 20,
        requests: [],
        features: [{ name: "tickets" }, { name: "rooms" }],
        limits: {},
      };
    },
    listenToHub: (l: { onEvent: (e: HubEvent) => void }) => {
      hub.listeners.add(l.onEvent);
      return () => hub.listeners.delete(l.onEvent);
    },
  };
});

const { registerFeatureUis, useShellUi } = await import("../features.ts");
const { SidebarTree } = await import("./SidebarTree.tsx");

function Sidebar() {
  const { sidebarTop, tree } = useShellUi();
  return (
    <>
      {sidebarTop.map(({ id, Row }) => (
        <Row key={id} />
      ))}
      <SidebarTree tree={tree} />
    </>
  );
}

async function settle() {
  await act(async () => new Promise((r) => setTimeout(r, 20)));
  await act(async () => new Promise((r) => setTimeout(r, 20)));
}

const send = (event: HubEvent) =>
  act(() => {
    for (const l of hub.listeners) l(event);
  });

/** The node a node's element sits in: a tree node, "lead" under the lead's entry, or null. */
function placeOf(key: string): string | null {
  const el = document.querySelector(`[data-tree-node="${key}"]`);
  if (!el) throw new Error(`${key} isn't shown`);
  const parent = el.parentElement?.closest("[data-tree-node]")?.getAttribute("data-tree-node");
  if (parent) return parent;
  return el.closest("[data-lead-helpers]") ? "lead" : null;
}

const leadRow = () => screen.getByRole("button", { name: /^Lead/ });

beforeAll(async () => {
  for (const key of ["ticket:t1", "room:r1", "sessions.group:g1"]) treeExpansion.set(key, true);
  registerFeatureUis(["projects", "sessions", "tickets", "rooms", "lead"]);
  render(
    <TooltipProvider>
      <Sidebar />
    </TooltipProvider>,
  );
  await settle();
});
afterAll(() => {
  cleanup();
  treeExpansion.forget(["ticket:t1", "room:r1", "sessions.group:g1"]);
  projectsMode.set({ mode: "all", current: null });
});

it("nests the lead's helpers under its entry, each naming its project", () => {
  expect(placeOf("session:h1")).toBe("lead");
  expect(placeOf("session:h2")).toBe("lead");
  const row = document.querySelector('[data-tree-node="session:h2"]') as HTMLElement;
  expect(within(row).getByText("other")).toBeTruthy();
});

it("leaves the user's, a schedule's and a ticket's sessions where they were", () => {
  expect(placeOf("session:m4")).toBe("project:p1");
  expect(placeOf("session:s5")).toBe("project:p1");
  expect(placeOf("session:h3")).toBe("ticket:t1");
  // A room's member the lead started stays in the room, folded in (T-81); the person's own
  // group keeps its session.
  expect(document.querySelector('[data-tree-node="session:r6"]')).toBeNull();
  expect(placeOf("room:r1")).toBe("project:p1");
  expect(placeOf("session:g7")).toBe("sessions.group:g1");
});

it("reveals a helper without switching the project shown", () => {
  act(() => projectsMode.set({ mode: "one", current: "project:p2" }));
  act(() => void revealInTree("session:h1"));
  expect(projectsMode.get()).toEqual({ mode: "one", current: "project:p2" });
  act(() => projectsMode.set({ mode: "all", current: null }));
});

it("moves a helper under its ticket when it is linked", async () => {
  send({ type: "tickets.upserted", ticket: ticket(["h3", "h1"]) });
  await settle();
  expect(placeOf("session:h1")).toBe("ticket:t1");
  send({ type: "tickets.upserted", ticket: ticket(["h3"]) });
  await settle();
  expect(placeOf("session:h1")).toBe("lead");
});

it("says on the lead's entry that a helper waits, failed or finished unseen", async () => {
  send({ type: "sessions.upserted", session: session("h2", "p2", { ...byLead, unread: true }) });
  await settle();
  expect(within(leadRow()).getByTitle("A helper finished")).toBeTruthy();
  // Counted on the lead's entry, not on its project's row.
  expect(screen.queryByTitle("1 unread session")).toBeNull();

  send({ type: "sessions.upserted", session: session("h1", "p1", { ...byLead, status: "error" }) });
  await settle();
  expect(within(leadRow()).getByTitle("A helper failed").textContent).toBe("Error");

  send({
    type: "sessions.upserted",
    session: session("h2", "p2", { ...byLead, status: "waiting" }),
  });
  await settle();
  expect(within(leadRow()).getByTitle("A helper needs you").textContent).toBe("Needs you");
  // Still nested: needing the person doesn't send it back to its project.
  expect(placeOf("session:h2")).toBe("lead");
});

it("lets an archived helper leave the lead's entry", async () => {
  send({
    type: "sessions.upserted",
    session: session("h1", "p1", { ...byLead, archivedAt: "2026-12-14T11:00:00Z" }),
  });
  await settle();
  expect(document.querySelector('[data-tree-node="session:h1"]')).toBeNull();
});
