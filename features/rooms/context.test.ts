// The room's context provider (docs/specs/context-picker.md 4).

import { migrate, openDatabase, type VerbContext } from "@dev-hub/core";
import { expect, it } from "vite-plus/test";
import { roomContext } from "./context.ts";
import rooms from "./manifest.ts";
import { createRoomsStore } from "./store.ts";

function setup() {
  const db = openDatabase(":memory:");
  migrate(db, [rooms]);
  const ctx: VerbContext = { db, emit: () => {} };
  const store = createRoomsStore(db);
  const room = store.create({
    projectId: "p1",
    title: "Dunning emails",
    goal: "Plan and build the dunning emails.",
    proposedBy: "user",
    members: [
      { name: "planner", role: "dev-hub:architect" },
      { name: "builder", role: "dev-hub:builder" },
    ],
  });
  for (let i = 1; i <= 12; i++) store.addMessage(room.id, "planner", "all", `message ${i}`, []);
  return { ctx, room };
}

it("is in the rooms manifest", () => {
  expect(rooms.context?.map((p) => p.kind)).toEqual(["room"]);
});

it("briefs a room: title, status, goal, members and its last 10 messages", async () => {
  const { ctx, room } = setup();
  const brief = (await roomContext.read(
    { target: room.id, params: { project: "p1" } },
    "brief",
    ctx,
  ))!;
  expect(brief.title).toBe("Dunning emails");
  expect(brief.text).toContain('Room "Dunning emails" (status: proposed)');
  expect(brief.text).toContain("Plan and build the dunning emails.");
  expect(brief.text).toContain("planner (dev-hub:architect)");
  expect(brief.text).toContain("message 12");
  expect(brief.text).toContain("message 3");
  expect(brief.text).not.toMatch(/message 2\b/);
  const full = (await roomContext.read({ target: room.id, params: {} }, "full", ctx))!;
  expect(full.text).toMatch(/message 1\b/);
});

it("is null for an unknown room, or one of another project", async () => {
  const { ctx, room } = setup();
  expect(await roomContext.read({ target: "nope", params: {} }, "brief", ctx)).toBeNull();
  expect(
    await roomContext.read({ target: room.id, params: { project: "p2" } }, "brief", ctx),
  ).toBeNull();
});
