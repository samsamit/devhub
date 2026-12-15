// @vitest-environment happy-dom
// The session badge: it loads tickets itself, shows the key of its session's
// ticket (a subsession shows its parent's), nothing without one; passive it
// holds no interactive element, otherwise it is a button opening the ticket.

import { layoutStore, type HubEvent } from "@dev-hub/core/client";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const hub = vi.hoisted(() => ({
  onEvent: undefined as ((e: HubEvent) => void) | undefined,
  calls: [] as string[],
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string) => (
      hub.calls.push(name),
      {
        tickets: [
          {
            id: "t1",
            projectId: "p1",
            number: 12,
            key: "T-12",
            title: "Ticket views",
            state: "doing",
            category: "open",
            stateKnown: true,
            createdAt: "",
            updatedAt: "",
            sessionIds: ["s1"],
            roomIds: [],
            fields: {},
          },
        ],
        projects: [{ id: "p1", name: "dev-hub", path: "/w", hidden: false }],
        features: [{ name: "tickets" }, { name: "rooms" }],
        rooms: [
          {
            id: "r1",
            projectId: "p1",
            title: "Review",
            status: "open",
            members: [
              { name: "builder", sessionId: "m1" },
              { name: "lead", sessionId: "rl" },
            ],
          },
        ],
        sessions: [
          { id: "m1", projectId: "p1", parentId: null, title: "Builder", status: "idle" },
          { id: "s1", projectId: "p1", parentId: null, title: "Work", status: "running" },
          { id: "sub", projectId: "p1", parentId: "s1", title: "Explore", status: "running" },
          { id: "free", projectId: "p1", parentId: null, title: "Other", status: "idle" },
          { id: "rl", projectId: "p1", parentId: null, title: "lead · Review", status: "idle" },
        ],
      }
    ),
    listenToHub: (l: { onEvent: (e: HubEvent) => void }) => {
      hub.onEvent = l.onEvent;
      return () => (hub.onEvent = undefined);
    },
  };
});

const { TicketBadge } = await import("./badge.tsx");
const { loadState, sessionsStore, ticketsStore } = await import("./data.ts");

afterEach(() => {
  cleanup();
  loadState.set({ state: "loading" });
});

