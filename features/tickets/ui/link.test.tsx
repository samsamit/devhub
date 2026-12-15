// @vitest-environment happy-dom
// Linking an existing session to a ticket from every side (T-38): the
// session's menu entries, the ticket picker they open (every ticket of the
// project, whatever the sidebar shows, found by key, source key, title or
// state), the Work tab's Link moving a session from another ticket, a room's
// member refused with its reason, and every refusal shown.

import type { HubEvent } from "@dev-hub/core/client";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Ticket } from "../contract.ts";

const hub = vi.hoisted(() => ({
  tickets: [] as Ticket[],
  rooms: [] as object[],
  calls: [] as { name: string; input: any }[],
  refuse: undefined as string | undefined,
  failTickets: false,
  listeners: new Set<(e: HubEvent) => void>(),
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string, input: any) => {
      hub.calls.push({ name, input });
      if ((name === "tickets.link" || name === "pages.link") && hub.refuse) {
        throw new Error(hub.refuse);
      }
      if (name === "tickets.link") return { ticket: null };
      if (name === "pages.link") return { page: {} };
      if (name === "tickets.list" && hub.failTickets) throw new Error("tickets are down");
      if (name === "tickets.get") return { links: {} };
      if (name === "hub.customisations") throw new Error("not in these tests");
      return {
        tickets: hub.tickets,
        projects: [{ id: "p1", name: "acme", path: "/w/acme", hidden: false }],
        sessions: [
          { id: "s1", projectId: "p1", parentId: null, title: "General work", status: "idle" },
          { id: "s2", projectId: "p1", parentId: null, title: "Older one", status: "stopped" },
          { id: "sub", projectId: "p1", parentId: "s1", title: "A subagent", status: "idle" },
          { id: "m1", projectId: "p1", parentId: null, title: "Room builder", status: "running" },
          { id: "x1", projectId: "p2", parentId: null, title: "Elsewhere", status: "idle" },
        ],
        rooms: hub.rooms,
        features: [{ name: "tickets" }, { name: "rooms" }],
      };
    },
    listenToHub: (l: { onEvent: (e: HubEvent) => void }) => {
      hub.listeners.add(l.onEvent);
      return () => hub.listeners.delete(l.onEvent);
    },
  };
});

const { fromItems } = await import("@dev-hub/core/client");
const { TicketView } = await import("./TicketView.tsx");
const { TicketDialogs, closeDialog, openDialog } = await import("./dialogs.tsx");
const { pageTicketActions, roomTicketActions, sessionTicketActions } = await import("./link.ts");
const { startLoading, ticketsStore } = await import("./data.ts");

const ticket = (id: string, number: number, extra: Partial<Ticket> = {}): Ticket => ({
  id,
  projectId: "p1",
  number,
  key: `T-${number}`,
  title: `Ticket ${id}`,
  state: "todo",
  category: "open",
  stateKnown: true,
  createdAt: "",
  updatedAt: "",
  sessionIds: [],
  roomIds: [],
  commentCount: 0,
  source: null,
  fields: {},
  ...extra,
});

const linear = (key: string) =>
  ({
    feature: "connectors",
    label: "Linear",
    key,
    live: true,
    note: null,
    details: [],
    owns: { fields: [], comments: false },
    writes: [],
    agents: true,
  }) as Ticket["source"];

const room = {
  id: "r1",
  projectId: "p1",
  title: "ENG-34 crew",
  status: "open",
  members: [{ name: "builder", sessionId: "m1" }],
};

function setTickets(...tickets: Ticket[]) {
  hub.tickets = tickets;
  act(() => ticketsStore.reset(fromItems(tickets, (t) => t.id)));
}

/** Lets the loader's calls answer. */
const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 10));
  });

const lastLink = () => hub.calls.filter((c) => c.name === "tickets.link").at(-1)?.input;

beforeEach(() => {
  hub.calls = [];
  hub.rooms = [room];
  hub.refuse = undefined;
  hub.failTickets = false;
});

