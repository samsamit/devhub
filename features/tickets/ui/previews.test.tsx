// @vitest-environment happy-dom
// Tickets' previews in Settings: the draft card drawn on the project's own
// tickets (or an example ticket when it has none), and the draft page's
// sections for a ticket picked in the preview, with what folds under More
// fields.

import type { CustomisationItem, HubEvent } from "@dev-hub/core/client";
import { pickOption } from "@dev-hub/core/ui/testing";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Ticket } from "../contract.ts";

const hub = vi.hoisted(() => ({ tickets: [] as Ticket[] }));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string) => {
      if (name === "hub.customisations") throw new Error("not in these tests");
      return {
        tickets: hub.tickets,
        projects: [{ id: "p1", name: "dev-hub", path: "/w/dev-hub", hidden: false }],
        sessions: [],
        rooms: [],
        features: [{ name: "tickets" }],
      };
    },
    listenToHub: (_l: { onEvent: (e: HubEvent) => void }) => () => {},
  };
});

const { customisationStore, fromItems } = await import("@dev-hub/core/client");
const { CardPreview, PagePreview, RowPreview } = await import("./previews.tsx");
const { BoardPreview } = await import("./board-preview.tsx");
const { ticketsStore } = await import("./data.ts");
const { layoutFromSlots } = await import("../layouts.ts");
const { structureFrom } = await import("../structure.ts");

const structure = {
  states: [
    { name: "todo", category: "open" },
    { name: "done", category: "done" },
  ],
  fields: [
    { name: "description", label: "Description", type: "markdown", options: "" },
    { name: "status", label: "Status", type: "choice", options: "ok, blocked" },
    { name: "owner", label: "Owner", type: "text", options: "" },
  ],
};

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
  updatedAt: `2026-11-0${number}`,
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

/** An old card or row document as the hub reads it (T-19): each test checks the upgrade draws as before. */
const up = (doc: { start: string[]; end: string[]; below: string[] }) => ({
  rows: layoutFromSlots(doc, structureFrom(structure)),
});

/** The saved documents, as `hub.customised` puts them in the store (no load then). */
const saved = {
  structure,
  card: up({ start: ["key"], end: [], below: ["state"] }),
  row: up({ start: ["key"], end: [], below: ["state"] }),
};

