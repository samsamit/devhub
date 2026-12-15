// @vitest-environment happy-dom
// Tickets in the sidebar's one tree: those the project's sidebar filter lists
// (T-13; by default only the open tickets with a linked session or room),
// appearing and leaving live as states and links change, done by the server's
// word; in the filter's order, the listed done ones folded per project; and
// each ticket's linked
// rooms and sessions claimed under it; a ticket's row opens the ticket page and
// opens on its children; a project's row gets the board button once the project
// has tickets, and a project's menu offers New ticket and the board.

import { fromItems, type HubEvent } from "@dev-hub/core/client";
import { TooltipProvider } from "@dev-hub/core/ui";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { Ticket } from "../contract.ts";

const hub = vi.hoisted(() => ({
  tickets: [] as Ticket[],
  opened: [] as unknown[],
  listeners: new Set<(e: HubEvent) => void>(),
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    openView: (...args: unknown[]) => hub.opened.push(args),
    // Every project has the default documents here.
    useCustomisation: () => undefined,
    callVerb: async () => ({
      tickets: hub.tickets,
      projects: [{ id: "p1", name: "dev-hub", path: "/w/dev-hub", hidden: false }],
      sessions: [],
      rooms: [],
      features: [{ name: "tickets" }],
    }),
    listenToHub: (l: { onEvent: (e: HubEvent) => void }) => {
      hub.listeners.add(l.onEvent);
      return () => hub.listeners.delete(l.onEvent);
    },
  };
});

const { default: ui } = await import("./index.tsx");
const { ticketNodes, ticketsSource } = await import("./tree.ts");
const { sidebarFacts } = await import("./views.ts");
const { structureFrom } = await import("../structure.ts");
const { DEFAULT_SIDEBAR } = await import("../customisations.ts");
const { passes } = await import("@dev-hub/core/client");
const apply = await import("./apply.ts");
const { deriveProjectTickets } = apply;
const { ticketsStore, sessionsStore } = await import("./data.ts");
const { customisationStore } = await import("@dev-hub/core/client");
const { emptyState } = await import("@dev-hub/core/client");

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

afterEach(() => {
  cleanup();
  hub.opened = [];
});

const wrap = (node: React.ReactNode) => render(<TooltipProvider>{node}</TooltipProvider>);

it("orders open tickets by the board's states, folds done ones, and claims linked rooms and sessions", () => {
  const tickets = fromItems(
    [
      ticket("a", 1),
      ticket("b", 2, { state: "doing", sessionIds: ["s1"], roomIds: ["r1"] }),
      ticket("c", 3, { state: "done", category: "done" }),
      ticket("x", 1, { projectId: "p2" }),
    ],
    (t) => t.id,
  );
  const lists = deriveProjectTickets(emptyState, tickets);
  const order = (_: string, l: { byState: Readonly<Record<string, readonly string[]>> }) => ({
    open: [...(l.byState.doing ?? []), ...(l.byState.todo ?? [])],
    done: [...(l.byState.done ?? [])],
  });
  const { nodes, claims } = ticketNodes(tickets, lists, order, () => everyTicket);
  const p1 = { kind: "project", id: "p1" };
  expect(nodes).toEqual([
    { kind: "ticket", id: "b", parent: p1 },
    { kind: "ticket", id: "a", parent: p1 },
    { kind: "ticket", id: "c", parent: { kind: "tickets.done", id: "p1" } },
    { kind: "tickets.done", id: "p1", parent: p1, order: 90 },
    { kind: "ticket", id: "x", parent: { kind: "project", id: "p2" } },
  ]);
  expect(claims).toEqual([
    { child: { kind: "room", id: "r1" }, parent: { kind: "ticket", id: "b" } },
    { child: { kind: "session", id: "s1" }, parent: { kind: "ticket", id: "b" } },
  ]);
});

/** The filter T-8's all-open migrates to: every ticket, the done ones folded. */
const everyTicket = { listed: () => true, sort: "state" as const };

/** A project's filter in force, against the default structure unless one is given. */
const filtered = (
  show = DEFAULT_SIDEBAR.show,
  sort = DEFAULT_SIDEBAR.sort,
  structure?: unknown,
) => {
  const s = structureFrom(structure);
  return () => ({ listed: (t: Ticket) => passes(show, sidebarFacts(t, s, undefined)), sort });
};

const stateOrder = (_: string, l: { byState: Readonly<Record<string, readonly string[]>> }) => ({
  open: Object.entries(l.byState)
    .filter(([s]) => s !== "done")
    .flatMap(([, ids]) => ids),
  done: [...(l.byState.done ?? [])],
});

