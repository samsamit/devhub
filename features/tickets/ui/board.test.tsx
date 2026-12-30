// @vitest-environment happy-dom
// The board as a tree of containers (T-66): the default board of one column per
// state in order (done folded into a strip whose unfolding is remembered per
// project, an empty column a strip a card can drop on), nested groups and lists
// with their headers and levels, WIP in words, folds under the v2 key, hide
// when empty, tickets left off the board, drops that set the pinned state or
// refuse in words, scrolling in one place, and a card re-rendering only for its
// own ticket. Move to from a card's menu (a refusal shows above the board and
// the card stays). Today's stored documents draw as their trees.

import type { HubEvent } from "@dev-hub/core/client";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import type { Ticket } from "../contract.ts";

const hub = vi.hoisted(() => ({
  tickets: [] as Ticket[],
  calls: [] as { name: string; input: unknown }[],
  refuse: "",
  onEvent: undefined as ((e: HubEvent) => void) | undefined,
  renders: new Map<string, number>(),
  /** The row layout each card was drawn with (undefined: the card layout). */
  docs: new Map<string, unknown>(),
  /** How many times placement asked for a ticket's facts. */
  facts: 0,
  structure: undefined as object | undefined,
  board: undefined as object | undefined,
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string, input: unknown) => {
      hub.calls.push({ name, input });
      if (name === "tickets.update" && hub.refuse) throw new Error(hub.refuse);
      if (name === "tickets.update") {
        const { ticketId, state } = input as { ticketId: string; state: string };
        return { ticket: { ...hub.tickets.find((t) => t.id === ticketId)!, state } };
      }
      return {
        tickets: hub.tickets,
        projects: [{ id: "p1", name: "dev-hub", path: "/w/dev-hub", hidden: false }],
        sessions: [{ id: "s1", projectId: "p1", parentId: null, title: "Work", status: "idle" }],
      };
    },
    // The default documents, or the structure a test sets (views.test.tsx covers the rest).
    useCustomisation: (_p: string, _f: string, name: string) =>
      name === "structure" && hub.structure
        ? { document: hub.structure }
        : name === "board" && hub.board
          ? { document: hub.board }
          : undefined,
    listenToHub: (l: { onEvent: (e: HubEvent) => void }) => {
      hub.onEvent = l.onEvent;
      return () => (hub.onEvent = undefined);
    },
  };
});

// The drag path through the board's own handler: happy-dom has no layout for a real drag,
// so the test calls DndContext's onDragEnd and reads its announcements as dnd-kit would.
const dnd = vi.hoisted(() => ({
  props: {} as Record<string, any>,
  /** Each drop target's data by its id, as the board registered it last. */
  targets: new Map<string, unknown>(),
  /** How often each card's drag shell rendered: it renders with its list. */
  shells: new Map<string, number>(),
}));
vi.mock("@dnd-kit/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dnd-kit/core")>();
  return {
    ...real,
    DndContext: (props: Parameters<typeof real.DndContext>[0]) => {
      dnd.props = props;
      return <real.DndContext {...props} />;
    },
    useDraggable: (args: Parameters<typeof real.useDraggable>[0]) => {
      dnd.shells.set(String(args.id), (dnd.shells.get(String(args.id)) ?? 0) + 1);
      return real.useDraggable(args);
    },
    useDroppable: (args: Parameters<typeof real.useDroppable>[0]) => {
      dnd.targets.set(String(args.id), args.data);
      return real.useDroppable(args);
    },
  };
});

// Counts each card's renders, to check that one ticket's change re-renders no other card.
vi.mock("./card.tsx", async (importOriginal) => {
  const real = await importOriginal<typeof import("./card.tsx")>();
  return {
    ...real,
    TicketCard: (props: Parameters<typeof real.TicketCard>[0]) => {
      hub.docs.set(props.ticket.id, props.doc);
      hub.renders.set(props.ticket.id, (hub.renders.get(props.ticket.id) ?? 0) + 1);
      return real.TicketCard(props);
    },
  };
});

// Counts the facts placement asks for: once a ticket per placement pass.
vi.mock("./views.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("./views.ts")>();
  return {
    ...real,
    sidebarFacts: (...args: Parameters<typeof real.sidebarFacts>) => {
      hub.facts += 1;
      return real.sidebarFacts(...args);
    },
  };
});

const { BoardView } = await import("./BoardView.tsx");
const { loadState, sessionsStore, ticketsStore } = await import("./data.ts");
const { forgetFolds } = await import("./board-data.ts");
const { forgetFilters } = await import("./filters.ts");
const { customisationStore } = await import("@dev-hub/core/client");

/** Puts a structure in force for p1 (null: the default), for the views and for menus built on open. */
function setStructure(document: object | null) {
  hub.structure = document ?? undefined;
  const customisation = { project: "p1", feature: "tickets", name: "structure", document };
  customisationStore.dispatch({ type: "hub.customised", customisation } as HubEvent);
  customisationStore.flush();
}

/** Puts a board document in force for p1 (null: the default, today's board). */
function setBoard(document: object | null) {
  hub.board = document ?? undefined;
  const customisation = { project: "p1", feature: "tickets", name: "board", document };
  customisationStore.dispatch({ type: "hub.customised", customisation } as HubEvent);
  customisationStore.flush();
}

const ticket = (id: string, number: number, state: string, extra: Partial<Ticket> = {}) =>
  ({
    id,
    projectId: "p1",
    number,
    key: `T-${number}`,
    title: `Ticket ${id}`,
    state,
    category: state === "done" ? "done" : "open",
    stateKnown: true,
    createdAt: "",
    updatedAt: "",
    sessionIds: [],
    roomIds: [],
    commentCount: 0,
    source: null,
    fields: {},
    ...extra,
  }) satisfies Ticket;

/** Applies hub events as the socket would, flushing the stores' frame batch. */
function emit(...events: HubEvent[]) {
  act(() => {
    for (const e of events) hub.onEvent?.(e);
    ticketsStore.flush();
    sessionsStore.flush();
  });
}

const column = (name: string) => screen.getByRole("region", { name });

/** "Move to" from T-1's menu. */
async function moveTo(state: string) {
  const menu = screen.getByRole("button", { name: "Actions for T-1 Ticket a" });
  fireEvent.pointerDown(menu, { button: 0, ctrlKey: false, pointerType: "mouse" });
  const sub = await screen.findByRole("menuitem", { name: "Move to" });
  fireEvent.keyDown(sub, { key: "ArrowRight" });
  fireEvent.click(await screen.findByRole("menuitem", { name: state }));
}

