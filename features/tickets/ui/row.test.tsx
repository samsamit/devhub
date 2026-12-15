// @vitest-environment happy-dom
// The sidebar's ticket row (T-12): the project's `tickets/row` document, or
// its card's while none is set; the title on up to two lines, start and end
// beside it, one meta line under it; parts shrinking to compact forms and then
// hiding from the end as the row narrows; and every part reachable in the
// tooltip and for screen readers.

import type { CustomisationItem } from "@dev-hub/core/client";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Ticket } from "../contract.ts";

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string) => {
      if (name === "hub.customisations") throw new Error("not in these tests");
      return { tickets: [], projects: [], sessions: [], rooms: [], features: [] };
    },
    listenToHub: () => () => {},
  };
});

const { customisationStore, fromItems } = await import("@dev-hub/core/client");
const { SidebarTicket } = await import("./row.tsx");
const { Part, TicketCard } = await import("./card.tsx");
const { layoutFromSlots } = await import("../layouts.ts");
const { summariesStore, ticketsStore } = await import("./data.ts");
const { structureFrom } = await import("../structure.ts");

const structureDoc = {
  states: [
    { name: "todo", category: "open" },
    { name: "building", category: "open" },
    { name: "done", category: "done" },
  ],
  fields: [
    { name: "description", label: "Description", type: "markdown", options: "" },
    { name: "size", label: "Size", type: "choice", options: "small, large" },
    { name: "owner", label: "Owner", type: "text", options: "" },
  ],
};

type Added = { feature: string; list: string; record: Record<string, string> };
/** The structure last put in force, with what features add: an old card document is upgraded against it. */
let inForce = structureFrom(structureDoc);

/**
 * Puts a document in force for p1, as `hub.customised` would; `set` as
 * hub.customisations says. An old card or row document (`start`, `end`,
 * `below`) goes in upgraded, as the hub reads it (T-19): each test here then
 * checks that the upgrade draws as T-12 did.
 */
function customise(name: string, doc: object, set = true, extra: { added?: Added[] } = {}) {
  if (name === "structure") inForce = structureFrom(doc, extra.added ?? []);
  const document = "below" in doc ? { rows: layoutFromSlots(doc, inForce) } : doc;
  act(() => {
    const customisation = { project: "p1", feature: "tickets", name, document, set, ...extra };
    customisationStore.dispatch({
      type: "hub.customised",
      customisation: customisation as unknown as CustomisationItem,
    });
    customisationStore.flush();
  });
}

const ticket = (extra: Partial<Ticket> = {}): Ticket => ({
  id: "a",
  projectId: "p1",
  number: 12,
  key: "T-12",
  title: "A long ticket title that runs on",
  state: "building",
  category: "open",
  stateKnown: true,
  createdAt: "",
  updatedAt: "",
  sessionIds: ["s1"],
  roomIds: [],
  commentCount: 0,
  source: null,
  fields: { size: "large", owner: "Ana" },
  ...extra,
});

function setUp(t: Ticket) {
  act(() => {
    ticketsStore.reset(fromItems([t], (x) => x.id));
    summariesStore.reset(
      fromItems([{ id: t.id, total: 1, urgent: "running", count: 1 }], (s) => s.id),
    );
  });
}

const row = () => screen.getByTestId("row");
const meta = () => row().querySelector<HTMLElement>("[data-slot=item-description]")!;
const besideEnd = () => row().querySelector<HTMLElement>("[data-slot=item-actions]");

// Layout, as happy-dom has none: a measured part is 7px a character, its
// compact form at most 42px (a dot 8px), and the row and its meta line are as
// wide as `widths` says.
const widths = { row: 0, meta: 0 };
let observers: (() => void)[] = [];

beforeEach(() => {
  widths.row = 0;
  widths.meta = 0;
  observers = [];
  // Every document the row reads is held, so none loads from a hub.
  customise("structure", structureDoc);
  customise("card", { start: ["key"], end: [], below: ["state", "sessions"] }, false);
  customise("row", { start: ["key"], end: [], below: ["state", "sessions"] }, false);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
        observers.push(() => this.cb());
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    const full = (this.textContent ?? "").length * 7;
    if (this.dataset.measure === "compact") return Math.min(full, 42) || 8;
    return this.dataset.measure === "full" ? full : 0;
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.dataset.fit === "row") return widths.row;
    if (this.dataset.fit === "meta") return this.closest(".hidden") ? 0 : widths.meta;
    return 0;
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  act(() => customisationStore.reset(fromItems([], () => "")));
});

/** Resizes the row and its meta line, as the panel's drag would. */
function resize(row: number, metaLine: number) {
  widths.row = row;
  widths.meta = metaLine;
  act(() => observers.forEach((o) => o()));
}

