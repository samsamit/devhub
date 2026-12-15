// The shared loader: tickets and projects load together, events that arrive
// while the load is in flight apply on top of it, and a reconnect loads again.

import type { HubEvent } from "@dev-hub/core/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const hub = vi.hoisted(() => ({
  answers: new Map<string, () => Promise<unknown>>(),
  calls: [] as string[],
  listener: undefined as { onEvent: (e: HubEvent) => void; onReconnect?: () => void } | undefined,
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: (name: string) => {
      hub.calls.push(name);
      return hub.answers.get(name)?.() ?? Promise.resolve({ sessions: [] });
    },
    listenToHub: (l: typeof hub.listener) => {
      hub.listener = l;
      return () => (hub.listener = undefined);
    },
  };
});

const { loadState, projectTicketsStore, startLoading, ticketsStore } = await import("./data.ts");

const ticket = (id: string, number: number) => ({
  id,
  projectId: "p1",
  number,
  key: `T-${number}`,
  title: id,
  state: "todo",
  category: "open",
  stateKnown: true,
  createdAt: "",
  updatedAt: "",
  sessionIds: [],
  roomIds: [],
  fields: {},
});

let release: (() => void) | undefined;
afterEach(() => {
  release?.();
  hub.calls.length = 0;
  hub.answers.clear();
});

describe("the tickets loader", () => {
  it("applies an event that came while the load was in flight on top of the loaded list", async () => {
    let answer!: (v: unknown) => void;
    hub.answers.set("tickets.list", () => new Promise((r) => (answer = r)));
    hub.answers.set("projects.list", async () => ({
      projects: [{ id: "p1", name: "one", path: "/one", hidden: false }],
    }));
    release = startLoading();
    hub.listener!.onEvent({ type: "tickets.upserted", ticket: ticket("new", 2) });
    answer({ tickets: [ticket("old", 1)] });
    await vi.waitFor(() => expect(loadState.get()).toEqual({ state: "ready" }));
    expect([...ticketsStore.getState().items.keys()].toSorted()).toEqual(["new", "old"]);
    expect(projectTicketsStore.getState().items.get("p1")!.byState).toEqual({
      todo: ["old", "new"],
    });
  });

  it("is an error when the projects don't load, and loads again on a reconnect", async () => {
    hub.answers.set("tickets.list", async () => ({ tickets: [] }));
    hub.answers.set("projects.list", async () => {
      throw new Error("projects is off");
    });
    release = startLoading();
    await vi.waitFor(() =>
      expect(loadState.get()).toEqual({ state: "error", message: "Projects is off." }),
    );
    hub.answers.set("projects.list", async () => ({ projects: [] }));
    hub.listener!.onReconnect!();
    await vi.waitFor(() => expect(loadState.get()).toEqual({ state: "ready" }));
    expect(hub.calls.filter((c) => c === "tickets.list")).toHaveLength(2);
  });
});