// happy-dom lays nothing out: a column's card list (its virtualizer's scroll element)
// reads as 600px tall and each card as 50px, room for some cards, not all of a long column.
const sizes = { clientHeight: 600, offsetHeight: 50, scrollHeight: 100_000 };
// HTMLElement's own getters (offsetHeight), put back after; Element's (clientHeight) show
// through again once the stubs go.
const own = Object.keys(sizes).map(
  (k) => [k, Object.getOwnPropertyDescriptor(HTMLElement.prototype, k)] as const,
);
beforeAll(() => {
  for (const [k, value] of Object.entries(sizes)) {
    Object.defineProperty(HTMLElement.prototype, k, { configurable: true, get: () => value });
  }
});
afterAll(() => {
  for (const [k, descriptor] of own) {
    if (descriptor) Object.defineProperty(HTMLElement.prototype, k, descriptor);
    else Reflect.deleteProperty(HTMLElement.prototype, k);
  }
});

beforeEach(() => {
  hub.tickets = [
    ticket("b", 2, "todo"),
    ticket("a", 1, "todo", { sessionIds: ["s1"] }),
    ticket("c", 3, "doing"),
    ticket("d", 4, "done"),
  ];
  hub.calls = [];
  dnd.targets.clear();
  hub.refuse = "";
  hub.renders.clear();
  hub.docs.clear();
  dnd.shells.clear();
  setStructure(null);
  setBoard(null);
  localStorage.clear();
  forgetFolds();
  forgetFilters();
});

afterEach(() => {
  cleanup();
  loadState.set({ state: "loading" });
});