describe("the sidebar's ticket row", () => {
  it("follows the project's card while no row is set: its end entries go on the meta line", () => {
    customise("card", { start: ["key"], end: ["field.size"], below: ["state"] });
    customise("row", { start: ["key"], end: [], below: ["state", "sessions"] }, false);
    setUp(ticket());
    render(<SidebarTicket ticket={ticketsStore.getState().items.get("a")!} data-testid="row" />);
    expect(within(meta()).getByText("Building")).toBeTruthy();
    expect(within(meta()).getByText("large")).toBeTruthy();
    // The card says nothing of sessions, so neither does the row.
    expect(within(meta()).queryByText("Running")).toBeNull();
    expect(besideEnd()).toBeNull();
  });

  it("draws its own document once set: end beside the title, below on the meta line", () => {
    customise("card", { start: ["key"], end: [], below: ["state"] });
    customise("row", {
      start: ["key"],
      end: [{ part: "field.size", when: [{ on: "field.size", is: "large" }], tone: "warning" }],
      below: ["sessions", "field.owner"],
    });
    setUp(ticket());
    render(<SidebarTicket ticket={ticketsStore.getState().items.get("a")!} data-testid="row" />);
    expect(within(besideEnd()!).getByText("large").className).toContain("text-status-warning");
    expect(within(meta()).getByText("Running")).toBeTruthy();
    expect(within(meta()).getByText("Ana")).toBeTruthy();
    expect(within(meta()).queryByText("Building")).toBeNull();
    const start = row().querySelector<HTMLElement>("[data-slot=item-media]")!;
    expect(within(start).getByText("T-12")).toBeTruthy();
  });

  it("gives the title two lines and keeps the meta line to one", () => {
    setUp(ticket());
    render(<SidebarTicket ticket={ticketsStore.getState().items.get("a")!} data-testid="row" />);
    expect(within(row()).getByText("A long ticket title that runs on").className).toContain(
      "line-clamp-2",
    );
    const line = meta().querySelector<HTMLElement>("[data-fit=meta]")!;
    expect(line.className).toContain("overflow-hidden");
    expect(line.className).not.toContain("flex-wrap");
  });

  it("shrinks parts from the end, then hides them, as the row narrows", () => {
    customise("row", { start: ["key"], end: [], below: ["state", "sessions", "field.owner"] });
    setUp(ticket());
    render(<SidebarTicket ticket={ticketsStore.getState().items.get("a")!} data-testid="row" />);
    const visible = () => meta().querySelector<HTMLElement>("[data-fit=meta]")!;
    // Wide: Building (56) + Running (49) + Ana (21) + gaps: everything in full.
    resize(400, 300);
    expect(within(visible()).getByText("Building")).toBeTruthy();
    expect(within(visible()).getByText("Running")).toBeTruthy();
    expect(within(visible()).getByText("Ana")).toBeTruthy();
    // Narrower: the sessions part becomes a dot before anything hides.
    resize(400, 120);
    expect(within(visible()).queryByText("Running")).toBeNull();
    // The visible parts are drawn for the eye (aria-hidden); the row's text says them in full.
    expect(visible().querySelector("[role=img][aria-label=Running]")).toBeTruthy();
    expect(within(visible()).getByText("Ana")).toBeTruthy();
    // Narrowest: the owner, last, hides; the state stays (in its short form).
    resize(200, 70);
    expect(within(visible()).queryByText("Ana")).toBeNull();
    expect(within(visible()).getByText("Building")).toBeTruthy();
  });

  it("takes a card's line away while nothing on it draws, and shows what comes back at once", () => {
    const card = (below: string[]) => {
      customise("card", { start: ["key"], end: [], below });
      setUp(ticket());
      const summary = (urgent: string | null) =>
        act(() =>
          summariesStore.reset(
            fromItems([{ id: "a", total: 1, urgent, count: 1 } as never], () => "a"),
          ),
        );
      summary(null);
      render(<TicketCard ticket={ticketsStore.getState().items.get("a")!} data-testid="row" />);
      resize(400, 200);
      return summary;
    };
    const summary = card(["sessions"]);
    expect(meta().className).toContain("hidden");
    // The browser's observer reads the hidden line as 0 wide.
    resize(400, 200);
    summary("running");
    expect(meta().className).not.toContain("hidden");
    expect(within(meta()).getByText("Running")).toBeTruthy();
    cleanup();
    card(["state", "sessions"]);
    expect(meta().className).not.toContain("hidden");
  });

  it("gives the parts beside the title at most 40% of the row, end ones shrinking first", () => {
    customise("row", { start: ["key"], end: ["sessions"], below: ["state"] });
    setUp(ticket());
    render(<SidebarTicket ticket={ticketsStore.getState().items.get("a")!} data-testid="row" />);
    const start = () => row().querySelector<HTMLElement>("[data-slot=item-media]");
    // 400px: 40% of 388 is 155; T-12 (28) + Running (49) + a gap fit.
    resize(400, 200);
    expect(within(besideEnd()!).getByText("Running")).toBeTruthy();
    // 200px: 40% of 188 is 75; 28 + 8 + 49 = 85 doesn't, so the end's sessions become a dot.
    resize(200, 100);
    expect(within(besideEnd()!).queryByText("Running")).toBeNull();
    expect(besideEnd()!.querySelector("[role=img][aria-label=Running]")).toBeTruthy();
    expect(within(start()!).getByText("T-12")).toBeTruthy();
    // 120px: the title keeps 96px, leaving 12: both hide, and their boxes go with them.
    resize(120, 60);
    expect(start()).toBeNull();
    expect(besideEnd()).toBeNull();
  });

  it("fits as it narrows with a ref of its place's own (the board's drag handle)", () => {
    customise("row", { start: ["key"], end: [], below: ["state", "sessions", "field.owner"] });
    setUp(ticket());
    let node: HTMLElement | null = null;
    render(
      <SidebarTicket
        ref={(el: HTMLButtonElement | null) => void (node = el)}
        ticket={ticketsStore.getState().items.get("a")!}
        data-testid="row"
      />,
    );
    expect(node).toBe(row());
    resize(200, 70);
    expect(
      within(meta().querySelector<HTMLElement>("[data-fit=meta]")!).queryByText("Ana"),
    ).toBeNull();
  });

  it("leaves out a part beside the title that draws nothing", () => {
    customise("row", { start: ["key"], end: ["sessions"], below: ["state"] });
    setUp(ticket());
    act(() =>
      summariesStore.reset(fromItems([{ id: "a", total: 1, urgent: null, count: 0 }], (s) => s.id)),
    );
    render(<SidebarTicket ticket={ticketsStore.getState().items.get("a")!} data-testid="row" />);
    resize(400, 200);
    expect(besideEnd()).toBeNull();
  });

  it("keeps every part reachable: the tooltip and screen readers get the full row", () => {
    customise("row", { start: ["key"], end: [], below: ["state", "sessions", "field.owner"] });
    setUp(ticket());
    render(<SidebarTicket ticket={ticketsStore.getState().items.get("a")!} data-testid="row" />);
    resize(200, 10);
    expect(row().title).toContain("T-12 A long ticket title that runs on");
    expect(row().title).toContain("Building · Running · Owner: Ana");
    const said = [...row().querySelectorAll(".sr-only")].map((e) => e.textContent).join("");
    expect(said).toBe("T-12 , Building, Running, Owner: Ana");
  });
});

