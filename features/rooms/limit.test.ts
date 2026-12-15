// Rooms and Claude's usage limit: a message waits while its recipients' providers'
// limit holds and goes out at the reset, or at once when one moves to a
// provider with room (`sessions.account`, docs/specs/providers.md 6).

import { migrate, openDatabase, type HubEvent, type VerbContext } from "@dev-hub/core";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import rooms from "./manifest.ts";
import { accountChanged, flush, setTimerContext, stopTimer } from "./rooms.ts";
import { createRoomsStore } from "./store.ts";

type Limits = Record<string, { status: string; resetsAt: string | null } | null>;

function setup() {
  const db = openDatabase(":memory:");
  migrate(db, [rooms]);
  /** The limits sessions.account answers, per session where set, and what it was asked. */
  const state = {
    limits: {} as Limits,
    bySession: {} as Record<string, Limits>,
    asked: [] as unknown[],
  };
  const sends: { id: string; text: string }[] = [];
  const ctx: VerbContext = {
    db,
    emit: () => {},
    verb: () => true,
    call: async (name: string, input: unknown) => {
      if (name === "sessions.account") {
        state.asked.push(input);
        const id = (input as { sessionId?: string }).sessionId;
        return { limits: (id && state.bySession[id]) || state.limits };
      }
      if (name === "sessions.send") {
        sends.push(input as { id: string; text: string });
        return {};
      }
      throw new Error(`unexpected ${name}`);
    },
  } as unknown as VerbContext;
  ctx.as = () => ctx;
  const store = createRoomsStore(db);
  const room = store.create({
    projectId: "p1",
    title: "Review",
    goal: "Review the diff",
    proposedBy: "user",
    members: [{ name: "reviewer", role: "reviewer" }],
  });
  store.update(room.id, { status: "open" });
  store.join(room.id, "reviewer", "s1", "k1");
  store.addMessage(room.id, "user", "reviewer", "Please look", ["reviewer"]);
  setTimerContext(ctx);
  return { ctx, state, sends, store, roomId: room.id };
}

const inAnHour = () => new Date(Date.now() + 3600_000).toISOString();
const accountEvent = (limits: Limits): HubEvent => ({
  type: "sessions.account",
  state: { id: "t1", limits },
});

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  stopTimer();
  vi.useRealTimers();
});

it("holds a message while the limit holds, and sends it at the reset", async () => {
  const h = setup();
  h.state.limits = { fiveHour: { status: "rejected", resetsAt: inAnHour() } };
  await flush(h.ctx, h.roomId);
  expect(h.sends).toHaveLength(0);
  h.state.limits = {};
  await vi.advanceTimersByTimeAsync(3600_000 + 1000);
  expect(h.sends).toHaveLength(1);
});

it("sends at once when the person switches to an account with room", async () => {
  const h = setup();
  h.state.limits = { fiveHour: { status: "rejected", resetsAt: inAnHour() } };
  await flush(h.ctx, h.roomId);
  h.state.limits = { fiveHour: { status: "allowed", resetsAt: null } };
  await accountChanged(accountEvent(h.state.limits), h.ctx);
  expect(h.sends).toHaveLength(1);
  // The old reset's timer is gone.
  await vi.advanceTimersByTimeAsync(2 * 3600_000);
  expect(h.sends).toHaveLength(1);
});

it("keeps waiting when the account now in use is held too, and does nothing while none waits", async () => {
  const h = setup();
  h.state.limits = { fiveHour: { status: "rejected", resetsAt: inAnHour() } };
  await flush(h.ctx, h.roomId);
  await accountChanged(accountEvent(h.state.limits), h.ctx);
  expect(h.sends).toHaveLength(0);
  stopTimer();
  // No timer pending: a usage report during a turn reads nothing.
  await accountChanged(accountEvent({}), h.ctx);
  expect(h.sends).toHaveLength(0);
});

it("waits for the reset of the account switched to when it is held too, not the old one's", async () => {
  const h = setup();
  h.state.limits = {
    sevenDay: { status: "rejected", resetsAt: new Date(Date.now() + 5 * 3600_000).toISOString() },
  };
  await flush(h.ctx, h.roomId);
  h.state.limits = { fiveHour: { status: "rejected", resetsAt: inAnHour() } };
  await accountChanged(accountEvent(h.state.limits), h.ctx);
  h.state.limits = {};
  await vi.advanceTimersByTimeAsync(3600_000 + 1000);
  expect(h.sends).toHaveLength(1);
});

it("asks about the recipient's own session, so another member's provider doesn't hold it", async () => {
  const h = setup();
  h.state.bySession.other = { fiveHour: { status: "rejected", resetsAt: inAnHour() } };
  await flush(h.ctx, h.roomId);
  expect(h.state.asked).toEqual([{ sessionId: "s1" }]);
  expect(h.sends).toHaveLength(1);
});

it("keeps the earliest reset when rooms wait for different providers", async () => {
  const h = setup();
  const late = h.store.create({
    projectId: "p1",
    title: "Later",
    goal: "Wait longer",
    proposedBy: "user",
    members: [{ name: "writer", role: "writer" }],
  });
  h.store.update(late.id, { status: "open" });
  h.store.join(late.id, "writer", "s2", "k2");
  h.store.addMessage(late.id, "user", "writer", "Write it", ["writer"]);
  h.state.bySession.s1 = { fiveHour: { status: "rejected", resetsAt: inAnHour() } };
  h.state.bySession.s2 = {
    fiveHour: { status: "rejected", resetsAt: new Date(Date.now() + 3 * 3600_000).toISOString() },
  };
  await flush(h.ctx, h.roomId);
  await flush(h.ctx, late.id);
  expect(h.sends).toHaveLength(0);
  h.state.bySession.s1 = {};
  await vi.advanceTimersByTimeAsync(3600_000 + 1000);
  expect(h.sends.map((s) => s.id)).toEqual(["s1"]);
  // The other room is held still: the timer is set again, to its reset.
  h.state.bySession.s2 = {};
  await vi.advanceTimersByTimeAsync(2 * 3600_000);
  expect(h.sends.map((s) => s.id)).toEqual(["s1", "s2"]);
});