describe("the board", () => {
  it("has a column per state in order, cards in key order without their state, done folded", async () => {
    render(<BoardView params={{ projectId: "p1" }} pane="center" />);
    await screen.findByRole("region", { name: "Todo" });
    const regions = screen.getAllByRole("region").map((r) => r.getAttribute("aria-labelledby"));
    expect(regions).toEqual(["board-p1-#0=todo", "board-p1-#0=doing"]);
    const todo = within(column("Todo"));
    // What each card draws: its key before its title (screen readers hear it from the title).
    const drawn = (b: HTMLElement) =>
      `${b.querySelector("[data-slot=item-media]")!.textContent}${b.querySelector(".line-clamp-2")!.textContent}`;
    expect(todo.getAllByRole("button", { name: /^T-\d/ }).map(drawn)).toEqual([
      "T-1Ticket a",
      "T-2Ticket b",
    ]);
    // The header says the state once; no card repeats it.
    expect(todo.getAllByText("Todo")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Show Done (1)" })).toBeTruthy();
    expect(screen.queryByText("Ticket d")).toBeNull();
  });

  it("folds an empty column into a strip that takes a drop, and opens it when a card arrives", async () => {
    hub.tickets = [ticket("a", 1, "todo"), ticket("d", 4, "done")];
    render(<BoardView params={{ projectId: "p1" }} pane="center" />);
    await screen.findByRole("region", { name: "Todo" });
    // Doing has no tickets: a strip with its label and count, no full column, no button.
    const strip = screen.getByRole("region", { name: "Doing, no tickets" });
    expect(strip.textContent).toBe("Doing0");
    expect(within(strip).queryByRole("button")).toBeNull();
    expect(screen.queryByText("No tickets")).toBeNull();
    act(() => {
      dnd.props.onDragEnd({
        active: { id: "a" },
        over: { id: "column:doing", data: { current: { state: "doing" } } },
      });
    });
    expect(hub.calls.filter((c) => c.name === "tickets.update").map((c) => c.input)).toEqual([
      { projectId: "p1", ticketId: "a", state: "doing" },
    ]);
    emit({ type: "tickets.upserted", ticket: ticket("a", 1, "doing") });
    expect(within(column("Doing")).getByText("Ticket a")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Todo, no tickets" })).toBeTruthy();
  });

  it("shows an empty done column as the same strip, folded or unfolded, with nothing to show", async () => {
    hub.tickets = [ticket("a", 1, "todo"), ticket("c", 3, "doing")];
    localStorage.setItem("dev-hub.tickets.board.v2", JSON.stringify({ p1: ["#0=done"] }));
    render(<BoardView params={{ projectId: "p1" }} pane="center" />);
    expect(await screen.findByRole("region", { name: "Done, no tickets" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Show Done|Fold Done/ })).toBeNull();
  });

  it("keeps a state named unknown apart from the Unknown column", async () => {
    setStructure({
      states: [
        { name: "unknown", category: "open" },
        { name: "done", category: "done" },
      ],
      fields: [],
    });
    hub.tickets = [ticket("a", 1, "unknown"), ticket("b", 2, "gone")];
    render(<BoardView params={{ projectId: "p1" }} pane="center" />);
    await screen.findByText("Ticket b");
    const regions = screen.getAllByRole("region", { name: "Unknown" });
    expect(regions.map((r) => r.getAttribute("aria-labelledby"))).toEqual([
      "board-p1-#0=unknown",
      "board-p1-#0=",
    ]);
    expect(within(regions[0]!).getByText("Ticket a")).toBeTruthy();
    expect(within(regions[1]!).getByText("Ticket b")).toBeTruthy();
  });

  it("names a state by its label everywhere on the board: in_progress is In progress", async () => {
    // A project that took a Linear team's states: their names are slugs.
    setStructure({
      states: [
        { name: "todo", category: "open" },
        { name: "in_progress", category: "open" },
        { name: "done", category: "done" },
      ],
      fields: [],
    });
    hub.tickets = [ticket("a", 1, "todo"), ticket("c", 3, "in_progress")];
    render(<BoardView params={{ projectId: "p1" }} pane="center" />);
    expect(await screen.findByRole("heading", { name: "In progress" })).toBeTruthy();
    expect(screen.queryByText("in_progress")).toBeNull();
    await moveTo("In progress");
    expect(hub.calls.filter((c) => c.name === "tickets.update").map((c) => c.input)).toEqual([
      { projectId: "p1", ticketId: "a", state: "in_progress" },
    ]);
    await waitFor(() =>
      expect(document.querySelector("[data-moves]")?.textContent).toBe("T-1 moved to In progress."),
    );
  });

  it("unfolds a done column and remembers it for the project", async () => {
    const view = render(<BoardView params={{ projectId: "p1" }} pane="center" />);
    fireEvent.click(await screen.findByRole("button", { name: "Show Done (1)" }));
    expect(within(column("Done")).getByText("Ticket d")).toBeTruthy();
    // The strip goes, so its focus moves to the column's Fold button, and back.
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Done", expanded: true }),
    );
    expect(JSON.parse(localStorage.getItem("dev-hub.tickets.board.v2")!)).toEqual({
      p1: ["#0=done"],
    });
    view.unmount();
    render(<BoardView params={{ projectId: "p1" }} pane="center" />);
    expect(await screen.findByText("Ticket d")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Done", expanded: true }));
    expect(screen.queryByText("Ticket d")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show Done (1)" }));
  });

  it("moves a card with Move to; a refusal shows above the board and the card stays", async () => {
    render(<BoardView params={{ projectId: "p1" }} pane="center" />);
    await screen.findByRole("region", { name: "Todo" });
    hub.refuse = "the ticket is locked";
    await moveTo("Doing");
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "The ticket is locked.");
    expect(within(column("Todo")).getByText("Ticket a")).toBeTruthy();
    expect(hub.calls.filter((c) => c.name === "tickets.update")).toEqual([
      { name: "tickets.update", input: { projectId: "p1", ticketId: "a", state: "doing" } },
    ]);
    // The card changes column when the ticket's event arrives, not before.
    hub.refuse = "";
    await moveTo("Doing");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(within(column("Todo")).getByText("Ticket a")).toBeTruthy();
    emit({ type: "tickets.upserted", ticket: ticket("a", 1, "doing", { sessionIds: ["s1"] }) });
    expect(within(column("Doing")).getByText("Ticket a")).toBeTruthy();
    // Focus follows the card to its new column, and the move is read out.
    expect(document.activeElement).toBe(
      within(column("Doing")).getByRole("button", { name: /^T-1\b/ }),
    );
    await waitFor(() =>
      expect(document.querySelector("[data-moves]")?.textContent).toBe("T-1 moved to Doing."),
    );
  });

  it("offers no Move to or Rename for a synced ticket, and shows other features' project marks", async () => {
    const source = {
      feature: "linear",
      label: "Linear",
      key: "ENG-1",
      url: "https://linear.app/a/issue/ENG-1",
      live: true,
      note: null,
      details: [],
      owns: { fields: [], comments: false },
      writes: [],
      agents: false,
    };
    hub.tickets = [ticket("a", 1, "todo", { key: "ENG-1", source })];
    const { setBadges } = await import("@dev-hub/core/client");
    act(() =>
      setBadges(
        new Map([["tickets.project", [({ id }: { id: string }) => <span>mark of {id}</span>]]]),
      ),
    );
    render(<BoardView params={{ projectId: "p1" }} pane="center" />);
    expect(await screen.findByText("mark of p1")).toBeTruthy();
    const menu = screen.getByRole("button", { name: "Actions for ENG-1 Ticket a" });
    fireEvent.pointerDown(menu, { button: 0, ctrlKey: false, pointerType: "mouse" });
    expect(await screen.findByRole("menuitem", { name: "Start in a session…" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Move to" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /Rename/ })).toBeNull();
    act(() => setBadges(new Map()));
  });

  it("gives focus to the folded strip when Move to sends the card there, and forgets it", async () => {
    render(<BoardView params={{ projectId: "p1" }} pane="center" />);
    await screen.findByRole("region", { name: "Todo" });
    await moveTo("Done");
    await act(async () => undefined);
    emit({ type: "tickets.upserted", ticket: ticket("a", 1, "done", { sessionIds: ["s1"] }) });
    const strip = screen.getByRole("button", { name: "Show Done (2)" });
    expect(document.activeElement).toBe(strip);
    // Unfolded later, the card doesn't grab focus: the strip took the pending focus.
    fireEvent.click(strip);
    expect(within(column("Done")).getByText("Ticket a")).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Done", expanded: true }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Done", expanded: true }));
  });

  describe("a long column", () => {
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => ticket(`m${i + 1}`, i + 1, "doing"));
    const cards = (name: string) => within(column(name)).queryAllByRole("listitem");

    it("mounts only the cards near its scroll position, and the rest as it scrolls", async () => {
      hub.tickets = many(300);
      render(<BoardView params={{ projectId: "p1" }} pane="center" />);
      await screen.findByText("Ticket m1");
      expect(within(column("Doing")).getByText("300")).toBeTruthy();
      const shown = cards("Doing").length;
      expect(shown).toBeGreaterThan(5);
      expect(shown).toBeLessThan(40);
      expect(screen.queryByText("Ticket m300")).toBeNull();
      const list = column("Doing").querySelector("ul")!.parentElement!;
      act(() => {
        list.scrollTop = parseFloat(list.querySelector("ul")!.style.height);
        fireEvent.scroll(list);
      });
      expect(await screen.findByText("Ticket m300")).toBeTruthy();
      expect(screen.queryByText("Ticket m1")).toBeNull();
      expect(cards("Doing").length).toBeLessThan(40);
    });

    it("scrolls a card moved by Move to into view in its new column and focuses it", async () => {
      hub.tickets = [...many(300), ticket("a", 400, "todo")];
      render(<BoardView params={{ projectId: "p1" }} pane="center" />);
      await screen.findByText("Ticket a");
      const menu = screen.getByRole("button", { name: "Actions for T-400 Ticket a" });
      fireEvent.pointerDown(menu, { button: 0, ctrlKey: false, pointerType: "mouse" });
      const sub = await screen.findByRole("menuitem", { name: "Move to" });
      fireEvent.keyDown(sub, { key: "ArrowRight" });
      fireEvent.click(await screen.findByRole("menuitem", { name: "Doing" }));
      await act(async () => undefined);
      emit({ type: "tickets.upserted", ticket: ticket("a", 400, "doing") });
      // Last in key order, far below the window: the column scrolls to it (happy-dom sends
      // no scroll event of its own) and the card takes the focus.
      const list = column("Doing").querySelector("ul")!.parentElement!;
      await waitFor(() => expect(list.scrollTop).toBeGreaterThan(0));
      fireEvent.scroll(list);
      const card = await within(column("Doing")).findByRole("button", { name: /^T-400\b/ });
      await waitFor(() => expect(document.activeElement).toBe(card));
    });
  });

  describe("dragging", () => {
    const drop = (id: string, state: string | null | undefined) =>
      act(() => {
        const over = { id: `column:${state}`, data: { current: { state } } };
        dnd.props.onDragEnd({ active: { id }, over: state === undefined ? null : over });
      });
    const moves = () => hub.calls.filter((c) => c.name === "tickets.update").map((c) => c.input);

    it("moves to the column or folded strip it drops on, and not on its own column or Unknown", async () => {
      render(<BoardView params={{ projectId: "p1" }} pane="center" />);
      await screen.findByRole("region", { name: "Todo" });
      drop("a", "doing");
      drop("b", "done"); // the folded strip carries its state as a column does
      drop("c", "doing"); // its own column
      drop("c", null); // Unknown takes no drop
      drop("c", undefined); // dropped on nothing
      expect(moves()).toEqual([
        { projectId: "p1", ticketId: "a", state: "doing" },
        { projectId: "p1", ticketId: "b", state: "done" },
      ]);
    });

    it("leaves a refused card in its column with the error above the board", async () => {
      render(<BoardView params={{ projectId: "p1" }} pane="center" />);
      await screen.findByRole("region", { name: "Todo" });
      hub.refuse = "the ticket is locked";
      drop("a", "doing");
      expect(await screen.findByRole("alert")).toHaveProperty(
        "textContent",
        "The ticket is locked.",
      );
      expect(within(column("Todo")).getByText("Ticket a")).toBeTruthy();
    });

    it("tells a screen reader the ticket's key and the state names", async () => {
      render(<BoardView params={{ projectId: "p1" }} pane="center" />);
      await screen.findByRole("region", { name: "Todo" });
      const say = dnd.props.accessibility.announcements;
      const over = { id: "list:#0=doing", data: { current: { state: "doing" } } };
      expect(say.onDragStart({ active: { id: "a" } })).toBe("Picked up T-1.");
      expect(say.onDragOver({ active: { id: "a" }, over })).toBe("T-1 is over Doing.");
      expect(say.onDragEnd({ active: { id: "a" }, over })).toBe("T-1 dropped on Doing.");
      expect(say.onDragCancel({ active: { id: "a" }, over: null })).toBe("T-1 not moved.");
    });
  });

  it("re-renders only the card whose ticket changed; a session's status re-renders no card", async () => {
    render(<BoardView params={{ projectId: "p1" }} pane="center" />);
    await screen.findByText("Ticket c");
    const before = new Map(hub.renders);
    expect(before.get("a")).toBeGreaterThan(0);
    emit({ type: "tickets.upserted", ticket: ticket("b", 2, "doing") });
    expect(within(column("Doing")).getByText("Ticket b")).toBeTruthy();
    expect(hub.renders.get("a")).toBe(before.get("a"));
    expect(hub.renders.get("c")).toBe(before.get("c"));
    emit({
      type: "sessions.upserted",
      session: { id: "s1", projectId: "p1", parentId: null, title: "Work", status: "running" },
    } as HubEvent);
    expect(within(column("Todo")).getAllByText("Running")[0]).toBeTruthy();
    expect(hub.renders.get("a")).toBe(before.get("a"));
  });

  it("re-renders no card for a session change it doesn't show, and only its own for a title", async () => {
    render(<BoardView params={{ projectId: "p1" }} pane="center" />);
    await screen.findByText("Ticket c");
    const before = new Map(hub.renders);
    // A renamed session changes no summary: no card draws again.
    emit({
      type: "sessions.upserted",
      session: { id: "s1", projectId: "p1", parentId: null, title: "Renamed", status: "idle" },
    } as HubEvent);
    expect(hub.renders).toEqual(before);
    emit({ type: "tickets.upserted", ticket: ticket("c", 3, "doing", { title: "New title" }) });
    expect(screen.getByText("New title")).toBeTruthy();
    expect(hub.renders.get("c")).toBe(before.get("c")! + 1);
    for (const id of ["a", "b"]) expect(hub.renders.get(id)).toBe(before.get(id));
  });
});

describe("filters (T-109)", () => {
  /** Picks a value from a subject's menu in the Filter menu. */
  async function pick(subject: string, value: string) {
    const button = screen.getByRole("button", { name: "Filter" });
    fireEvent.pointerDown(button, { button: 0, ctrlKey: false, pointerType: "mouse" });
    const sub = await screen.findByRole("menuitem", { name: subject });
    fireEvent.keyDown(sub, { key: "ArrowRight" });
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: value }));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  }
  const shown = () =>
    screen
      .queryAllByRole("button", { name: /^T-\d/ })
      .map((b) => b.querySelector("[data-slot=item-media]")!.textContent);

  it("narrows the board by words and picks, as chips that remove, kept across a reload", async () => {
    setStructure({
      states: [
        { name: "todo", category: "open" },
        { name: "doing", category: "open" },
        { name: "done", category: "done" },
      ],
      fields: [{ name: "priority", label: "Priority", type: "choice", options: "high, low" }],
    });
    hub.tickets = [
      ticket("a", 1, "todo", { fields: { priority: "high" } }),
      ticket("b", 2, "todo"),
      ticket("c", 3, "doing", { fields: { priority: "high" } }),
    ];
    render(<BoardView params={{ projectId: "p1" }} pane="center" />);
    await screen.findByRole("region", { name: "Todo" });
    expect(screen.queryByRole("button", { name: "Clear all" })).toBeNull();

    fireEvent.change(screen.getByRole("textbox", { name: "Search tickets" }), {
      target: { value: "ticket" },
    });
    await pick("Priority", "high");
    await waitFor(() => expect(shown()).toEqual(["T-1", "T-3"]));
    expect(screen.getByText("2 of 3 tickets")).toBeTruthy();
    await pick("State", "Doing");
    await waitFor(() => expect(shown()).toEqual(["T-3"]));

    // A reload keeps them (read again from storage): words, chips and what they narrow.
    cleanup();
    forgetFilters({ reread: true });
    render(<BoardView params={{ projectId: "p1" }} pane="center" />);
    await screen.findByRole("region", { name: "Doing" });
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Search tickets" }).value).toBe(
      "ticket",
    );
    expect(shown()).toEqual(["T-3"]);

    fireEvent.click(screen.getByRole("button", { name: "Remove filter State: Doing" }));
    await waitFor(() => expect(shown()).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    await waitFor(() => expect(shown()).toHaveLength(3));
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Search tickets" }).value).toBe(
      "",
    );
  });
  it("says when nothing matches, and when a move goes where the filters hide it", async () => {
    render(<BoardView params={{ projectId: "p1" }} pane="center" />);
    await screen.findByRole("region", { name: "Todo" });
    fireEvent.change(screen.getByRole("textbox", { name: "Search tickets" }), {
      target: { value: "nothing like this" },
    });
    expect(await screen.findByText("No tickets match")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await screen.findByRole("region", { name: "Todo" });

    await pick("State", "Todo");
    await moveTo("Doing");
    expect(
      await screen.findByText("T-1 moved to Doing; your filters hide it.", { selector: "span" }),
    ).toBeTruthy();
  });

  it("filters on what a ticket's sessions are doing", async () => {
    render(<BoardView params={{ projectId: "p1" }} pane="center" />);
    await screen.findByRole("region", { name: "Todo" });
    emit({
      type: "sessions.upserted",
      session: { id: "s1", projectId: "p1", parentId: null, title: "Work", status: "running" },
    } as HubEvent);
    await pick("Sessions", "Running");
    await waitFor(() => expect(shown()).toEqual(["T-1"]));
  });
});

