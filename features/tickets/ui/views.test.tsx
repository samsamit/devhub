// @vitest-environment happy-dom
// The views following a project's documents (spec 8.7, 9.1): a card's entries
// shown by their conditions and drawn in their tones, a name the structure no
// longer has showing nothing, a condition re-rendering only its own card, and
// the ticket page's sections, More fields and comment thread.

import type { CustomisationItem, HubEvent } from "@dev-hub/core/client";
import { PAGE_COLUMN } from "@dev-hub/core/ui";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Profiler, useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Comment, Ticket } from "../contract.ts";

const hub = vi.hoisted(() => ({
  tickets: [] as Ticket[],
  comments: [] as Comment[],
  rooms: [] as object[],
  features: ["tickets", "rooms"],
  /** Why tickets.start refuses, when a test has it refuse. */
  refuse: "",
  /** tickets.start finds a room the page didn't know of. */
  existing: false,
  calls: [] as { name: string; input: any }[],
  listeners: new Set<(e: HubEvent) => void>(),
  reconnects: new Set<() => void>(),
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string, input: any) => {
      hub.calls.push({ name, input });
      if (name === "tickets.comments") return { comments: hub.comments, more: false };
      if (name === "tickets.comment") return { comment: hub.comments[0] };
      if (name === "tickets.get") return { links: {} };
      if (name === "tickets.start") {
        if (hub.refuse) throw new Error(hub.refuse);
        if (input.as !== "room") return { session: { id: "s9" } };
        return { room: { id: "r9" }, ...(hub.existing ? { existing: true } : {}) };
      }
      if (name === "hub.customisations") throw new Error("not in these tests");
      return {
        tickets: hub.tickets,
        projects: [{ id: "p1", name: "dev-hub", path: "/w/dev-hub", hidden: false }],
        sessions: [
          { id: "s1", projectId: "p1", parentId: null, title: "Work", status: "idle" },
          { id: "m1", projectId: "p1", parentId: null, title: "Builder at work", status: "idle" },
        ],
        rooms: hub.rooms,
        features: hub.features.map((name) => ({ name })),
      };
    },
    listenToHub: (l: { onEvent: (e: HubEvent) => void; onReconnect?: () => void }) => {
      hub.listeners.add(l.onEvent);
      if (l.onReconnect) hub.reconnects.add(l.onReconnect);
      return () => {
        hub.listeners.delete(l.onEvent);
        if (l.onReconnect) hub.reconnects.delete(l.onReconnect);
      };
    },
  };
});

const { customisationStore } = await import("@dev-hub/core/client");
const { TicketCard, useTicket } = await import("./card.tsx");
const { layoutFromSlots } = await import("../layouts.ts");
const { structureFrom } = await import("../structure.ts");
const { TicketView } = await import("./TicketView.tsx");
const { TicketDialogs, openDialog } = await import("./dialogs.tsx");
const {
  loadState,
  roomsStore,
  sessionsStore,
  summariesStore,
  threadsStore,
  ticketsStore,
  workLoaded,
} = await import("./data.ts");
const { fromItems } = await import("@dev-hub/core/client");
const coreTabs = await import("@dev-hub/core/client");

const structure = {
  states: [
    { name: "todo", category: "open" },
    { name: "done", category: "done" },
  ],
  fields: [
    { name: "description", label: "Description", type: "markdown", options: "" },
    { name: "status", label: "Status", type: "choice", options: "ok, blocked" },
    { name: "owner", label: "Owner", type: "text", options: "" },
    { name: "discussion", label: "Discussion", type: "comments", options: "" },
    { name: "extra", label: "Extra", type: "comments", options: "" },
  ],
};

const blocked = { on: "field.status", is: "blocked" };

/** The structure last put in force: an old card document is upgraded against it. */
let inForce: object = {};

/**
 * Puts a document in force for p1. An old card document (`start`, `end`,
 * `below`) goes in upgraded, as the hub reads it (T-19), so each test checks
 * that the upgrade draws as before.
 */
function customise(name: string, doc: object, extra: object = {}) {
  if (name === "structure") inForce = doc;
  const document = "below" in doc ? { rows: layoutFromSlots(doc, structureFrom(inForce)) } : doc;
  act(() => {
    const customisation = { project: "p1", feature: "tickets", name, document, ...extra };
    customisationStore.dispatch({
      type: "hub.customised",
      customisation: customisation as unknown as CustomisationItem,
    });
    customisationStore.flush();
  });
}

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

function setTickets(...tickets: Ticket[]) {
  hub.tickets = tickets;
  act(() => ticketsStore.reset(fromItems(tickets, (t) => t.id)));
}

function emit(event: HubEvent) {
  act(() => {
    // The page runs the shared loader, which listens; a bare card has no listener.
    if (hub.listeners.size > 0) for (const l of hub.listeners) l(event);
    else ticketsStore.dispatch(event);
    ticketsStore.flush();
    threadsStore.flush();
    roomsStore.flush();
  });
}