const shown = (tickets: Ticket[], listing: Parameters<typeof ticketNodes>[3]) => {
  const items = fromItems(tickets, (t) => t.id);
  const { nodes } = ticketNodes(
    items,
    deriveProjectTickets(emptyState, items),
    stateOrder,
    listing,
  );
  return nodes.filter((n) => !n.hidden).map((n) => `${n.kind}:${n.id}`);
};

it("keeps a ticket the filter leaves out as a hidden node, so its sessions and rooms leave with it", () => {
  const items = fromItems(
    [
      ticket("a", 1, { sessionIds: ["s1"] }),
      ticket("d", 2, { state: "done", category: "done", sessionIds: ["s2"], roomIds: ["r1"] }),
      // Nothing linked: nothing to take out, so no node.
      ticket("e", 3, { state: "done", category: "done" }),
    ],
    (t) => t.id,
  );
  const { nodes, claims } = ticketNodes(
    items,
    deriveProjectTickets(emptyState, items),
    stateOrder,
    filtered(),
  );
  const p1 = { kind: "project", id: "p1" };
  expect(nodes).toEqual([
    { kind: "ticket", id: "a", parent: p1 },
    { kind: "ticket", id: "d", parent: p1, hidden: true },
  ]);
  expect(claims).toContainEqual({
    child: { kind: "session", id: "s2" },
    parent: { kind: "ticket", id: "d" },
  });
});

it("lists only the open tickets with a linked session or room by default", () => {
  const tickets = [
    ticket("a", 1),
    ticket("b", 2, { sessionIds: ["s1"] }),
    // A room whose members haven't joined: no sessions to summarise, but worked on.
    ticket("c", 3, { roomIds: ["r1"] }),
    ticket("d", 4, { state: "done", category: "done", sessionIds: ["s2"] }),
    ticket("e", 5, { state: "done", category: "done" }),
  ];
  expect(shown(tickets, filtered())).toEqual(["ticket:b", "ticket:c"]);
});

it("never lists a done ticket by default, whatever its state's name (the server says done)", () => {
  // dev-hub's `dropped` and Linear's done states, which the browser's default structure
  // doesn't know until the project's own loads: T-13's bug read them as open.
  const tickets = ["dropped", "canceled", "duplicate", "done"].map((state, i) =>
    ticket(state, i + 1, { state, category: "done", sessionIds: [`s${i}`] }),
  );
  tickets.push(ticket("live", 9, { state: "in_review", sessionIds: ["s9"] }));
  expect(shown(tickets, filtered())).toEqual(["ticket:live"]);
  // Listed by a filter that wants them, they fold under Done.
  expect(shown(tickets, () => everyTicket)).toEqual([
    "ticket:live",
    "ticket:dropped",
    "ticket:canceled",
    "ticket:duplicate",
    "ticket:done",
    "tickets.done:p1",
  ]);
});

it("lists a ticket when any rule holds, each rule's conditions all holding", () => {
  const structure = {
    states: [
      { name: "todo", category: "open" },
      { name: "in_review", category: "open" },
      { name: "done", category: "done" },
    ],
    fields: [{ name: "size", label: "Size", type: "choice", options: "small,large" }],
  };
  const tickets = [
    ticket("a", 1),
    ticket("b", 2, { state: "in_review" }),
    ticket("c", 3, { fields: { size: "large" } }),
    ticket("d", 4, { fields: { size: "large" }, state: "done", category: "done" }),
  ];
  const show = [
    [{ on: "state", is: "in_review" }],
    [
      { on: "field.size", is: "large" },
      { on: "category", is: "open" },
    ],
  ];
  expect(shown(tickets, filtered(show, "key", structure))).toEqual(["ticket:b", "ticket:c"]);
  expect(shown(tickets, filtered([], "state", structure))).toEqual([]);
});

it("orders by the states, by key, or the latest changed first", () => {
  const tickets = [
    ticket("a", 1, { updatedAt: "2026-12-01" }),
    ticket("b", 2, { state: "doing", updatedAt: "2026-12-03" }),
    ticket("c", 3, { updatedAt: "2026-12-02" }),
  ];
  const every = (sort: "state" | "key" | "activity") => () => ({ listed: () => true, sort });
  expect(shown(tickets, every("state"))).toEqual(["ticket:a", "ticket:c", "ticket:b"]);
  expect(shown(tickets, every("key"))).toEqual(["ticket:a", "ticket:b", "ticket:c"]);
  expect(shown(tickets, every("activity"))).toEqual(["ticket:b", "ticket:c", "ticket:a"]);
});