beforeEach(() => {
  act(() => {
    for (const [name, document] of Object.entries(saved)) {
      customisationStore.dispatch({
        type: "hub.customised",
        customisation: {
          project: "p1",
          feature: "tickets",
          name,
          document,
        } as unknown as CustomisationItem,
      });
    }
    customisationStore.flush();
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the card preview", () => {
  it("draws the draft on the project's latest tickets, not the saved card", async () => {
    setTickets(
      ticket("a", 1, { fields: { owner: "Ann" } }),
      ticket("b", 2, { fields: { owner: "Bo" } }),
    );
    render(
      <CardPreview
        project="p1"
        document={up({ start: ["key"], end: [], below: ["field.owner"] })}
      />,
    );
    expect((await screen.findAllByText("Ann"))[0]).toBeTruthy();
    expect(screen.getAllByText("Bo")[0]).toBeTruthy();
    expect(screen.getAllByText("T-2")[0]).toBeTruthy();
    // The saved card's state isn't in the draft.
    expect(screen.queryByText("Todo")).toBeNull();
    expect(screen.getByText(/2 latest tickets, as the board shows them/)).toBeTruthy();
  });

  it("draws an example ticket while the project has none", async () => {
    setTickets();
    render(
      <CardPreview project="p1" document={up({ start: ["key"], end: [], below: ["state"] })} />,
    );
    expect(await screen.findByText("An example ticket")).toBeTruthy();
    expect(screen.getAllByText("T-1")[0]).toBeTruthy();
    expect(screen.getAllByText("Todo")[0]).toBeTruthy();
  });
});

describe("the row preview", () => {
  it("draws the draft row on the project's latest tickets at the sidebar's width", async () => {
    setTickets(ticket("a", 1, { fields: { status: "blocked", owner: "Ann" } }));
    render(
      <RowPreview
        project="p1"
        document={up({ start: ["key"], end: ["field.status"], below: ["field.owner"] })}
      />,
    );
    expect(await screen.findByText(/latest ticket, as the sidebar shows it/)).toBeTruthy();
    const row = screen.getByRole("list").querySelector("li")!;
    const end = row.querySelector<HTMLElement>("[data-slot=item-actions]")!;
    expect(within(end).getByText("blocked")).toBeTruthy();
    const meta = row.querySelector<HTMLElement>("[data-slot=item-description]")!;
    expect(within(meta).getByText("Ann")).toBeTruthy();
    // The saved row's state isn't in the draft.
    expect(within(meta).queryByText("Todo")).toBeNull();
  });
});

describe("the row preview while the project hasn't set its row", () => {
  /** The row unset, its default in force; the card customised. */
  function unsetRow() {
    act(() => {
      for (const [name, document, set] of [
        ["card", up({ start: ["key"], end: ["field.status"], below: ["state"] }), true],
        ["row", rowDefault, false],
      ] as const) {
        customisationStore.dispatch({
          type: "hub.customised",
          customisation: {
            project: "p1",
            feature: "tickets",
            name,
            document,
            set,
          } as unknown as CustomisationItem,
        });
      }
      customisationStore.flush();
    });
  }
  const rowDefault = up({ start: ["key"], end: [], below: ["state", "sessions"] });

  it("draws what the sidebar shows: the card's parts, its end ones on the meta line", async () => {
    setTickets(ticket("a", 1, { fields: { status: "blocked" } }));
    unsetRow();
    render(<RowPreview project="p1" document={rowDefault} />);
    expect(await screen.findByText(/follows the ticket card/)).toBeTruthy();
    const meta = screen
      .getByRole("list")
      .querySelector<HTMLElement>("[data-slot=item-description]")!;
    expect(within(meta).getByText("blocked")).toBeTruthy();
  });

  it("draws the draft once it is edited", async () => {
    setTickets(ticket("a", 1, { fields: { status: "blocked", owner: "Ann" } }));
    unsetRow();
    render(
      <RowPreview
        project="p1"
        document={up({ start: ["key"], end: [], below: ["field.owner"] })}
      />,
    );
    const meta = (await screen.findByRole("list")).querySelector<HTMLElement>(
      "[data-slot=item-description]",
    )!;
    expect(within(meta).getByText("Ann")).toBeTruthy();
    expect(within(meta).queryByText("blocked")).toBeNull();
    expect(screen.queryByText(/follows the ticket card/)).toBeNull();
  });
});

describe("the page preview", () => {
  it("lists the draft's sections for the ticket picked, and the fields that fold", async () => {
    setTickets(
      ticket("a", 1, { fields: { status: "ok" } }),
      ticket("b", 2, { fields: { status: "blocked" } }),
    );
    const document = {
      sections: [
        { part: "field.owner", when: [{ on: "field.status", is: "blocked" }] },
        "sessions",
      ],
    };
    render(<PagePreview project="p1" document={document} />);
    // The latest ticket first: T-2 is blocked, so Owner shows as a section.
    const outline = () =>
      within(screen.getByRole("list", { name: /The page of/ }))
        .getAllByRole("listitem")
        .map((li) => li.textContent);
    await waitFor(() =>
      expect(outline()).toEqual([
        "T-2 Ticket b",
        "Owner",
        "Sessions",
        "More fields (2): Description, Status",
      ]),
    );
    pickOption("Preview with ticket", "T-1 Ticket a");
    await waitFor(() =>
      expect(outline()).toEqual([
        "T-1 Ticket a",
        "Sessions",
        "More fields (3): Description, Status, Owner",
      ]),
    );
  });
});

describe("the board preview (T-51)", () => {
  it("draws the draft board on the project's tickets, with its notes and where cards drop", async () => {
    setTickets(
      ticket("a", 1, { fields: { status: "blocked" } }),
      ticket("b", 2),
      ticket("c", 3, { state: "done", category: "done" }),
    );
    const col = (name: string, when: unknown[], extra = {}) => ({
      name,
      direction: "column",
      tone: "",
      hideEmpty: false,
      collapse: "never",
      when,
      each: "",
      then: "",
      sort: "inherit",
      desc: false,
      wip: 0,
      cards: "board",
      ...extra,
    });
    const draft = {
      direction: "row",
      containers: [
        col("Open", [[{ on: "category", is: "open" }]], { tone: "info", wip: 1 }),
        col("Blocked", [[{ on: "field.status", is: "blocked" }]]),
        col("Done", [[{ on: "state", is: "done" }]]),
      ],
      sort: [],
      density: "comfortable",
      card: "card",
    };
    render(<BoardPreview project="p1" document={draft} />);
    await waitFor(() => expect(screen.getByText("Open")).toBeTruthy());
    expect(screen.getByText("2/1 over")).toBeTruthy();
    expect(screen.getByText("Blocked gets no ticket: Open takes them first.")).toBeTruthy();
    expect(screen.getByText(/A card dropped on Done takes that list's state/)).toBeTruthy();
    expect(screen.getByText("Ticket c")).toBeTruthy();
  });

  it("draws a tree as nested boxes, a dashed one for a container with no name, and the notes", async () => {
    setTickets(ticket("a", 1), ticket("b", 2), ticket("c", 3), ticket("d", 4), ticket("e", 5));
    const list = (name: string, when: unknown[], extra = {}) => ({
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
    const draft = {
      direction: "row",
      containers: [
        {
          name: "Work",
          direction: "column",
          tone: "info",
          hideEmpty: false,
          collapse: "open",
          children: [list("Todo", [[{ on: "state", is: "todo" }]], { wip: 3 }), list("", [[]])],
        },
        list("Never", [[{ on: "state", is: "gone" }]]),
        list("Nothing", []),
      ],
      sort: [],
      density: "comfortable",
      card: "card",
    };
    render(<BoardPreview project="p1" document={draft} />);
    const work = (await screen.findByText("Work")).closest("div.rounded-md") as HTMLElement;
    // Up to three tickets a list, then how many more.
    expect(within(work).getByText("Todo")).toBeTruthy();
    expect(within(work).getAllByText("Ticket a")).toHaveLength(1);
    expect(within(work).getByText("+2 more")).toBeTruthy();
    expect(within(work).getByText("5/3 over")).toBeTruthy();
    expect(work.querySelector(".border-dashed")).toBeTruthy();
    expect(screen.getByText("Nothing has no rule, so it takes no ticket.")).toBeTruthy();
    expect(screen.getByText(/Side by side: the board scrolls sideways only/)).toBeTruthy();
    expect(screen.getByText(/A card dropped on Todo takes that list's state/)).toBeTruthy();
  });

  it("picks a node both ways: a click on a box says its path, and the picked path is outlined", async () => {
    setTickets(ticket("a", 1));
    const list = (name: string, extra = {}) => ({
      name,
      direction: "column",
      tone: "",
      hideEmpty: false,
      collapse: "open",
      when: [[{ on: "state", is: "todo" }]],
      each: "",
      then: "",
      sort: "inherit",
      desc: false,
      wip: 0,
      cards: "board",
      ...extra,
    });
    const draft = {
      direction: "row",
      containers: [
        list("First"),
        {
          name: "Work",
          direction: "column",
          tone: "",
          hideEmpty: false,
          collapse: "open",
          children: [list("Inner")],
        },
      ],
      sort: [],
      density: "comfortable",
      card: "card",
    };
    const picks: (readonly number[] | null)[] = [];
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
    const { rerender } = render(
      <BoardPreview project="p1" document={draft} onSelect={(path) => picks.push(path)} />,
    );
    fireEvent.click(await screen.findByText("Inner"));
    fireEvent.click(screen.getByText("First"));
    // The innermost box takes the click; Work's own is not picked with it.
    expect(picks).toEqual([[1, 0], [0]]);
    const picked = (name: string) =>
      screen.getByText(name).closest("[role=presentation]")!.hasAttribute("data-selected");
    expect(picked("Inner")).toBe(false);
    rerender(
      <BoardPreview
        project="p1"
        document={draft}
        selected={[1, 0]}
        onSelect={(path) => picks.push(path)}
      />,
    );
    expect(picked("Inner")).toBe(true);
    expect(picked("First")).toBe(false);
    // The picked box is brought into view in a preview that scrolls.
    expect(scrolled).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
  });

  it("draws a box at the top only, folded and empty lists as the board does, and names a few drop targets", async () => {
    setTickets(ticket("a", 1), ticket("b", 2, { state: "done", category: "done" }));
    const list = (name: string, when: unknown[], extra = {}) => ({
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
    const draft = {
      direction: "row",
      containers: [
        {
          name: "Work",
          direction: "row",
          tone: "",
          hideEmpty: false,
          collapse: "open",
          children: [
            list("Todo", [[{ on: "state", is: "todo" }]]),
            list("Closed", [[{ on: "state", is: "done" }]], { collapse: "closed" }),
            list("Empty", [[{ on: "state", is: "nothing" }]]),
          ],
        },
        list("P", [[{ on: "state", is: "todo" }]]),
        list("Q", [[{ on: "state", is: "todo" }]]),
        list("R", [[{ on: "state", is: "todo" }]]),
        list("S", [[{ on: "state", is: "todo" }]]),
      ],
      sort: [],
      density: "comfortable",
      card: "card",
    };
    render(<BoardPreview project="p1" document={draft} />);
    const work = (await screen.findByText("Work")).closest("div.rounded-md") as HTMLElement;
    expect(work.className).toMatch(/bg-background/);
    // Deeper: a left border and a muted header, no box of its own.
    const todo = within(work).getByText("Todo").closest("div.border-s-2") as HTMLElement;
    expect(todo.className).not.toMatch(/bg-background/);
    expect(within(work).getByText("Todo").className).toMatch(/text-muted-foreground/);
    // A closed or empty stacked list in a row is a strip: no tickets drawn in it.
    const strip = within(work).getByTitle("Closed: 1");
    expect(strip.className).toMatch(/\bw-6\b/);
    expect(within(work).getByTitle("Empty: 0")).toBeTruthy();
    expect(within(work).queryByText("Ticket b")).toBeNull();
    // Drop targets: a few by name, then how many more, none twice.
    expect(
      screen.getByText(/A card dropped on Todo, Closed, P and 3 more takes that list's state/),
    ).toBeTruthy();
  });
});