const renders = new Map<string, number>();
const counted = (id: string) => () => renders.set(id, (renders.get(id) ?? 0) + 1);

function Card({ id }: { id: string }) {
  const t = useTicket(id);
  return t ? (
    <Profiler id={id} onRender={counted(id)}>
      <TicketCard ticket={t} data-testid={id} />
    </Profiler>
  ) : null;
}

beforeEach(() => {
  renders.clear();
  hub.calls = [];
  hub.comments = [];
  customise("structure", structure);
  customise("card", {
    start: ["key"],
    end: [{ part: "field.status", when: [blocked], tone: "danger" }],
    below: [
      "state",
      "field.gone",
      { part: "field.owner", when: [{ on: "sessions", is: "running" }] },
    ],
  });
  customise("page", {
    sections: [
      { part: "field.status", when: [{ on: "field.status", not: "ok" }], tone: "warning" },
      "field.discussion",
      "sessions",
    ],
  });
  act(() => {
    sessionsStore.reset(
      fromItems(
        [{ id: "s1", projectId: "p1", parentId: null, title: "Work", status: "idle" }],
        (s) => s.id,
      ),
    );
  });
});

afterEach(() => {
  cleanup();
  loadState.set({ state: "loading" });
});

describe("a card following the card document", () => {
  it("shows an entry only while its condition holds, in its tone; a gone name shows nothing", () => {
    setTickets(
      ticket("a", 1, { fields: { status: "blocked", owner: "Ana" } }),
      ticket("b", 2, { fields: { status: "ok" } }),
    );
    render(
      <>
        <Card id="a" />
        <Card id="b" />
      </>,
    );
    const a = screen.getByTestId("a");
    // The first copy is the one drawn; the copies after it are measured, unseen.
    const blockedA = within(a).getAllByText("blocked")[0]!;
    expect(blockedA.className).toContain("text-status-danger");
    expect(blockedA.className).toContain("bg-status-danger-soft");
    // The owner shows only while a session runs; field.gone names nothing and shows nothing.
    expect(within(a).queryByText("Ana")).toBeNull();
    expect(within(screen.getByTestId("b")).queryByText("ok")).toBeNull();
    const b = screen.getByTestId("b");
    expect(b.querySelector("[data-slot=item-description]")!.textContent).toBe("Todo");
    expect(b.querySelector("[data-slot=item-actions]")).toBeNull();
  });

  it("shows a web link by its field's name, opened by a click without opening the ticket", () => {
    customise("structure", {
      ...structure,
      fields: [
        ...structure.fields,
        { name: "pr", label: "PR", type: "link", options: "" },
        { name: "notes", label: "Notes", type: "link", options: "" },
      ],
    });
    customise("card", { start: ["key"], end: [], below: ["field.pr", "field.notes"] });
    setTickets(
      ticket("a", 1, { fields: { pr: "https://review.example/p/T-1?tab=pr", notes: "docs/x.md" } }),
    );
    const t = ticketsStore.getState().items.get("a")!;
    const opened = vi.spyOn(window, "open").mockImplementation(() => null);
    const onClick = vi.fn();
    render(<TicketCard ticket={t} data-testid="a" onClick={onClick} />);
    const pr = screen.getAllByLabelText("PR: https://review.example/p/T-1?tab=pr")[0]!;
    expect(pr.textContent).toBe("PR");
    expect(pr.getAttribute("title")).toBe("https://review.example/p/T-1?tab=pr");
    fireEvent.click(pr);
    expect(opened).toHaveBeenCalledWith(
      "https://review.example/p/T-1?tab=pr",
      "_blank",
      "noopener,noreferrer",
    );
    expect(onClick).not.toHaveBeenCalled();
    // A path in the project stays its text.
    expect(within(screen.getByTestId("a")).getAllByText("docs/x.md")[0]).toBeTruthy();
    opened.mockRestore();
  });

  it("keeps the end entries beside the title on the board's fuller card", () => {
    setTickets(ticket("a", 1, { fields: { status: "blocked" } }));
    const t = ticketsStore.getState().items.get("a")!;
    render(<TicketCard ticket={t} data-testid="a" />);
    const card = screen.getByTestId("a");
    const end = card.querySelector<HTMLElement>("[data-slot=item-actions]")!;
    expect(within(end).getByText("blocked")).toBeTruthy();
    const meta = card.querySelector<HTMLElement>("[data-slot=item-description]")!;
    expect(within(meta).queryByText("blocked")).toBeNull();
    // Its meta line stays one line, as before.
    expect(within(meta).getByText("Todo").parentElement!.className).not.toContain("flex-wrap");
  });

  it("re-renders only the card whose facts changed", () => {
    setTickets(
      ticket("a", 1, { fields: { status: "ok" }, sessionIds: ["s1"] }),
      ticket("b", 2, { fields: { status: "ok", owner: "Bo" } }),
    );
    render(
      <>
        <Card id="a" />
        <Card id="b" />
      </>,
    );
    renders.clear();
    emit({ type: "tickets.upserted", ticket: ticket("b", 2, { fields: { status: "blocked" } }) });
    expect(renders.get("a")).toBeUndefined();
    // Once for the change, once more as it measures its new words.
    expect(renders.get("b")).toBeGreaterThan(0);
    expect(within(screen.getByTestId("b")).getAllByText("blocked")[0]).toBeTruthy();
    // A session's status: only the card whose ticket has it, as its condition tests it.
    renders.clear();
    act(() => {
      sessionsStore.dispatch({
        type: "sessions.upserted",
        session: { id: "s1", projectId: "p1", parentId: null, title: "Work", status: "running" },
      });
      sessionsStore.flush();
    });
    expect(renders.get("b")).toBeUndefined();
    expect(renders.get("a")).toBeGreaterThan(0);
  });

  it("draws the sessions part in its tone like the others", () => {
    customise("card", { start: ["key"], end: [{ part: "sessions", tone: "warning" }], below: [] });
    setTickets(ticket("a", 1, { sessionIds: ["s1"] }));
    act(() => {
      sessionsStore.dispatch({
        type: "sessions.upserted",
        session: { id: "s1", projectId: "p1", parentId: null, title: "Work", status: "running" },
      });
      sessionsStore.flush();
    });
    render(<Card id="a" />);
    const mark = screen.getAllByText("Running")[0]!;
    expect(mark.className).toContain("text-status-warning");
    expect(mark.className).toContain("bg-status-warning-soft");
  });

  it("follows a changed structure: a field it no longer has hides its entry", () => {
    setTickets(ticket("a", 1, { fields: { status: "blocked" } }));
    render(<Card id="a" />);
    expect(screen.getAllByText("blocked")[0]).toBeTruthy();
    customise("structure", { ...structure, fields: structure.fields.slice(0, 1) });
    expect(screen.queryByText("blocked")).toBeNull();
  });
});