afterEach(() => {
  cleanup();
  act(() => closeDialog());
});

const acme = () =>
  setTickets(
    ticket("a", 1, {
      key: "ENG-56",
      title: "Support chat: feedback",
      source: linear("ENG-56"),
    }),
    ticket("b", 2, {
      key: "ENG-34",
      title: "Team lead role",
      state: "in_progress",
      source: linear("ENG-34"),
      roomIds: ["r1"],
    }),
    ticket("c", 3, { key: "ENG-21", title: "Old export", state: "done", category: "done" }),
    ticket("d", 4, { key: "ENG-78", title: "Linked here", sessionIds: ["s2"] }),
    { ...ticket("e", 1, { key: "OTHER-1", title: "Another project's" }), projectId: "p2" },
  );

describe("the session's menu (T-38)", () => {
  it("offers Link to ticket… on a top-level session, none on a subsession", async () => {
    acme();
    const stop = startLoading();
    await settle();
    const labels = (id: string) =>
      sessionTicketActions(id).map((a) => (a.type === "item" ? a.label : a.type));
    expect(labels("s1")).toEqual(["Link to ticket…"]);
    expect(labels("s2")).toEqual(["Move to another ticket…", "Unlink from ENG-78"]);
    expect(labels("sub")).toEqual([]);
    // A room's member: the picker says why it can't be linked on its own.
    expect(labels("m1")).toEqual(["Link to ticket…"]);
    // A session neither side knows gets nothing; the owner's summary decides when given.
    expect(labels("unknown")).toEqual([]);
    expect(sessionTicketActions("unknown", { parentId: "s1" })).toEqual([]);
    expect(sessionTicketActions("unknown", { parentId: null }).length).toBe(1);
    stop();
  });

  it("unlinks from the session's side", async () => {
    acme();
    render(<TicketDialogs />);
    await settle();
    const unlink = sessionTicketActions("s2").find(
      (a) => a.type === "item" && a.label.startsWith("Unlink"),
    );
    act(() => {
      if (unlink?.type === "item") unlink.onSelect();
    });
    await settle();
    expect(lastLink()).toEqual({ projectId: "p1", sessionId: "s2", ticketId: null });
  });
});