describe("the session badge", () => {
  it("is passive in a tree row: the key as text, with no interactive element", async () => {
    const { container } = render(<TicketBadge id="s1" passive />);
    expect(await screen.findByText("T-12")).toBeTruthy();
    expect(container.querySelector("button, a, input, [tabindex]")).toBeNull();
  });

  it("shows a subsession its parent's ticket, and nothing for a session without one", async () => {
    const { container } = render(
      <>
        <TicketBadge id="sub" passive />
        <span data-free>
          <TicketBadge id="free" passive />
        </span>
      </>,
    );
    expect(await screen.findByText("T-12")).toBeTruthy();
    expect(container.querySelector("[data-free]")!.childElementCount).toBe(0);
  });

  it("is a button in the info bar that opens the ticket beside the session", async () => {
    layoutStore.openView({ kind: "session", params: { id: "s1" } }, "center");
    render(<TicketBadge id="s1" passive={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Open ticket T-12" }));
    expect(layoutStore.getState().views.right).toEqual({ kind: "ticket", params: { id: "t1" } });
    expect(layoutStore.getState().views.center?.kind).toBe("session");
  });

  it("goes when the session is unlinked", async () => {
    render(<TicketBadge id="s1" passive />);
    await screen.findByText("T-12");
    act(() => {
      hub.onEvent?.({
        type: "tickets.upserted",
        ticket: { ...ticketsStore.getState().items.get("t1")!, sessionIds: [] },
      });
      ticketsStore.flush();
      sessionsStore.flush();
    });
    expect(screen.queryByText("T-12")).toBeNull();
  });

  it("shows the ticket on a linked room's members, its own lead included (T-57)", async () => {
    const { container } = render(
      <>
        <TicketBadge id="s1" passive />
        <span data-member>
          <TicketBadge id="m1" passive />
        </span>
        <span data-lead>
          <TicketBadge id="rl" passive />
        </span>
        <span data-free>
          <TicketBadge id="free" passive />
        </span>
      </>,
    );
    await screen.findByText("T-12");
    expect(container.querySelector("[data-member]")!.childElementCount).toBe(0);
    expect(container.querySelector("[data-lead]")!.childElementCount).toBe(0);
    act(() => {
      hub.onEvent?.({
        type: "tickets.upserted",
        ticket: { ...ticketsStore.getState().items.get("t1")!, roomIds: ["r1"] },
      });
      ticketsStore.flush();
    });
    expect(container.querySelector("[data-member]")!.textContent).toBe("T-12");
    expect(container.querySelector("[data-lead]")!.textContent).toBe("T-12");
    expect(container.querySelector("[data-free]")!.childElementCount).toBe(0);
  });

  it("shares one load among many badges", async () => {
    hub.calls = [];
    render(
      <>
        {Array.from({ length: 50 }, (_, i) => (
          <TicketBadge key={i} id={i % 2 ? "s1" : "free"} passive />
        ))}
      </>,
    );
    expect(await screen.findAllByText("T-12")).toHaveLength(25);
    expect(hub.calls.filter((n) => n === "tickets.list")).toHaveLength(1);
    expect(hub.calls.filter((n) => n === "sessions.list")).toHaveLength(1);
  });
});

it("shows nothing in a row under its own ticket in the sidebar's tree", async () => {
  const { UnderTicket, TicketBadge: Badge } = await import("./badge.tsx");
  const { sessionTicketsStore: index, ticketsStore: tickets } = await import("./data.ts");
  const { fromItems: items } = await import("@dev-hub/core/client");
  index.reset(items([{ id: "s1", ticketId: "t1" }], (x) => x.id));
  const t1 = { id: "t1", projectId: "p1", number: 9, key: "T-9", title: "x", state: "todo" };
  const ticket = { ...t1, category: "open", stateKnown: true, createdAt: "", updatedAt: "" };
  const links = { sessionIds: ["s1"], roomIds: [], commentCount: 0, source: null, fields: {} };
  const full = { ...ticket, ...links } as Parameters<
    typeof tickets.reset
  >[0]["items"] extends ReadonlyMap<string, infer T>
    ? T
    : never;
  tickets.reset(items([full], (x) => x.id));
  const { container } = render(
    <>
      <UnderTicket.Provider value="t1">
        <span data-under>
          <Badge id="s1" passive />
        </span>
      </UnderTicket.Provider>
      <span data-elsewhere>
        <Badge id="s1" passive />
      </span>
    </>,
  );
  expect(container.querySelector("[data-under]")?.textContent).toBe("");
  expect(container.querySelector("[data-elsewhere]")?.textContent).toBe("T-9");
});

describe("the room badge (T-37)", () => {
  it("shows a linked room's ticket key, passive as text, else a button opening the ticket", async () => {
    const { RoomTicketBadge } = await import("./badge.tsx");
    const { container } = render(
      <span data-room>
        <RoomTicketBadge id="r1" passive />
      </span>,
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(container.querySelector("[data-room]")!.childElementCount).toBe(0);
    act(() => {
      hub.onEvent?.({
        type: "tickets.upserted",
        ticket: { ...ticketsStore.getState().items.get("t1")!, roomIds: ["r1"] },
      });
      ticketsStore.flush();
    });
    expect(container.querySelector("[data-room]")!.textContent).toBe("T-12");
    expect(container.querySelector("button")).toBeNull();
    cleanup();
    render(<RoomTicketBadge id="r1" passive={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Open ticket T-12" }));
    expect(layoutStore.getState().views.right).toEqual({ kind: "ticket", params: { id: "t1" } });
  });
});