describe("the ticket page following the page document", () => {
  const at = "2026-11-25T10:00:00.000Z";
  const comment = (seq: number, text: string): Comment => ({
    seq,
    at,
    author: seq === 1 ? { kind: "person" } : { kind: "session", sessionId: "s1", title: "Work" },
    text,
  });

  it("draws its sections by their conditions, folds the rest under More fields, and keeps a live thread", async () => {
    hub.comments = [comment(1, "First thought")];
    setTickets(
      ticket("a", 1, {
        fields: { status: "blocked", description: "Hidden away" },
        commentCount: 1,
      }),
    );
    render(<TicketView params={{ id: "a" }} pane="center" />);
    const status = await screen.findByRole("heading", { name: "Status" });
    expect(status.querySelector(".text-status-warning")).toBeTruthy();
    expect(await screen.findByText("First thought")).toBeTruthy();
    expect(screen.getByText("You")).toBeTruthy();
    // A comment from a session arrives while the page is open.
    emit({
      type: "tickets.commented",
      ticketId: "a",
      projectId: "p1",
      comment: comment(2, "All done"),
    });
    expect(screen.getByText("All done")).toBeTruthy();
    expect(screen.getByText('Session "Work"')).toBeTruthy();
    // Description, owner and the unused second thread fold under More fields.
    fireEvent.click(screen.getByRole("button", { name: "More fields (3)" }));
    expect(screen.getByText("Hidden away")).toBeTruthy();
    expect(screen.getByText("Not used; the thread is Discussion.")).toBeTruthy();
    // Posting goes through tickets.comment.
    fireEvent.change(screen.getByLabelText("Add to Discussion"), { target: { value: "Mine" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    expect(hub.calls.at(-1)).toEqual({
      name: "tickets.comment",
      input: { projectId: "p1", ticketId: "a", text: "Mine" },
    });
    // Once the status is ok its section's condition fails: it folds too.
    emit({
      type: "tickets.upserted",
      ticket: ticket("a", 1, { fields: { status: "ok" }, commentCount: 2 }),
    });
    expect(screen.queryByRole("heading", { name: "Status" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "More fields (4)" })).toBeTruthy();
  });

  it("lays a field out by its type: short values as rows, long ones under their header (T-88)", async () => {
    const link = { name: "spec", label: "Spec", type: "link", options: "" };
    customise("structure", { ...structure, fields: [...structure.fields, link] });
    customise("page", { sections: ["field.status", "field.description", "field.discussion"] });
    // Neither the value's length, its absence nor editing it changes the layout.
    setTickets(ticket("a", 1, { fields: { description: "Short", owner: "long ".repeat(80) } }));
    render(<TicketView params={{ id: "a" }} pane="center" />);
    fireEvent.click(await screen.findByRole("button", { name: /^More fields/ }));
    fireEvent.click(screen.getByRole("button", { name: "Edit Owner" }));
    const isRow = (name: RegExp) => screen.getByRole("region", { name }).hasAttribute("data-row");
    expect([/^Status/, /^Owner/, /^Spec/].map(isRow)).toEqual([true, true, true]);
    expect([/^Description/, /^Discussion/, /^Extra/].map(isRow)).toEqual([false, false, false]);
  });

  it("shows a thread the page doesn't list open at the end, reloads it on a reconnect, and lets it go on close", async () => {
    customise("page", { sections: ["field.description", "sessions"] });
    hub.comments = [comment(1, "First thought")];
    setTickets(ticket("a", 1, { commentCount: 1 }));
    const view = render(<TicketView params={{ id: "a" }} pane="center" />);
    expect(await screen.findByText("First thought")).toBeTruthy();
    const headings = screen.getAllByRole("heading").map((h) => h.textContent);
    expect(headings.at(-1)).toMatch(/^Discussion/);
    // Its comments came while the socket was down: the reconnect brings them.
    hub.comments = [comment(1, "First thought"), comment(2, "Missed")];
    await act(async () => {
      for (const l of hub.reconnects) l();
    });
    expect(await screen.findByText("Missed")).toBeTruthy();
    view.unmount();
    expect(threadsStore.getState().items.has("a")).toBe(false);
  });

  it("reloads a project's tickets once on tickets.restructured", async () => {
    setTickets(ticket("a", 1, { fields: { status: "ok" } }));
    render(<TicketView params={{ id: "a" }} pane="center" />);
    await screen.findByRole("heading", { name: "Sessions" });
    hub.tickets = [ticket("a", 1, { fields: { status: "blocked" } })];
    const lists = hub.calls.filter((c) => c.name === "tickets.list").length;
    await act(async () => {
      for (const l of hub.listeners) l({ type: "tickets.restructured", projectId: "p1" });
    });
    expect(hub.calls.filter((c) => c.name === "tickets.list").at(-1)?.input).toEqual({
      projectId: "p1",
      category: "all",
    });
    expect(hub.calls.filter((c) => c.name === "tickets.list").length).toBe(lists + 1);
    expect(ticketsStore.getState().items.get("a")?.fields).toEqual({ status: "blocked" });
  });
});

describe("a ticket from a source (docs/specs/linear.md 11)", () => {
  const source = {
    feature: "linear",
    label: "Linear",
    key: "ENG-7",
    url: "https://linear.app/acme/issue/ENG-7",
    live: true,
    note: null,
    details: [{ label: "Assignee", value: "Ann" }],
    owns: { fields: ["description"], comments: false },
    writes: [],
    agents: false,
  };

  it("shows where it comes from and keeps the source's parts read-only", async () => {
    setTickets(
      ticket("a", 1, {
        key: "ENG-7",
        source,
        fields: { description: "From Linear", status: "blocked", owner: "me" },
      }),
    );
    render(<TicketView params={{ id: "a" }} pane="center" />);
    const open = await screen.findByRole("link", { name: /Open in Linear/ });
    expect(open.getAttribute("href")).toBe(source.url);
    expect(screen.getByText("Assignee:")).toBeTruthy();
    expect(screen.getByText(/title, state, description are Linear's/)).toBeTruthy();
    expect((screen.getByLabelText("State") as HTMLSelectElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /More fields/ }));
    expect(screen.queryByRole("button", { name: "Edit Description" })).toBeNull();
    expect(screen.getByText("Linear's")).toBeTruthy();
    // The project's own fields stay editable.
    expect(screen.getByRole("button", { name: "Edit Status" })).toBeTruthy();
  });

  it("keeps a field an enrichment fills read-only, saying where it comes from (enrichment.md 5)", async () => {
    setTickets(
      ticket("a", 1, {
        fields: { status: "blocked", owner: "me" },
        enriched: [
          { feature: "connectors", owner: "e1", label: "Review pages", fields: ["owner"] },
        ],
      }),
    );
    render(<TicketView params={{ id: "a" }} pane="center" />);
    await screen.findByRole("heading", { name: "Sessions" });
    fireEvent.click(screen.getByRole("button", { name: /More fields/ }));
    expect(screen.getByText("From Review pages")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit Owner" })).toBeNull();
    expect(screen.getByRole("button", { name: "Edit Status" })).toBeTruthy();
  });

  it("keeps a field a feature provides read-only, saying which (provided-fields.md 3)", async () => {
    const record = { name: "pulls.state", label: "PR state", type: "choice", options: "open" };
    customise("structure", structure, { added: [{ feature: "pulls", list: "fields", record }] });
    setTickets(ticket("a", 1, { fields: { status: "blocked", "pulls.state": "open" } }));
    render(<TicketView params={{ id: "a" }} pane="center" />);
    await screen.findByRole("heading", { name: "Sessions" });
    fireEvent.click(screen.getByRole("button", { name: /More fields/ }));
    expect(screen.getByRole("heading", { name: /PR state/ })).toBeTruthy();
    expect(screen.getByText("From Pulls")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit PR state" })).toBeNull();
    expect(screen.getByRole("button", { name: "Edit Status" })).toBeTruthy();
  });

  it("leaves out Open in when the source has no URL (connectors.md 12.4)", async () => {
    const { url: _url, ...noUrl } = source;
    setTickets(ticket("a", 1, { key: "TODO-7", source: { ...noUrl, label: "Tasks" } }));
    render(<TicketView params={{ id: "a" }} pane="center" />);
    expect(await screen.findByText("Assignee:")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Open in/ })).toBeNull();
  });

  it("lets the parts the source writes be edited here, saved there first (slice 2)", async () => {
    setTickets(
      ticket("a", 1, {
        key: "ENG-7",
        source: { ...source, writes: ["title", "state", "description"] },
        fields: { description: "From Linear", status: "blocked" },
      }),
    );
    render(<TicketView params={{ id: "a" }} pane="center" />);
    expect(await screen.findByText(/Edits to them go to Linear first/)).toBeTruthy();
    expect(screen.getByText(/Agents can't change it in Linear/)).toBeTruthy();
    expect((screen.getByLabelText("State") as HTMLSelectElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /More fields/ }));
    fireEvent.click(screen.getByRole("button", { name: "Edit Description" }));
    expect(screen.getByRole("button", { name: "Save in Linear" })).toBeTruthy();
  });

  it("says a detached ticket is no longer in step, and lets it be edited", async () => {
    setTickets(
      ticket("a", 1, {
        key: "ENG-7",
        source: { ...source, live: false, note: "Deleted in Linear" },
        fields: { description: "Kept" },
      }),
    );
    render(<TicketView params={{ id: "a" }} pane="center" />);
    expect(await screen.findByText("No longer in Linear")).toBeTruthy();
    expect(screen.getByText("Deleted in Linear")).toBeTruthy();
    expect((screen.getByLabelText("State") as HTMLSelectElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /More fields/ }));
    expect(screen.getByRole("button", { name: "Edit Description" })).toBeTruthy();
  });
});

describe("rooms on the ticket page (spec 4.3, 8.4)", () => {
  const room = (status: string) => ({
    id: "r1",
    projectId: "p1",
    title: "Views review",
    status,
    members: [
      { name: "builder", sessionId: "m1" },
      { name: "lead", sessionId: "s1" },
    ],
  });

  it("shows a linked room's status and members under Sessions, a closed one too, none with rooms off", async () => {
    hub.rooms = [room("open")];
    setTickets(ticket("a", 1, { roomIds: ["r1"] }));
    render(<TicketView params={{ id: "a" }} pane="center" />);
    expect(await screen.findByText("Views review")).toBeTruthy();
    expect(screen.getByText("Open")).toBeTruthy();
    // Its members show, the room's own lead too (T-57): what it asks is in view.
    expect(screen.getByText("Builder at work")).toBeTruthy();
    expect(
      screen.queryAllByText("Work").filter((e) => e.getAttribute("role") !== "tab"),
    ).toHaveLength(1);
    emit({ type: "rooms.upserted", room: room("closed") });
    expect(screen.getByText("Closed")).toBeTruthy();
    // Rooms switched off: the link stays stored, and the room no longer shows.
    hub.rooms = [];
    emit({ type: "hub.features", features: [{ name: "tickets" }] });
    expect(screen.queryByText("Views review")).toBeNull();
    expect(screen.getByText(/No work yet/)).toBeTruthy();
    expect(ticketsStore.getState().items.get("a")?.roomIds).toEqual(["r1"]);
    // Back on: it shows again.
    hub.rooms = [room("closed")];
    emit({ type: "hub.features", features: [{ name: "tickets" }, { name: "rooms" }] });
    expect(await screen.findByText("Views review")).toBeTruthy();
  });

  it("asks rooms.list only while rooms runs", async () => {
    hub.features = ["tickets"];
    setTickets(ticket("a", 1, { roomIds: ["r1"] }));
    render(<TicketView params={{ id: "a" }} pane="center" />);
    await screen.findByText(/No work yet/);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(hub.calls.some((c) => c.name === "hub.features")).toBe(true);
    expect(hub.calls.some((c) => c.name === "rooms.list")).toBe(false);
    hub.features = ["tickets", "rooms"];
  });

  it("the Link dialog lists the project's rooms: one to pick, one on another ticket not pickable", async () => {
    hub.rooms = [room("open"), { ...room("closed"), id: "r2", title: "Old crew", members: [] }];
    setTickets(ticket("a", 1), ticket("b", 2, { roomIds: ["r2"] }));
    render(
      <>
        <TicketView params={{ id: "a" }} pane="center" />
        <TicketDialogs />
      </>,
    );
    await screen.findByRole("heading", { name: "Sessions" });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    act(() => openDialog({ kind: "link", ticketId: "a" }));
    expect(await screen.findByText("Link a session or a room to T-1")).toBeTruthy();
    expect(screen.getByText("Rooms")).toBeTruthy();
    const taken = screen.getByText("Old crew").closest("[cmdk-item]")!;
    expect(taken.getAttribute("aria-disabled")).toBe("true");
    expect(within(taken as HTMLElement).getByText("on T-2")).toBeTruthy();
    fireEvent.click(screen.getByText("Views review"));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(hub.calls.at(-1)).toEqual({
      name: "tickets.link",
      input: { projectId: "p1", roomId: "r1", ticketId: "a" },
    });
  });
});

describe("the ticket page's frame (docs/specs/ticket-page.md)", () => {
  const { openItemTab, setBadges, setTabs, upsert } = coreTabs;
  const NEEDS_YOU = { total: 1, count: 1, urgent: "waiting" } as never;

  afterEach(() => {
    act(() => {
      setTabs(new Map());
      setBadges(new Map());
      openItemTab("ticket", "a", "overview");
    });
  });

  it("has the Overview's header with the state, the sessions' status and other features' parts", async () => {
    act(() =>
      setBadges(
        new Map([["tickets.header", [({ id }: { id: string }) => <span>part of {id}</span>]]]),
      ),
    );
    setTickets(ticket("a", 1, { sessionIds: ["s1"] }));
    render(
      <>
        <TicketView params={{ id: "a" }} pane="center" />
        <TicketDialogs />
      </>,
    );
    expect(await screen.findByRole("combobox", { name: "State" })).toBeTruthy();
    expect(screen.getByText("part of a")).toBeTruthy();
    act(() => summariesStore.reset(upsert(summariesStore.getState(), "a", NEEDS_YOU)));
    expect(screen.getByText("Needs you")).toBeTruthy();
  });

  it("puts the tab bar first; the header and the source line scroll with Overview (T-32)", async () => {
    act(() => setBadges(new Map([["tickets.header", [() => <span>header part</span>]]])));
    setTickets(
      ticket("a", 1, {
        sessionIds: ["s1"],
        source: {
          feature: "linear",
          label: "Linear",
          key: "A-1",
          url: "https://linear.app/x/issue/A-1",
          live: true,
          note: null,
          details: [],
          owns: { fields: [], comments: false },
          writes: [],
          agents: true,
        },
      }),
    );
    const { container } = render(<TicketView params={{ id: "a" }} pane="center" />);
    const tablist = await screen.findByRole("tablist", { name: "Ticket" });
    const tabRow = container.querySelector<HTMLElement>("[data-tab-row]")!;
    expect(tabRow.contains(tablist)).toBe(true);
    // Nothing fixed above the tab bar: no element before its row has any content.
    const before = [...container.querySelectorAll("*")].filter(
      (e) => e.compareDocumentPosition(tabRow) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(before.every((e) => e.contains(tabRow))).toBe(true);
    const scroller = container.querySelector<HTMLElement>("[data-page-scroller]")!;
    // The header (state, parts, Start work) and the source line are in Overview's scroll.
    expect(scroller.contains(screen.getByRole("combobox", { name: "State" }))).toBe(true);
    expect(scroller.contains(screen.getByText("header part"))).toBe(true);
    expect(scroller.contains(screen.getByRole("button", { name: "Open session" }))).toBe(true);
    expect(scroller.contains(screen.getByText(/Open in Linear/))).toBe(true);
    // The actions menu stays reachable from every tab, in the tab row.
    expect(within(tabRow).getByRole("button", { name: "Ticket actions" })).toBeTruthy();
    // Only each tab's content stands in the centred column; the tabs, the header and the
    // source line span the pane, left-aligned (T-80).
    const column = `.${PAGE_COLUMN.split(" ").join(".")}`;
    const inColumn = (part: HTMLElement) => part.closest(column) !== null;
    expect(inColumn(tablist)).toBe(false);
    expect(inColumn(screen.getByRole("heading", { level: 2 }))).toBe(false);
    expect(inColumn(screen.getByText(/Open in Linear/))).toBe(false);
    expect(inColumn(screen.getByRole("button", { name: /^More fields/ }))).toBe(true);
    act(() => openItemTab("ticket", "a", "work"));
    expect(inColumn(screen.getByRole("heading", { name: "Sessions" }))).toBe(true);
    expect(screen.queryByRole("combobox", { name: "State" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open session" })).toBeNull();
    expect(screen.queryByText("header part")).toBeNull();
    expect(screen.queryByText(/Open in Linear/)).toBeNull();
    expect(within(tabRow).getByRole("button", { name: "Ticket actions" })).toBeTruthy();
  });

  it("shows Overview first, Work with its count, and an added tab only while its hook says so", async () => {
    const shown = { on: false };
    const listeners = new Set<() => void>();
    const useShown = () => {
      const [, force] = useState(0);
      useEffect(() => {
        const l = () => force((n) => n + 1);
        listeners.add(l);
        return () => void listeners.delete(l);
      }, []);
      return shown.on;
    };
    act(() =>
      setTabs(
        new Map([
          [
            "ticket",
            [
              {
                on: "ticket",
                id: "x.extra",
                label: "Extra tab",
                Panel: ({ id }: { id: string }) => <p>extra panel of {id}</p>,
                useShown,
              },
            ],
          ],
        ]),
      ),
    );
    setTickets(ticket("a", 1, { sessionIds: ["s1"] }));
    render(<TicketView params={{ id: "a" }} pane="center" />);
    const overview = await screen.findByRole("tab", { name: "Overview" });
    expect(overview.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "Work 1" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Extra tab" })).toBeNull();
    // Asked for while hidden: the Overview stays.
    act(() => openItemTab("ticket", "a", "x.extra"));
    expect(screen.queryByText("extra panel of a")).toBeNull();
    // Its hook says it shows: the asked-for tab opens.
    act(() => {
      shown.on = true;
      for (const l of listeners) l();
    });
    expect(screen.getByRole("tab", { name: "Extra tab" })).toBeTruthy();
    expect(screen.getByText("extra panel of a")).toBeTruthy();
    // Gone again: back to the Overview.
    act(() => {
      shown.on = false;
      for (const l of listeners) l();
    });
    expect(screen.queryByRole("tab", { name: "Extra tab" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Overview" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    // Work: the sessions and the parts at tickets.ticket.
    act(() => openItemTab("ticket", "a", "work"));
    expect(screen.getByRole("heading", { name: "Sessions" })).toBeTruthy();
  });

  it("scrolls in one place: no part of any tab has a vertical scroller of its own", async () => {
    act(() =>
      setTabs(
        new Map([
          [
            "ticket",
            [
              {
                on: "ticket",
                id: "x.extra",
                label: "Extra tab",
                Panel: () => <p>extra</p>,
              },
            ],
          ],
        ]),
      ),
    );
    customise("page", { sections: ["field.description", "field.discussion", "sessions"] });
    hub.comments = [
      {
        seq: 1,
        at: "2026-11-25T10:00:00.000Z",
        author: { kind: "person" },
        text: "```\n" + "note\n".repeat(80) + "```",
      },
    ];
    setTickets(
      ticket("a", 1, {
        sessionIds: ["s1"],
        fields: { description: "```\n" + "line\n".repeat(80) + "```" },
        commentCount: 1,
      }),
    );
    const { container } = render(<TicketView params={{ id: "a" }} pane="center" />);
    await screen.findByRole("tab", { name: "Overview" });
    await screen.findAllByText(/note/);
    const scrollers = () =>
      [...container.querySelectorAll<HTMLElement>("*")].filter((e) =>
        /(^|\s)(overflow-y-auto|overflow-auto|overflow-y-scroll|overflow-scroll|max-h-)/.test(
          e.className,
        ),
      );
    for (const tab of ["overview", "work", "x.extra"]) {
      act(() => openItemTab("ticket", "a", tab));
      const found = scrollers().filter(
        // A code block's content is overflow-auto, made sideways-only with overflow-y-hidden.
        (e) => !e.className.includes("overflow-y-hidden"),
      );
      expect(found.map((e) => e.dataset.pageScroller !== undefined)).toEqual([true]);
    }
  });
});

describe("a ticket view opened at a tab", () => {
  it("shows the tab its `tab` param names", async () => {
    setTickets(ticket("b", 2, { sessionIds: ["s1"] }));
    render(<TicketView params={{ id: "b", tab: "work" }} pane="center" />);
    const work = await screen.findByRole("tab", { name: /^Work/ });
    expect(work.getAttribute("aria-selected")).toBe("true");
  });
});

describe("deleting a ticket on screen", () => {
  it("closes its pane, and Back leads past it", async () => {
    const { layoutStore } = await import("@dev-hub/core/client");
    setTickets(ticket("gone", 1));
    layoutStore.openView({ kind: "note", params: {} });
    layoutStore.openView({ kind: "ticket", params: { id: "gone" } });
    render(<TicketDialogs />);
    act(() => openDialog({ kind: "delete", ticketId: "gone" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete ticket" }));
    await vi.waitFor(() => expect(layoutStore.getState().views.center).toBeNull());
    expect(layoutStore.getSteps("center").back[0]?.view.kind).toBe("note");
  });
});

describe("starting work on a ticket (T-97)", () => {
  const { layoutStore } = coreTabs;
  const room = (status: string) => ({
    id: "r1",
    projectId: "p1",
    title: "Crew",
    status,
    members: [{ name: "lead", sessionId: "m1" }],
  });
  const session = (status: string) =>
    act(() =>
      sessionsStore.reset(
        fromItems(
          [{ id: "s1", projectId: "p1", parentId: null, title: "Work", status: status as "idle" }],
          (s) => s.id,
        ),
      ),
    );
  const button = async (name: string) => {
    const found = await screen.findByRole("button", { name });
    // Off until sessions and rooms are in.
    await vi.waitFor(() => expect((found as HTMLButtonElement).disabled).toBe(false));
    return found;
  };
  const openMenu = async () => {
    fireEvent.keyDown(await button("Ways to start"), { key: "Enter" });
    return (await screen.findAllByRole("menuitem")).map((i) => i.textContent);
  };
  const page = (extra: Partial<Ticket> = {}) => {
    setTickets(ticket("a", 1, extra));
    render(
      <>
        <TicketView params={{ id: "a" }} pane="center" />
        <TicketDialogs />
      </>,
    );
  };
  const started = () => hub.calls.filter((c) => c.name === "tickets.start").map((c) => c.input);

  beforeEach(() => workLoaded.set(false));
  afterEach(() => {
    hub.rooms = [];
    hub.features = ["tickets", "rooms"];
    hub.refuse = "";
    hub.existing = false;
    customise("start", { as: "session" });
    act(() => coreTabs.openItemTab("ticket", "a", "overview"));
  });

  it("does the project's default, the menu offers the other, and a room opens beside the page", async () => {
    customise("start", { as: "room" });
    page();
    fireEvent.click(await button("Start work"));
    const dialog = await screen.findByRole("dialog", { name: "Start T-1 in a room" });
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Parser first." } });
    hub.refuse = "the lead can't see project p1";
    fireEvent.click(within(dialog).getByRole("button", { name: "Start room" }));
    // A refusal shows in the dialog, which keeps the message.
    expect((await within(dialog).findByRole("alert")).textContent).toContain("can't see project");
    hub.refuse = "";
    fireEvent.click(within(dialog).getByRole("button", { name: "Start room" }));
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(started().at(-1)).toEqual({
      projectId: "p1",
      ticketId: "a",
      as: "room",
      prompt: "Parser first.",
    });
    expect(layoutStore.getState().views.right).toMatchObject({
      kind: "room",
      params: { id: "r9" },
    });
    expect(await openMenu()).toEqual(["Start in a session…", "Start in a room…"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Start in a session…" }));
    expect(await screen.findByRole("dialog", { name: "Start T-1 in a session" })).toBeTruthy();
  });

  it("goes to the ticket's live session, else its room that isn't closed; the menu still starts more", async () => {
    hub.rooms = [room("paused")];
    page({ sessionIds: ["s1"], roomIds: ["r1"] });
    fireEvent.click(await button("Open session"));
    expect(layoutStore.getState().views.right).toMatchObject({ kind: "session" });
    expect(started()).toEqual([]);
    expect(await openMenu()).toEqual(["Start in a session…", "Open the room"]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    session("stopped");
    fireEvent.click(await button("Open room"));
    expect(layoutStore.getState().views.right).toMatchObject({
      kind: "room",
      params: { id: "r1" },
    });
    // One open room at a time: no second one on offer, and the button opens it already.
    expect(await openMenu()).toEqual(["Start in a session…"]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    emit({ type: "rooms.upserted", room: room("closed") });
    expect(await button("Start work")).toBeTruthy();
  });

  const roomDialog = async (message: string) => {
    customise("start", { as: "room" });
    page();
    fireEvent.click(await button("Start work"));
    const dialog = await screen.findByRole("dialog", { name: "Start T-1 in a room" });
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: message } });
    return within(dialog);
  };

  it("leads on from a refused room to a session, with the message kept", async () => {
    const dialog = await roomDialog("Parser first.");
    hub.refuse = "the lead is off";
    fireEvent.click(dialog.getByRole("button", { name: "Start room" }));
    fireEvent.click(await dialog.findByRole("button", { name: "Use a session instead" }));
    hub.refuse = "";
    expect(dialog.queryByRole("alert")).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: "Start session" }));
    await vi.waitFor(() =>
      expect(started().at(-1)).toMatchObject({ as: "session", prompt: "Parser first." }),
    );
  });

  it("says so when the ticket had a room already, so the message went nowhere", async () => {
    const dialog = await roomDialog("Parser first.");
    hub.existing = true;
    fireEvent.click(dialog.getByRole("button", { name: "Start room" }));
    expect((await dialog.findByRole("alert")).textContent).toContain("your message wasn't sent");
    expect(dialog.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Parser first.");
    fireEvent.click(dialog.getByRole("button", { name: "Open the room" }));
    expect(layoutStore.getState().views.right).toMatchObject({ params: { id: "r9" } });
  });

  it("in the Work tab always starts more: the project's default, a session while a room is open", async () => {
    customise("start", { as: "room" });
    act(() => coreTabs.openItemTab("ticket", "a", "work"));
    page({ sessionIds: ["s1"], roomIds: ["r1"] });
    expect(await button("New room")).toBeTruthy();
    emit({ type: "rooms.upserted", room: room("open") });
    expect(await button("New session")).toBeTruthy();
  });

  it("with rooms off it is one plain button, unless the project's default is a room", async () => {
    hub.features = ["tickets"];
    page();
    await button("Start work");
    await vi.waitFor(() =>
      expect(screen.queryByRole("button", { name: "Ways to start" })).toBeNull(),
    );
    customise("start", { as: "room" });
    expect(await openMenu()).toEqual(["Start in a session…"]);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    // The default is a room all the same: the dialog says why it can't, and how to go on.
    fireEvent.click(await button("Start work"));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByRole("alert").textContent).toContain("Rooms is off");
    expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Start room" }).disabled).toBe(
      true,
    );
    expect(dialog.getByRole("button", { name: "Use a session instead" })).toBeTruthy();
  });
});