// T-66: boards written as trees.
describe("a board of containers", () => {
  const list = (name: string, when: unknown[], extra: object = {}) => ({
    name,
    direction: "column",
    tone: "",
    hideEmpty: false,
    collapse: "open",
    when,
    each: "",
    then: "",
    sort: "inherit",
    desc: false,
    wip: 0,
    cards: "board",
    ...extra,
  });
  const group = (name: string, children: unknown[], extra: object = {}) => ({
    name,
    direction: "row",
    tone: "",
    hideEmpty: false,
    collapse: "open",
    children,
    ...extra,
  });
  const treeDoc = (containers: unknown[], extra: object = {}) => ({
    direction: "row",
    containers,
    sort: [],
    density: "comfortable",
    card: "card",
    ...extra,
  });
  const is = (state: string) => [[{ on: "state", is: state }]];
  const moves = () => hub.calls.filter((c) => c.name === "tickets.update").map((c) => c.input);
  const show = async () => {
    const view = render(<BoardView params={{ projectId: "p1" }} pane="center" />);
    await screen.findByText("Ticket a");
    return view;
  };
  /** An element that scrolls down: none sits inside another (T-36). */
  const scrollers = () => [...document.querySelectorAll(".overflow-y-auto, .overflow-auto")];
  const live = () => document.querySelector("[data-moves]")?.textContent;

  describe("headers", () => {
    const nested = () =>
      treeDoc([
        group("Work", [
          list("Active", is("doing"), { tone: "info" }),
          list("Waiting", is("todo"), { direction: "row" }),
        ]),
        list("", [[]]),
      ]);

    it("heads the top level in text-sm and deeper levels in muted text-xs, by level, none for an unnamed one", async () => {
      setBoard(nested());
      await show();
      const levels = screen
        .getAllByRole("heading", { level: 3 })
        .concat(screen.getAllByRole("heading", { level: 4 }))
        .map((h) => [h.getAttribute("aria-level"), h.textContent]);
      expect(levels).toEqual([
        ["3", "Work"],
        ["4", "Active"],
        ["4", "Waiting"],
      ]);
      // The project's own heading aside, an unnamed container adds none.
      expect(screen.getAllByRole("heading")).toHaveLength(4);
      expect(screen.getByRole("heading", { name: "Work" }).className).toMatch(
        /text-sm font-medium/,
      );
      const deeper = screen.getByRole("heading", { name: "Active" }).className;
      expect(deeper).toMatch(/text-xs/);
      expect(deeper).toMatch(/text-muted-foreground/);
      // A box only at the top: the deeper container has a left border, no fill.
      expect(column("Active").className).toMatch(/border-s/);
      expect(column("Active").className).not.toMatch(/bg-background/);
      expect(column("Work").className).toMatch(/bg-background/);
      expect(within(column("Waiting")).getByText("Ticket a")).toBeTruthy();
    });

    it("says a WIP limit in words, over it too", async () => {
      setBoard(
        treeDoc([list("Todo", is("todo"), { wip: 1 }), list("Doing", is("doing"), { wip: 3 })]),
      );
      await show();
      expect(within(column("Todo")).getByText("2/1 over")).toBeTruthy();
      expect(within(column("Todo")).getByText("2, over the WIP limit of 1")).toBeTruthy();
      expect(within(column("Doing")).getByText("1 of 3")).toBeTruthy();
    });
  });

  describe("folding", () => {
    const board = () =>
      treeDoc([
        group("Work", [
          list("Active", is("doing")),
          list("Waiting", is("todo"), { direction: "row", collapse: "closed" }),
        ]),
        list("Never", is("done"), { collapse: "never" }),
      ]);

    it("folds a container to its header line, mounting no card, and the person's toggle is kept by key under the v2 key", async () => {
      setBoard(board());
      render(<BoardView params={{ projectId: "p1" }} pane="center" />);
      await screen.findByRole("region", { name: "Waiting" });
      expect(screen.queryByText("Ticket a")).toBeNull();
      // Header line with its count; nothing to fold on a container that never folds.
      expect(within(column("Waiting")).getByText("2")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Never" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Waiting", expanded: false }));
      expect(within(column("Waiting")).getByText("Ticket a")).toBeTruthy();
      expect(JSON.parse(localStorage.getItem("dev-hub.tickets.board.v2")!)).toEqual({
        p1: ["Work/Waiting"],
      });
      fireEvent.click(screen.getByRole("button", { name: "Waiting", expanded: true }));
      expect(screen.queryByText("Ticket a")).toBeNull();
      expect(JSON.parse(localStorage.getItem("dev-hub.tickets.board.v2")!)).toEqual({
        p1: ["!Work/Waiting"],
      });
    });

    it("keeps a collapsed container a drop target", async () => {
      setBoard(board());
      render(<BoardView params={{ projectId: "p1" }} pane="center" />);
      await screen.findByRole("region", { name: "Waiting" });
      expect(dnd.targets.get("list:Work/Waiting")).toMatchObject({ state: "todo" });
      act(() => {
        dnd.props.onDragEnd({
          active: { id: "c" },
          over: {
            id: "list:Work/Waiting",
            data: { current: dnd.targets.get("list:Work/Waiting") },
          },
        });
      });
      expect(moves()).toEqual([{ projectId: "p1", ticketId: "c", state: "todo" }]);
    });

    it("folds a stacked list in a side-by-side parent into a strip, mounting no card", async () => {
      setBoard(
        treeDoc([list("Doing", is("doing"), { collapse: "closed" }), list("Todo", is("todo"))]),
      );
      render(<BoardView params={{ projectId: "p1" }} pane="center" />);
      await screen.findByText("Ticket a");
      expect(screen.queryByText("Ticket c")).toBeNull();
      const strip = screen.getByRole("button", { name: "Show Doing (1)" });
      expect(strip.parentElement!.className).toMatch(/\bw-10\b/);
      // The strip keeps its heading.
      expect(strip.closest("[role=heading]")?.getAttribute("aria-level")).toBe("3");
      fireEvent.click(strip);
      expect(screen.getByText("Ticket c")).toBeTruthy();
    });

    it("collapses and expands all from the board's menu", async () => {
      setBoard(board());
      render(<BoardView params={{ projectId: "p1" }} pane="center" />);
      await screen.findByRole("region", { name: "Waiting" });
      const menu = screen.getByRole("button", { name: "Board actions" });
      fireEvent.pointerDown(menu, { button: 0, ctrlKey: false, pointerType: "mouse" });
      fireEvent.click(await screen.findByRole("menuitem", { name: "Expand all" }));
      expect(await screen.findByText("Ticket a")).toBeTruthy();
      fireEvent.pointerDown(menu, { button: 0, ctrlKey: false, pointerType: "mouse" });
      fireEvent.click(await screen.findByRole("menuitem", { name: "Collapse all" }));
      await waitFor(() => expect(screen.queryByText("Ticket a")).toBeNull());
      expect(screen.queryByText("Ticket c")).toBeNull();
      // Never folds: its card stays.
      expect(screen.getByText("Ticket d")).toBeTruthy();
      expect(JSON.parse(localStorage.getItem("dev-hub.tickets.board.v2")!).p1).toEqual([
        "!Work",
        "!Work/Active",
        "!Work/Waiting",
      ]);
    });
  });

  describe("empty and left off", () => {
    it("hides an empty container with hideEmpty; else a stacked list in a row is a strip and other lists say so", async () => {
      setBoard(
        treeDoc([
          list("Hidden", is("nothing"), { hideEmpty: true }),
          list("Strip", is("nothing")),
          group("Work", [list("Quiet", is("nothing"), { direction: "row" }), list("Rest", [[]])]),
        ]),
      );
      await show();
      expect(screen.queryByRole("region", { name: "Hidden" })).toBeNull();
      expect(screen.getByRole("region", { name: "Strip, no tickets" })).toBeTruthy();
      expect(within(column("Quiet")).getByText("No tickets")).toBeTruthy();
    });

    it("says so, and links to the board's settings, when no container shows", async () => {
      setBoard(treeDoc([list("Hidden", is("nothing"), { hideEmpty: true })]));
      render(<BoardView params={{ projectId: "p1" }} pane="center" />);
      expect(await screen.findByText("Nothing on this board")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Board settings" })).toBeTruthy();
    });

    it("counts the tickets left off in a button that lists them", async () => {
      setBoard(treeDoc([list("Todo", is("todo"))]));
      await show();
      fireEvent.click(screen.getByRole("button", { name: "2 not on the board" }));
      const open = await screen.findByRole("button", { name: /T-3\b.*Ticket c/ });
      expect(open).toBeTruthy();
      expect(screen.getByRole("button", { name: /T-4\b.*Ticket d/ })).toBeTruthy();
    });
  });

  describe("drops", () => {
    it("sets the list's pinned state: its rule's, or its split's, and refuses in words otherwise; groups take none", async () => {
      setBoard(
        treeDoc([
          group("Work", [
            list("Review", is("doing")),
            list("Mixed", [[{ on: "state", not: "done" }]]),
            list("Split", [[]], { each: "state", collapse: "never" }),
          ]),
        ]),
      );
      await show();
      expect(dnd.targets.get("list:Work/Review")).toMatchObject({ state: "doing" });
      expect(dnd.targets.get("list:Work/Mixed")).toMatchObject({ state: null });
      expect(dnd.targets.get("list:Work/Mixed")).toMatchObject({
        refuse: expect.stringMatching(/Cards drop only on a list whose rule allows one state/),
      });
      expect(dnd.targets.get("list:Work/Split=done")).toMatchObject({ state: "done" });
      // The copy of the other values is hidden while empty, so it is no target.
      expect(dnd.targets.has("list:Work/Split=")).toBe(false);
      expect(dnd.targets.get("list:Work/Split=todo")).toMatchObject({ state: "todo" });
      // No group is a target, so a refusing list never hands the card to the group around it.
      expect([...dnd.targets.keys()].filter((id) => id === "list:Work")).toEqual([]);
      const refusing = {
        id: "list:Work/Mixed",
        data: { current: dnd.targets.get("list:Work/Mixed") },
      };
      act(() => {
        dnd.props.onDragEnd({ active: { id: "b" }, over: refusing });
      });
      expect(moves()).toEqual([]);
      const say = dnd.props.accessibility.announcements;
      expect(say.onDragOver({ active: { id: "b" }, over: refusing })).toBe(
        "T-2 is over Mixed, which takes no drop.",
      );
    });

    it("says where the moved ticket shows: under a container, or off the board", async () => {
      setBoard(
        treeDoc([
          group("Triage", [list("", [[{ on: "sessions", not: "none" }]])]),
          list("Doing", is("doing")),
          list("Todo", is("todo")),
        ]),
      );
      await show();
      const doing = { id: "list:Doing", data: { current: dnd.targets.get("list:Doing") } };
      act(() => {
        dnd.props.onDragEnd({ active: { id: "a" }, over: doing });
      });
      await waitFor(() => expect(live()).toBe("T-1 moved to Doing; it shows under Triage."));
      act(() => {
        dnd.props.onDragEnd({ active: { id: "b" }, over: doing });
      });
      await waitFor(() => expect(live()).toBe("T-2 moved to Doing."));
    });

    it("says it's off the board when no list takes the moved ticket", async () => {
      setBoard(treeDoc([list("Todo", is("todo")), list("Review", is("doing"))]));
      render(<BoardView params={{ projectId: "p1" }} pane="center" />);
      await screen.findByText("Ticket a");
      hub.tickets = hub.tickets.map((t) => t);
      const done = { id: "list:x", data: { current: { state: "done", label: "Done" } } };
      act(() => {
        dnd.props.onDragEnd({ active: { id: "a" }, over: done });
      });
      await waitFor(() => expect(live()).toBe("T-1 moved to Done; it's off the board."));
    });
  });

  describe("scrolling", () => {
    const many = (n: number, state = "doing") =>
      Array.from({ length: n }, (_, i) => ticket(`m${i + 1}`, i + 1, state));

    it("scrolls a side-by-side board sideways, each top-level container down on its own, never one in another", async () => {
      setBoard(
        treeDoc([
          group("Work", [list("Active", is("doing")), list("Waiting", is("todo"))]),
          list("Wide", is("todo"), { direction: "row" }),
          list("Rest", [[]]),
        ]),
      );
      await show();
      const work = column("Work");
      const wide = column("Wide");
      expect(work.className).toMatch(/overflow-y-auto/);
      expect(wide.className).toMatch(/overflow-y-auto/);
      // Headers stay at the top of their container's own scroll.
      expect(work.querySelector("[role=heading]")!.parentElement!.parentElement!.className).toMatch(
        /\bsticky top-0\b/,
      );
      // The stacked list at the top is today's virtualised column: its cards scroll under a fixed header.
      expect(column("Rest").querySelector("ul")!.parentElement!.className).toMatch(
        /overflow-y-auto/,
      );
      const board = work.parentElement!;
      expect(board.className).toMatch(/overflow-x-auto/);
      for (const el of scrollers()) {
        expect(el.parentElement!.closest(".overflow-y-auto, .overflow-auto")).toBeNull();
      }
    });

    it("scrolls a stacked board in one place, top-level headers stuck to the left", async () => {
      setBoard(
        treeDoc([group("Work", [list("Active", is("doing"))]), list("Rest", [[]])], {
          direction: "column",
        }),
      );
      await show();
      expect(document.querySelectorAll(".overflow-auto")).toHaveLength(1);
      expect(document.querySelectorAll(".overflow-y-auto")).toHaveLength(0);
      expect(
        column("Work").querySelector("[role=heading]")!.parentElement!.parentElement!.className,
      ).toMatch(/\bsticky left-4\b/);
    });

    it("mounts at most 12 cards a list below the top, then Show more mounts 50 and focuses the first new one", async () => {
      hub.tickets = many(300);
      setBoard(treeDoc([group("Work", [list("All", [[]])])]));
      render(<BoardView params={{ projectId: "p1" }} pane="center" />);
      await screen.findByText("Ticket m1");
      const cards = () => screen.getAllByRole("button", { name: /^T-\d+\b/ });
      expect(cards()).toHaveLength(12);
      fireEvent.click(screen.getByRole("button", { name: "Show 50 more of 288" }));
      expect(cards()).toHaveLength(62);
      await waitFor(() => expect(document.activeElement).toBe(cards()[12]));
      expect(cards()[12]!.textContent).toMatch(/T-13/);
    });

    it("lays a stacked board's top-level list out the same way, 12 cards a list", async () => {
      hub.tickets = many(300);
      setBoard(treeDoc([list("All", [[]])], { direction: "column" }));
      render(<BoardView params={{ projectId: "p1" }} pane="center" />);
      await screen.findByText("Ticket m1");
      expect(screen.getAllByRole("button", { name: /^T-\d+\b/ })).toHaveLength(12);
    });
  });

  it("places 300 tickets in 40 containers in one pass a change, mounting fewer than 300 cards", async () => {
    const lanes = Array.from({ length: 40 }, (_, i) => `l${i}`);
    setStructure({
      states: [
        { name: "todo", category: "open" },
        { name: "done", category: "done" },
      ],
      fields: [{ name: "lane", label: "Lane", type: "choice", options: lanes.join(", ") }],
    });
    // 15 tickets in each of the first 20 lists; the other 20 hold none.
    hub.tickets = Array.from({ length: 300 }, (_, i) =>
      ticket(`m${i + 1}`, i + 1, "todo", { fields: { lane: lanes[i % 20]! } }),
    );
    const lists = lanes.map((l) => list(l, [[{ on: "field.lane", is: l }]]));
    setBoard(
      treeDoc(
        Array.from({ length: 4 }, (_, g) => group(`Group ${g}`, lists.slice(g * 10, g * 10 + 10))),
      ),
    );
    hub.facts = 0;
    render(<BoardView params={{ projectId: "p1" }} pane="center" />);
    await screen.findByText("Ticket m1");
    const mounted = () => screen.getAllByRole("button", { name: /^T-\d+\b/ }).length;
    // 20 lists of 15: 12 each below the top, never all 300.
    expect(mounted()).toBe(20 * 12);
    expect(screen.getAllByRole("region").length).toBeGreaterThanOrEqual(44);
    // A change to one ticket places all 300 once, and a session's change places none.
    hub.facts = 0;
    emit({
      type: "tickets.upserted",
      ticket: ticket("m1", 1, "todo", { title: "Changed", fields: { lane: "l0" } }),
    });
    expect(hub.facts).toBe(300);
    hub.facts = 0;
    emit({
      type: "sessions.upserted",
      session: { id: "s1", projectId: "p1", parentId: null, title: "Work", status: "running" },
    } as HubEvent);
    expect(hub.facts).toBe(0);
    expect(mounted()).toBe(20 * 12);
  });

  it("re-renders only the card of the ticket that changed, and no list that kept its tickets", async () => {
    setBoard(
      treeDoc([
        group("Work", [
          list("Doing", is("doing")),
          list("Todo", is("todo")),
          list("Done", is("done")),
        ]),
      ]),
    );
    await show();
    const before = new Map(hub.renders);
    const shells = new Map(dnd.shells);
    emit({ type: "tickets.upserted", ticket: ticket("c", 3, "doing", { title: "New title" }) });
    expect(screen.getByText("New title")).toBeTruthy();
    expect(hub.renders.get("c")).toBe(before.get("c")! + 1);
    for (const id of ["a", "b", "d"]) expect(hub.renders.get(id)).toBe(before.get(id));
    // A ticket moved from Todo to Doing changes those two lists' ids only: Done's list
    // draws nothing again, so its card's shell and card keep their render counts.
    emit({ type: "tickets.upserted", ticket: ticket("b", 2, "doing") });
    expect(within(column("Doing")).getByText("Ticket b")).toBeTruthy();
    expect(hub.renders.get("d")).toBe(before.get("d"));
    expect(dnd.shells.get("d")).toBe(shells.get("d"));
    expect(dnd.shells.get("a")).toBeGreaterThan(shells.get("a")!);
  });

  describe("review fixes", () => {
    it("makes both board scrollers positioned, so a hidden label can't widen the pane (T-36)", async () => {
      setBoard(treeDoc([list("Todo", is("todo"), { wip: 1 })]));
      const side = await show();
      expect(column("Todo").parentElement!.className).toMatch(/\brelative\b/);
      side.unmount();
      setBoard(treeDoc([list("Todo", is("todo"), { wip: 1 })], { direction: "column" }));
      await show();
      expect(document.querySelector(".overflow-auto")!.className).toMatch(/\brelative\b/);
    });

    it("sizes a top-level wrapped list on a stacked board to the scroller and keeps it at the left", async () => {
      setBoard(
        treeDoc(
          [
            group("Wide", [list("A", is("doing")), list("B", is("done")), list("C", is("todo"))]),
            list("Wrapped", [[]], { direction: "row" }),
          ],
          { direction: "column" },
        ),
      );
      await show();
      const wrapped = column("Wrapped");
      expect(wrapped.className).toMatch(/\bsticky left-4\b/);
      expect(wrapped.style.width).toMatch(/100cqw/);
    });

    it("draws a stacked board's tone stripe across the section, not in the header that sticks", async () => {
      setBoard(treeDoc([list("Todo", is("todo"), { tone: "info" })], { direction: "column" }));
      await show();
      const section = column("Todo");
      expect(section.firstElementChild!.className).toMatch(/bg-status-info/);
      expect(
        section
          .querySelector("[role=heading]")!
          .parentElement!.parentElement!.querySelector(".bg-status-info"),
      ).toBeNull();
    });

    it("counts heading levels by named containers around, so an unnamed group adds none", async () => {
      setBoard(
        treeDoc([
          group("", [list("Todo", is("todo"))]),
          group("Work", [list("Doing", is("doing"))]),
        ]),
      );
      await show();
      expect(screen.getByRole("heading", { name: "Todo" }).getAttribute("aria-level")).toBe("3");
      expect(screen.getByRole("heading", { name: "Doing" }).getAttribute("aria-level")).toBe("4");
    });

    it("heads the left-off list with why, and a way to the board's settings, and closes it after a ticket opens", async () => {
      setBoard(treeDoc([list("Todo", is("todo"))]));
      await show();
      fireEvent.click(screen.getByRole("button", { name: "2 not on the board" }));
      expect(await screen.findByText("No list takes these tickets.")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Board settings" })).toBeTruthy();
      const row = screen.getByRole("button", { name: /T-3\b.*Ticket c/ });
      expect(row.getAttribute("title")).toBe("T-3 Ticket c");
      fireEvent.click(row);
      await waitFor(() => expect(screen.queryByText("No list takes these tickets.")).toBeNull());
    });

    it("says nothing of 'shows under' when the card lands in the list it was dropped on", async () => {
      setBoard(treeDoc([group("Work", [list("Active", is("doing")), list("Rest", [[]])])]));
      await show();
      const over = {
        id: "list:Work/Active",
        data: { current: dnd.targets.get("list:Work/Active") },
      };
      act(() => {
        dnd.props.onDragEnd({ active: { id: "b" }, over });
      });
      await waitFor(() => expect(live()).toBe("T-2 moved to Doing."));
    });

    it("focuses the fold button of a folded group a card was moved into, and then forgets it", async () => {
      setBoard(
        treeDoc([
          group("Work", [list("Doing", is("doing"))], { collapse: "closed" }),
          list("Todo", is("todo")),
          list("Rest", [[]]),
        ]),
      );
      await show();
      await moveTo("Doing");
      await act(async () => undefined);
      emit({ type: "tickets.upserted", ticket: ticket("a", 1, "doing", { sessionIds: ["s1"] }) });
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Work", expanded: false }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Work", expanded: false }));
      expect(document.activeElement).not.toBe(screen.getByRole("button", { name: /^T-1\b/ }));
    });

    it("keeps a folded group a drop target: a state when its lists pin one, else words", async () => {
      setBoard(
        treeDoc([
          group("Same", [list("A", is("doing")), list("B", is("doing"))], { collapse: "closed" }),
          group("Mixed", [list("C", is("doing")), list("D", is("todo"))], { collapse: "closed" }),
          group("Open", [list("E", is("done"))]),
          list("Rest", [[]]),
        ]),
      );
      render(<BoardView params={{ projectId: "p1" }} pane="center" />);
      await screen.findByRole("region", { name: "Open" });
      expect(dnd.targets.get("group:Same")).toMatchObject({ state: "doing", refuse: null });
      expect(dnd.targets.get("group:Mixed")).toMatchObject({
        state: null,
        refuse: "Open Mixed to drop into one of its lists.",
      });
      // Open, a group is no target: its lists are (the targets map keeps the last data a group gave).
      expect(dnd.targets.get("group:Open")).toMatchObject({ state: null, refuse: null });
      act(() => {
        dnd.props.onDragEnd({
          active: { id: "b" },
          over: { id: "group:Same", data: { current: dnd.targets.get("group:Same") } },
        });
      });
      expect(moves()).toEqual([{ projectId: "p1", ticketId: "b", state: "doing" }]);
    });

    it("draws a list's own card layout, not only the board's", async () => {
      setBoard(
        treeDoc([list("Todo", is("todo"), { cards: "row" }), list("Doing", is("doing"))], {
          card: "card",
        }),
      );
      await show();
      expect(hub.docs.get("a")).toBeDefined();
      expect(hub.docs.get("c")).toBeUndefined();
    });
  });

  describe("a project's own board", () => {
    it("lays tickets into its lists, first match, the rest in Other with their state shown", async () => {
      setBoard(
        treeDoc([
          list("Linked", [[{ on: "sessions", not: "none" }]], { tone: "waiting" }),
          list("Todo", is("todo"), { tone: "info", wip: 1 }),
          list("Other", [[]], { hideEmpty: true }),
        ]),
      );
      await show();
      // a has a session: Linked takes it first; b is todo; c and d go to Other.
      expect(within(column("Linked")).getByText("Ticket a")).toBeTruthy();
      expect(within(column("Todo")).getByText("Ticket b")).toBeTruthy();
      const other = within(column("Other"));
      expect(other.getByText("Ticket c")).toBeTruthy();
      expect(other.getByText("Ticket d")).toBeTruthy();
      // A list that isn't one state shows each card's state.
      expect(other.getAllByText("Doing").length).toBeGreaterThan(0);
      expect(within(column("Todo")).getByText("1 of 1")).toBeTruthy();
    });

    it("explains at rest what a drop on a list does, or why it takes none", async () => {
      setBoard(
        treeDoc([list("Review", is("doing")), list("Open", [[{ on: "category", is: "open" }]])]),
      );
      await show();
      const header = (name: string) => column(name).querySelector("[title]")!.getAttribute("title");
      expect(header("Open")).toMatch(/only on a list whose rule allows one state/);
      expect(header("Review")).toBe("Drop a card here to set its state to Doing.");
    });

    it("draws compact cards when the board asks", async () => {
      setBoard(treeDoc([list("All", [[]])], { density: "compact" }));
      await show();
      const card = await screen.findByRole("button", { name: /^T-1\b/ });
      expect(card.className).toMatch(/\bpy-2\b/);
    });
  });
});