describe("the ticket picker (T-38)", () => {
  const pick = async (sessionId: string) => {
    acme();
    render(<TicketDialogs />);
    await settle();
    act(() => openDialog({ kind: "pick", sessionId }));
    return screen.findByRole("dialog");
  };

  it("lists every ticket of the session's project, open first, done reachable", async () => {
    const dialog = await pick("s1");
    expect(within(dialog).getByText(/Link "General work" to a ticket/)).toBeTruthy();
    const items = [...dialog.querySelectorAll("[cmdk-item]")].map(
      (el) => el.querySelector("[data-key]")?.textContent,
    );
    // Open ones first (also those the sidebar filter hides), then done; not p2's.
    expect(items).toEqual(["ENG-56", "ENG-34", "ENG-78", "ENG-21"]);
    expect(within(dialog).getByText("Done")).toBeTruthy();
  });

  it("finds a ticket by its source key, its T- number, its title or its state", async () => {
    const dialog = await pick("s1");
    const input = within(dialog).getByRole("combobox");
    const shown = () =>
      [...dialog.querySelectorAll("[cmdk-item]")].map(
        (el) => el.querySelector("[data-key]")?.textContent,
      );
    fireEvent.change(input, { target: { value: "ENG-34" } });
    expect(shown()).toEqual(["ENG-34"]);
    fireEvent.change(input, { target: { value: "T-3" } });
    expect(shown()).toEqual(["ENG-21"]);
    fireEvent.change(input, { target: { value: "lead role" } });
    expect(shown()).toEqual(["ENG-34"]);
    fireEvent.change(input, { target: { value: "in_progress" } });
    expect(shown()).toEqual(["ENG-34"]);
    fireEvent.change(input, { target: { value: "nothing like it" } });
    expect(within(dialog).getByText("No ticket matches.")).toBeTruthy();
  });

  it("links the session to the ticket picked", async () => {
    const dialog = await pick("s1");
    fireEvent.click(within(dialog).getByText("Support chat: feedback"));
    await settle();
    expect(lastLink()).toEqual({ projectId: "p1", sessionId: "s1", ticketId: "a" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("moves a session already on another ticket, saying where it is now", async () => {
    const dialog = await pick("s2");
    expect(within(dialog).getByText(/on ENG-78 now/)).toBeTruthy();
    const here = within(dialog).getByText("Linked here").closest("[cmdk-item]")!;
    expect(here.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(within(dialog).getByText("Support chat: feedback"));
    await settle();
    expect(lastLink()).toEqual({
      projectId: "p1",
      sessionId: "s2",
      ticketId: "a",
      move: true,
    });
  });

  it("says why a room's member can't be linked on its own, and lists nothing", async () => {
    const dialog = await pick("m1");
    expect(within(dialog).getByText(/member of the room "ENG-34 crew"/)).toBeTruthy();
    expect(dialog.querySelectorAll("[cmdk-item]").length).toBe(0);
  });

  it("shows the tickets' load error instead of an empty list", async () => {
    hub.failTickets = true;
    const dialog = await pick("s1");
    expect(await within(dialog).findByRole("alert")).toBeTruthy();
    expect(within(dialog).queryByText(/No ticket in this project/)).toBeNull();
  });

  it("shows a refusal in the dialog, which stays open", async () => {
    hub.refuse = "the ticket was deleted";
    const dialog = await pick("s1");
    fireEvent.click(within(dialog).getByText("Support chat: feedback"));
    await settle();
    expect(within(dialog).getByText(/The ticket was deleted/)).toBeTruthy();
  });
});

describe("the Work tab's Link (T-38)", () => {
  const openLink = async (ticketId: string) => {
    acme();
    render(
      <>
        <TicketView params={{ id: ticketId }} pane="center" />
        <TicketDialogs />
      </>,
    );
    await settle();
    act(() => openDialog({ kind: "link", ticketId }));
    return screen.findByRole("dialog");
  };

  it("lists the project's top-level sessions, running and stopped, newest first", async () => {
    const dialog = await openLink("a");
    const sessions = within(dialog).getByRole("group", { name: "Sessions" });
    const titles = [...sessions.querySelectorAll("[cmdk-item]")].map(
      (el) => el.querySelector("[title]")?.textContent,
    );
    expect(titles).toEqual(["Room builder", "Older one", "General work"]);
  });

  it("moves a session from another ticket with Move here, in one call", async () => {
    const dialog = await openLink("a");
    const other = within(dialog).getByText("Older one").closest("[cmdk-item]") as HTMLElement;
    expect(other.getAttribute("aria-disabled")).not.toBe("true");
    expect(within(other).getByText("on ENG-78 · Move here")).toBeTruthy();
    fireEvent.click(other);
    await settle();
    expect(lastLink()).toEqual({ projectId: "p1", sessionId: "s2", ticketId: "a", move: true });
  });

  it("shows a room's member as with its room, not pickable", async () => {
    const dialog = await openLink("a");
    const member = within(dialog).getByText("Room builder").closest("[cmdk-item]") as HTMLElement;
    expect(member.getAttribute("aria-disabled")).toBe("true");
    expect(within(member).getByText("on ENG-34 with its room")).toBeTruthy();
  });

  it("says no session matches a search that finds none", async () => {
    const dialog = await openLink("a");
    fireEvent.change(within(dialog).getByRole("combobox"), { target: { value: "zzz" } });
    expect(within(dialog).getByText("No session or room matches.")).toBeTruthy();
  });
});

describe("a room's and a page's menu (T-43)", () => {
  const labels = (actions: ReturnType<typeof roomTicketActions>) =>
    actions.map((a) => (a.type === "item" ? a.label : a.type));
  const select = (actions: ReturnType<typeof roomTicketActions>, label: string) => {
    const action = actions.find((a) => a.type === "item" && a.label.startsWith(label));
    act(() => {
      if (action?.type === "item") action.onSelect();
    });
  };
  const freeRoom = { id: "r2", projectId: "p1", title: "Docs crew", status: "open", members: [] };
  const plan = (ticket: { id: string; key: string } | null) => ({
    id: "pg1",
    projectId: "p1",
    title: "The plan",
    ticket,
  });

  it("offers Link to ticket… on a room on none, Unlink on a linked room", async () => {
    hub.rooms = [room, freeRoom];
    acme();
    const stop = startLoading();
    await settle();
    expect(labels(roomTicketActions("r2", freeRoom))).toEqual(["Link to ticket…"]);
    expect(labels(roomTicketActions("r1", room))).toEqual(["Unlink from ENG-34"]);
    stop();
  });

  it("links a room to the ticket picked, and unlinks it", async () => {
    hub.rooms = [room, freeRoom];
    acme();
    render(<TicketDialogs />);
    await settle();
    select(roomTicketActions("r2", freeRoom), "Link to ticket");
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/Link "Docs crew" to a ticket/)).toBeTruthy();
    fireEvent.click(within(dialog).getByText("Support chat: feedback"));
    await settle();
    expect(lastLink()).toEqual({ projectId: "p1", roomId: "r2", ticketId: "a" });
    expect(screen.queryByRole("dialog")).toBeNull();
    select(roomTicketActions("r1", room), "Unlink");
    await settle();
    expect(lastLink()).toEqual({ projectId: "p1", roomId: "r1", ticketId: null });
  });

  it("shows a room's refused link in the picker", async () => {
    hub.rooms = [room, freeRoom];
    hub.refuse = "the room's member builder is on ticket ENG-78 already";
    acme();
    render(<TicketDialogs />);
    await settle();
    select(roomTicketActions("r2", freeRoom), "Link to ticket");
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByText("Support chat: feedback"));
    await settle();
    expect(within(dialog).getByText(/on ticket ENG-78 already/i)).toBeTruthy();
  });

  it("offers a page Link, or Move and Unlink once it is on a ticket", () => {
    expect(labels(pageTicketActions("pg1", plan(null)))).toEqual(["Link to ticket…"]);
    expect(labels(pageTicketActions("pg1", plan({ id: "a", key: "ENG-56" })))).toEqual([
      "Move to another ticket…",
      "Unlink from ENG-56",
    ]);
    expect(pageTicketActions("pg1", undefined)).toEqual([]);
  });

  it("links a page through pages.link, and unlinks it", async () => {
    acme();
    render(<TicketDialogs />);
    await settle();
    select(pageTicketActions("pg1", plan({ id: "a", key: "ENG-56" })), "Move");
    const dialog = await screen.findByRole("dialog");
    const here = within(dialog).getByText("Support chat: feedback").closest("[cmdk-item]")!;
    expect(here.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(within(dialog).getByText("Team lead role"));
    await settle();
    const pageLink = () => hub.calls.filter((c) => c.name === "pages.link").at(-1)?.input;
    expect(pageLink()).toEqual({ projectId: "p1", id: "pg1", ticketId: "b" });
    select(pageTicketActions("pg1", plan({ id: "a", key: "ENG-56" })), "Unlink");
    await settle();
    expect(pageLink()).toEqual({ projectId: "p1", id: "pg1", ticketId: null });
  });

  it("opens the picker with the reason when a page's unlink is refused", async () => {
    hub.refuse = "the page was deleted";
    acme();
    render(<TicketDialogs />);
    await settle();
    select(pageTicketActions("pg1", plan({ id: "a", key: "ENG-56" })), "Unlink");
    await settle();
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/The page was deleted/)).toBeTruthy();
  });
});
