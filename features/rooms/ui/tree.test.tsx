// @vitest-environment happy-dom
// Rooms in the sidebar's one tree: open rooms under their project, closed ones
// folded per project, members claimed under their room (the room's own lead too), and
// New room offered by the New button and a project's menu, not as a row.

import { fromItems } from "@dev-hub/core/client";
import { TooltipProvider } from "@dev-hub/core/ui";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { Room } from "../contract.ts";

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async () => ({
      rooms: [{ id: "r1", projectId: "p1", title: "Views review", status: "open", members: [] }],
      projects: [{ id: "p1", name: "dev-hub", path: "/w/dev-hub", hidden: false }],
    }),
    listenToHub: () => () => {},
  };
});

const { default: ui } = await import("./index.tsx");
const { roomNodes, roomsSource } = await import("./tree.ts");
const { roomsStore } = await import("./data.ts");

afterEach(cleanup);

const room = (id: string, over: Partial<Room> = {}): Room => ({
  id,
  projectId: "p1",
  title: id,
  goal: "",
  status: "open",
  proposedBy: "user",
  sincePerson: 0,
  lastForYou: null,
  members: [],
  createdAt: "2026-11-30T10:00:00Z",
  updatedAt: "2026-11-30T10:00:00Z",
  ...over,
});

it("puts open rooms under their project, newest first, folds the closed ones and every room's members", () => {
  const { nodes, claims } = roomNodes(
    fromItems(
      [
        room("old"),
        room("done", { status: "closed" }),
        room("new", {
          members: [
            { name: "dev", role: "lib:dev", sessionId: "s1" },
            { name: "lead", role: "lead", sessionId: "s-lead" },
            { name: "late", role: "lib:qa", sessionId: null },
            // Removed: its session stays under the room, never loose in the project (T-96).
            {
              name: "gone",
              role: "lib:qa",
              sessionId: "s-gone",
              removedAt: "2026-12-15T09:00:00Z",
            },
          ],
        }),
      ],
      (r) => r.id,
    ),
    // The new room's member waits for the person: the room keeps in view.
    new Map([["s1", { id: "s1", status: "waiting", permissionMode: "default" }]]),
  );
  expect(nodes).toEqual([
    { kind: "room", id: "new", parent: { kind: "project", id: "p1" }, folds: true, keep: "view" },
    { kind: "room", id: "done", parent: { kind: "rooms.closed", id: "p1" }, folds: true },
    { kind: "room", id: "old", parent: { kind: "project", id: "p1" }, folds: true },
    { kind: "rooms.closed", id: "p1", parent: { kind: "project", id: "p1" }, order: 91 },
  ]);
  expect(claims).toEqual([
    { child: { kind: "session", id: "s1" }, parent: { kind: "room", id: "new" } },
    { child: { kind: "session", id: "s-lead" }, parent: { kind: "room", id: "new" } },
    { child: { kind: "session", id: "s-gone" }, parent: { kind: "room", id: "new" } },
  ]);
});

it("loads while the tree shows it, and offers New room through the New button and a project's menu", async () => {
  expect(ui.commands?.find((c) => c.id === "rooms.new")).toMatchObject({
    title: "New room",
    create: { label: "Room" },
  });
  expect(ui.sidebar).toBeUndefined();
  const menu = ui.sidebarTree!.rootActions![0]!.actions("p1");
  expect(menu.map((a) => (a.type === "item" ? a.label : a.type))).toEqual(["New room…"]);

  const stop = roomsSource.start!();
  await act(async () => {});
  roomsStore.flush();
  expect(roomsSource.getSnapshot().nodes.map((n) => n.id)).toEqual(["r1"]);
  const Row = ui.sidebarTree!.rows!.find((r) => r.kind === "room")!.Row;
  render(
    <TooltipProvider>
      <Row id="r1" count={0}>
        {null}
      </Row>
    </TooltipProvider>,
  );
  expect(screen.getByRole("button", { name: /^Views review/ })).toBeTruthy();
  stop();
});

it("rebuilds its nodes only when a room moves, closes, waits or changes members", async () => {
  const { placementOf } = await import("./tree.ts");
  const member = { name: "d", role: "lib:d", sessionId: "s1" };
  const of = (over: Partial<Room> = {}, status = "idle", unread = false) =>
    placementOf(
      fromItems([room("r", { members: [member], ...over })], (r) => r.id),
      new Map([["s1", { id: "s1", status, permissionMode: "default", unread }]]),
    );
  // Neither a message, a turn that starts, nor a member that leaves (it stays under the room).
  expect(of({ sincePerson: 3, updatedAt: "later" }, "running")).toBe(of());
  expect(of({ status: "closed" })).not.toBe(of());
  expect(of({}, "waiting")).not.toBe(of());
  // A room the person stopped waits for them: it keeps in view like one that waits.
  expect(of({ status: "paused", stoppedAt: "x" })).not.toBe(of({ status: "paused" }));
  // An unread one that left keeps the room in view, or it would go loose under a hidden ticket.
  const left = { members: [{ ...member, removedAt: "x" }] };
  expect(of(left, "idle", true)).not.toBe(of(left));
  expect(of({ members: [{ ...member, removedAt: "x" }] })).toBe(of());
  expect(of({ members: [member, { ...member, name: "e", sessionId: "s2" }] })).not.toBe(of());
});

it("hides a Closed rooms folder whose rooms all sit under tickets", async () => {
  const Row = ui.sidebarTree!.rows!.find((r) => r.kind === "rooms.closed")!.Row;
  const { container } = render(
    <TooltipProvider>
      <Row id="p1" count={0}>
        {null}
      </Row>
    </TooltipProvider>,
  );
  expect(container.textContent).toBe("");
});