describe("fields a feature provides (provided-fields.md 3)", () => {
  const added = [
    { name: "pulls.pr", label: "PR", type: "link", options: "" },
    { name: "pulls.checks", label: "Checks", type: "choice", options: "passing, failing" },
  ].map((record) => ({ feature: "pulls", list: "fields", record }));

  it("draws them as any field, under their conditions and tones; gone with their feature", () => {
    customise("structure", structureDoc, false, { added });
    customise("card", {
      start: ["key"],
      end: [],
      below: [
        { part: "field.pulls.pr", when: [{ on: "field.pulls.pr", empty: false }] },
        {
          part: "field.pulls.checks",
          when: [{ on: "field.pulls.checks", is: "failing" }],
          tone: "danger",
        },
      ],
    });
    const fields = { "pulls.pr": "https://github.com/acme/api/pull/7", "pulls.checks": "failing" };
    setUp(ticket({ fields }));
    render(<SidebarTicket ticket={ticketsStore.getState().items.get("a")!} data-testid="row" />);
    expect(within(meta()).getByText("PR")).toBeTruthy();
    expect(within(meta()).getByText("failing").className).toContain("text-status-danger");
    // The provider stops: the structure loses the fields, and the row draws neither.
    customise("structure", structureDoc, false);
    // Its line held only them, so it goes too: what is left under the title is empty.
    expect(meta().textContent).toBe("");
    expect(row().textContent).not.toMatch(/PR|failing/);
  });
});

describe("a part's compact form", () => {
  const structure = structureFrom(structureDoc);
  const t = ticket();

  it("cuts the state to a short label, keeping its words in the tooltip", () => {
    setUp(t);
    render(
      <Part
        item={{ part: "state", element: "text" }}
        ticket={t}
        structure={structure}
        form="compact"
      />,
    );
    const state = screen.getByText("Building");
    expect(state.className).toContain("truncate");
    expect(state.className).toContain("max-w-12");
    expect(state.title).toBe("Building");
  });

  it("draws sessions as a dot with its label", () => {
    setUp(t);
    render(
      <Part
        item={{ part: "sessions", element: "icon" }}
        ticket={t}
        structure={structure}
        form="compact"
      />,
    );
    const dot = screen.getByRole("img", { name: "Running" });
    expect(dot.className).toContain("rounded-full");
    expect(dot.className).toContain("text-status-info");
  });

  it("draws a choice as a chip in its tone, with its field and value as label", () => {
    setUp(t);
    render(
      <Part
        item={{ part: "field.size", element: "badge", tone: "warning" }}
        ticket={t}
        structure={structure}
        form="compact"
      />,
    );
    const chip = screen.getByRole("img", { name: "Size: large" });
    expect(chip.textContent).toBe("L");
    expect(chip.className).toContain("text-status-warning");
  });

  it("leaves the key as it is", () => {
    render(
      <Part
        item={{ part: "key", element: "text" }}
        ticket={t}
        structure={structure}
        form="compact"
      />,
    );
    expect(screen.getByText("T-12")).toBeTruthy();
  });
});
