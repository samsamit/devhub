import { emptyState, fromItems } from "@dev-hub/core/client";
import { describe, expect, it } from "vite-plus/test";
import type { Message, Room } from "../contract.ts";
import {
  applyMessageEvent,
  applyRoomsEvent,
  applyParentEvent,
  applySessionEvent,
  waitsForLimit,
} from "./apply.ts";

const room = (id: string, status: Room["status"] = "open"): Room => ({
  id,
  projectId: "p1",
  title: id,
  goal: "g",
  status,
  proposedBy: "user",
  sincePerson: 0,
  lastForYou: null,
  members: [],
  createdAt: "t",
  updatedAt: "t",
});
const message = (id: string, seq: number, recipients: Message["recipients"] = {}): Message => ({
  id,
  roomId: "r1",
  seq,
  from: "builder",
  to: "reviewer",
  text: "hi",
  recipients,
  createdAt: "t",
});

describe("rooms apply", () => {
  it("adds, replaces and removes rooms, keeping the others' identity", () => {
    let state = applyRoomsEvent(emptyState, { type: "rooms.upserted", room: room("a") });
    state = applyRoomsEvent(state, { type: "rooms.upserted", room: room("b") });
    const a = state.items.get("a");
    state = applyRoomsEvent(state, { type: "rooms.upserted", room: room("b", "paused") });
    expect(state.items.get("a")).toBe(a);
    expect(state.items.get("b")?.status).toBe("paused");
    state = applyRoomsEvent(state, { type: "rooms.removed", roomId: "a", projectId: "p1" });
    expect(state.ids).toEqual(["b"]);
  });

  it("keeps one room's log in seq order and ignores other rooms", () => {
    const apply = applyMessageEvent("r1");
    let state = fromItems([message("m2", 2)], (m) => m.id);
    state = apply(state, {
      type: "rooms.message",
      roomId: "r1",
      projectId: "p1",
      message: message("m1", 1),
    });
    expect(state.ids).toEqual(["m1", "m2"]);
    const other = apply(state, {
      type: "rooms.message",
      roomId: "r2",
      projectId: "p1",
      message: message("x", 3),
    });
    expect(other).toBe(state);
    const m1 = state.items.get("m1");
    state = apply(state, {
      type: "rooms.message",
      roomId: "r1",
      projectId: "p1",
      message: message("m2", 2, { reviewer: "delivered" }),
    });
    expect(state.items.get("m1")).toBe(m1);
    expect(state.items.get("m2")?.recipients).toEqual({ reviewer: "delivered" });
  });

  it("keeps each subsession's parent, and leaves unchanged ones alone", () => {
    const upserted = (id: string, parentId: string | null) => ({
      type: "sessions.upserted",
      session: { id, parentId },
    });
    const state = applyParentEvent(emptyState, upserted("sub", "s1"));
    expect(state.items.get("sub")).toEqual({ id: "sub", parentId: "s1" });
    expect(applyParentEvent(state, upserted("sub", "s1"))).toBe(state);
    expect(applyParentEvent(state, upserted("s2", null))).toBe(state);
    expect(applyParentEvent(state, { type: "sessions.removed", id: "sub" }).ids).toEqual([]);
  });

  it("follows top-level sessions' status and leaves unchanged ones alone", () => {
    const session = { id: "s1", status: "running", permissionMode: "default", parentId: null };
    let state = applySessionEvent(emptyState, { type: "sessions.upserted", session });
    const same = applySessionEvent(state, { type: "sessions.upserted", session });
    expect(same).toBe(state);
    state = applySessionEvent(state, {
      type: "sessions.upserted",
      session: { ...session, id: "sub", parentId: "s1" },
    });
    expect(state.ids).toEqual(["s1"]);
    // How it may reach the person: kept when narrower than `all`.
    state = applySessionEvent(state, {
      type: "sessions.upserted",
      session: { ...session, contact: "permissions" },
    });
    expect(state.items.get("s1")?.contact).toBe("permissions");
    state = applySessionEvent(state, {
      type: "sessions.upserted",
      session: { ...session, contact: "all" },
    });
    expect(state.items.get("s1")?.contact).toBeUndefined();
    // Its cost, so the room's cost reads again after a turn.
    state = applySessionEvent(state, {
      type: "sessions.upserted",
      session: { ...session, estimatedCostUsd: 0.4 },
    });
    expect(state.items.get("s1")?.cost).toBe(0.4);
    state = applySessionEvent(state, { type: "sessions.removed", id: "s1" });
    expect(state.ids).toEqual([]);
  });

  it("says an open room with waiting messages waits for the usage limit", () => {
    expect(waitsForLimit(room("a"), [message("m", 1, { reviewer: "waiting" })])).toBe(true);
    expect(waitsForLimit(room("a", "paused"), [message("m", 1, { reviewer: "waiting" })])).toBe(
      false,
    );
    expect(waitsForLimit(room("a"), [message("m", 1, { reviewer: "delivered" })])).toBe(false);
  });
});