it("loads while the tree shows it; a ticket's row opens its page and folds its work", async () => {
  hub.tickets = [ticket("a", 1, { sessionIds: ["s1"] })];
  const stop = ticketsSource.start!();
  await act(async () => new Promise((r) => setTimeout(r, 10)));
  expect(ticketsSource.getSnapshot().nodes.map((n) => `${n.kind}:${n.id}`)).toEqual(["ticket:a"]);
  expect(ticketsSource.getSnapshot().load).toEqual({ state: "ready" });

  const Row = ui.sidebarTree!.rows!.find((r) => r.kind === "ticket")!.Row;
  wrap(
    <Row id="a" count={1}>
      <p>its session</p>
    </Row>,
  );
  fireEvent.click(screen.getByRole("button", { name: /^T-1 Ticket a/ }));
  expect(hub.opened.at(-1)).toEqual([{ kind: "ticket", params: { id: "a" } }, "center"]);
  expect(screen.queryByText("its session")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show the work on T-1" }));
  expect(screen.getByText("its session")).toBeTruthy();
  stop();
});

it("opens a ticket's row at first while one of its sessions runs or needs the person", async () => {
  const { summariesStore } = await import("./data.ts");
  hub.tickets = [];
  ticketsStore.reset(
    fromItems(
      ["r", "w", "q"].map((id, i) => ticket(id, 7 + i, { sessionIds: [`s-${id}`] })),
      (t) => t.id,
    ),
  );
  summariesStore.reset(
    fromItems(
      [
        // One running beside one that failed: the failure is the card's word, the row still opens.
        { id: "r", total: 2, urgent: "error" as const, count: 1, active: true },
        { id: "w", total: 1, urgent: "waiting" as const, count: 1, active: true },
        { id: "q", total: 1, urgent: "error" as const, count: 1, active: false },
      ],
      (s) => s.id,
    ),
  );
  const Row = ui.sidebarTree!.rows!.find((r) => r.kind === "ticket")!.Row;
  wrap(
    <>
      {["r", "w", "q"].map((id) => (
        <Row key={id} id={id} count={1}>
          <p>work on {id}</p>
        </Row>
      ))}
    </>,
  );
  expect(screen.getByText("work on r")).toBeTruthy();
  expect(screen.getByText("work on w")).toBeTruthy();
  expect(screen.queryByText("work on q")).toBeNull();
});

it("puts the board on a project's row once it has tickets, and New ticket and the board in its menu", async () => {
  hub.tickets = [ticket("a", 1)];
  const Badge = ui.badges!.find((b) => b.on === "project")!.Badge;
  wrap(
    <>
      <Badge id="p1" passive={false} />
      <Badge id="p9" passive={false} />
    </>,
  );
  expect(await screen.findAllByRole("button", { name: /^Board of / })).toHaveLength(1);
  const menu = ui.sidebarTree!.rootActions!.find((a) => a.on === "project")!.actions("p1");
  expect(menu.map((a) => (a.type === "item" ? a.label : a.type))).toEqual([
    "New ticket…",
    "Open board",
  ]);
  expect(ui.sidebar).toBeUndefined();
});

it("brings a ticket in as a session links to it and drops it as the link goes or it closes", async () => {
  hub.tickets = [ticket("a", 1), ticket("b", 2, { sessionIds: ["s1"] })];
  const stop = ticketsSource.start!();
  await act(async () => new Promise((r) => setTimeout(r, 10)));
  const shown = () =>
    ticketsSource
      .getSnapshot()
      .nodes.filter((n) => !n.hidden)
      .map((n) => n.id);
  expect(shown()).toEqual(["b"]);
  const send = (t: Ticket) =>
    act(() => {
      hub.listeners.forEach((l) => l({ type: "tickets.upserted", ticket: t }));
      ticketsStore.flush();
    });
  send(ticket("a", 1, { sessionIds: ["s2"] }));
  expect(shown()).toEqual(expect.arrayContaining(["a", "b"]));
  send(ticket("b", 2));
  expect(shown()).toEqual(["a"]);
  // A title edit changes nothing the tree shows: the same snapshot, so nothing re-renders.
  const before = ticketsSource.getSnapshot();
  send(ticket("a", 1, { sessionIds: ["s2"], title: "Renamed" }));
  expect(ticketsSource.getSnapshot()).toBe(before);
  // Closed in a done state the browser's default structure doesn't know.
  send(ticket("a", 1, { sessionIds: ["s2"], state: "dropped", category: "done" }));
  expect(shown()).toEqual([]);
  stop();
});

it("follows the project's filter and its tickets' sessions live", async () => {
  hub.tickets = [ticket("a", 1, { sessionIds: ["s1"] }), ticket("b", 2, { state: "doing" })];
  const stop = ticketsSource.start!();
  await act(async () => new Promise((r) => setTimeout(r, 10)));
  const shown = () =>
    ticketsSource
      .getSnapshot()
      .nodes.filter((n) => !n.hidden)
      .map((n) => n.id);
  expect(shown()).toEqual(["a"]);
  // The person saves another filter in Settings: the doing tickets, and those running.
  const filter = (show: unknown) =>
    act(() => {
      customisationStore.dispatch({
        type: "hub.customised",
        customisation: {
          feature: "tickets",
          name: "sidebar",
          project: "p1",
          document: { show, sort: "key" },
        },
      });
      customisationStore.flush();
    });
  filter([[{ on: "state", is: "doing" }], [{ on: "sessions", is: "running" }]]);
  expect(shown()).toEqual(["b"]);
  const status = (value: string) =>
    act(() => {
      sessionsStore.dispatch({
        type: "sessions.upserted",
        session: { id: "s1", projectId: "p1", parentId: null, title: "s1", status: value },
      });
      sessionsStore.flush();
    });
  status("running");
  expect(shown()).toEqual(["a", "b"]);
  status("idle");
  expect(shown()).toEqual(["b"]);
  // Left out, "a" stays a hidden node holding its session, so the session leaves with it.
  expect(ticketsSource.getSnapshot().nodes).toContainEqual({
    kind: "ticket",
    id: "a",
    parent: { kind: "project", id: "p1" },
    hidden: true,
  });
  expect(ticketsSource.getSnapshot().claims).toContainEqual({
    child: { kind: "session", id: "s1" },
    parent: { kind: "ticket", id: "a" },
  });
  filter(DEFAULT_SIDEBAR.show);
  stop();
});

it("a Sidebar filter rule may test a field a feature provides (provided-fields.md 3)", () => {
  const record = {
    name: "pulls.checks",
    label: "Checks",
    type: "choice",
    options: "passing, failing",
  };
  const s = structureFrom(undefined, [{ feature: "pulls", list: "fields", record }]);
  const show = [[{ on: "field.pulls.checks", is: "failing" }]];
  const listed = (t: Ticket) => passes(show, sidebarFacts(t, s, undefined));
  expect(listed(ticket("a", 1, { fields: { "pulls.checks": "failing" } }))).toBe(true);
  expect(listed(ticket("b", 2, { fields: { "pulls.checks": "passing" } }))).toBe(false);
  expect(listed(ticket("c", 3))).toBe(false);
  // The provider off: the field is gone from the structure, so the rule holds for none.
  expect(
    passes(
      show,
      sidebarFacts(
        ticket("a", 1, { fields: { "pulls.checks": "failing" } }),
        structureFrom(undefined),
        undefined,
      ),
    ),
  ).toBe(false);
});

it("lists a ticket whose room proposal waits for the person under a needsYou rule (T-37)", () => {
  const s = structureFrom(undefined);
  const { deriveSummaries } = apply;
  const rooms = fromItems(
    [{ id: "r1", projectId: "p1", title: "R", status: "proposed" as const, sessionIds: [] }],
    (r) => r.id,
  );
  const t = ticket("a", 1, { state: "doing", roomIds: ["r1"] });
  const summary = deriveSummaries(
    emptyState,
    fromItems([t], (x) => x.id),
    emptyState,
    rooms,
  ).items.get("a");
  const listed = (show: Parameters<typeof passes>[0], x: Ticket) =>
    passes(show, sidebarFacts(x, s, summary));
  // dev-hub's own filter: by state, or open with work running, needing you or failed.
  const devHub = [
    [{ on: "state", is: "review" }],
    [
      { on: "category", is: "open" },
      { on: "sessions", is: "running" },
    ],
    [
      { on: "category", is: "open" },
      { on: "sessions", is: "needsYou" },
    ],
  ];
  expect(listed(devHub, t)).toBe(true);
  expect(listed(DEFAULT_SIDEBAR.show, t)).toBe(true);
  // acme's leaves todo out whatever its sessions say: Needs you holds the proposal then.
  const acme = [
    [
      { on: "category", is: "open" },
      { on: "state", not: "todo" },
      { on: "sessions", not: "none" },
    ],
  ];
  expect(listed(acme, t)).toBe(true);
  expect(listed(acme, { ...t, state: "todo" })).toBe(false);
});
