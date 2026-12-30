// @vitest-environment happy-dom
// The one ticket renderer (T-19, docs/specs/ticket-layouts.md 3): each item's
// element and options, rows and their conditions, the title anywhere, and an
// element its part no longer allows.

import type { CustomisationItem, LayoutItem, LayoutRow } from "@dev-hub/core/client";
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

const { customisationStore, fromItems, setBadges } = await import("@dev-hub/core/client");
const { TicketLayout, Part, drawn } = await import("./layout.tsx");
const { summariesStore, ticketsStore } = await import("./data.ts");
const { structureFrom } = await import("../structure.ts");

const structureDoc = {
  states: [
    { name: "todo", category: "open" },
    { name: "done", category: "done" },
  ],
  fields: [
    { name: "size", label: "Size", type: "choice", options: "small, large" },
    { name: "owner", label: "Owner", type: "text", options: "" },
    { name: "pr", label: "PR", type: "link", options: "" },
  ],
};
const structure = structureFrom(structureDoc);

const t: Ticket = {
  id: "a",
  projectId: "p1",
  number: 3,
  key: "T-3",
  title: "Make the board fluid",
  state: "todo",
  category: "open",
  stateKnown: true,
  createdAt: "",
  updatedAt: "",
  sessionIds: ["s1"],
  roomIds: [],
  commentCount: 0,
  source: null,
  fields: { size: "large", owner: "Ana", pr: "https://example.test/pr/1" },
};

beforeEach(() => {
  act(() => {
    customisationStore.dispatch({
      type: "hub.customised",
      customisation: {
        project: "p1",
        feature: "tickets",
        name: "structure",
        document: structureDoc,
        set: true,
      } as unknown as CustomisationItem,
    });
    customisationStore.flush();
    ticketsStore.reset(fromItems([t], (x) => x.id));
    summariesStore.reset(
      fromItems([{ id: "a", total: 1, urgent: "waiting", count: 1 }], (s) => s.id),
    );
  });
});
afterEach(cleanup);

const title: LayoutItem = { part: "title", element: "text" };
const draw = (item: LayoutItem) =>
  render(<Part item={item} ticket={t} structure={structure} />).container
    .firstElementChild as HTMLElement;

describe("an item's element and options", () => {
  it("draws text in its size, weight, tone and mono", () => {
    const el = draw({
      part: "field.owner",
      element: "text",
      size: "base",
      weight: "semibold",
      tone: "info",
      mono: true,
    });
    expect(el.textContent).toBe("Ana");
    for (const c of ["text-base", "font-semibold", "text-status-info", "font-mono"])
      expect(el.className).toContain(c);
  });

  it("draws a badge soft or outlined, neutral when its tone is auto", () => {
    expect(draw({ part: "state", element: "badge" }).className).toContain("bg-status-neutral-soft");
    cleanup();
    const outline = draw({ part: "state", element: "badge", style: "outline", tone: "warning" });
    expect(outline.className).toContain("border");
    expect(outline.className).toContain("text-status-warning");
    expect(outline.className).not.toContain("bg-status-warning-soft");
  });

  it("draws a chip as a dot and its words, a dot alone with its words for screen readers", () => {
    const chip = draw({ part: "field.size", element: "chip", tone: "success", label: true });
    expect(chip.textContent).toBe("Size: large");
    expect(chip.querySelector(".rounded-full")!.className).toContain("text-status-success");
    cleanup();
    const dot = draw({ part: "field.size", element: "dot", tone: "danger" });
    expect(dot.getAttribute("role")).toBe("img");
    expect(dot.getAttribute("aria-label")).toBe("Size: large");
    expect(dot.className).toContain("text-status-danger");
  });

  it("draws sessions by its status: an icon and words, a dot, a chip, a badge in the status's tone", () => {
    const icon = draw({ part: "sessions", element: "icon", weight: "medium" });
    expect(icon.textContent).toBe("Needs you");
    expect(icon.className).toContain("text-status-waiting");
    expect(icon.querySelector("svg")).toBeTruthy();
    cleanup();
    expect(draw({ part: "sessions", element: "dot" }).getAttribute("aria-label")).toBe("Needs you");
    cleanup();
    expect(draw({ part: "sessions", element: "badge" }).className).toContain(
      "bg-status-waiting-soft",
    );
  });

  it("draws unread sessions as an icon by the dot alone, named for screen readers (T-113)", () => {
    act(() =>
      summariesStore.reset(
        fromItems([{ id: "a", total: 1, urgent: null, count: 0, unread: 2 }], (s) => s.id),
      ),
    );
    const icon = draw({ part: "sessions", element: "icon", weight: "medium" });
    expect(icon.textContent).toBe("");
    expect(icon.getAttribute("title")).toBe("2 unread");
    expect(icon.querySelector(".rounded-full")!.className).toContain("text-status-info");
    cleanup();
    // Asked for in words, it keeps them.
    expect(draw({ part: "sessions", element: "text" }).textContent).toBe("2 unread");
  });

  it("draws a web link by its field's name, and by its value with label", () => {
    const link = draw({ part: "field.pr", element: "link" });
    expect(link.textContent).toBe("PR");
    expect(link.getAttribute("aria-label")).toBe("PR: https://example.test/pr/1");
    cleanup();
    expect(draw({ part: "field.pr", element: "link", label: true }).textContent).toBe(
      "PR: https://example.test/pr/1",
    );
  });

  it("draws a web link as an icon alone, named by its field, and with its name after it with label", () => {
    const icon = draw({ part: "field.pr", element: "icon", tone: "muted" });
    expect(icon.textContent).toBe("");
    expect(icon.getAttribute("aria-label")).toBe("PR");
    expect(icon.getAttribute("title")).toBe("https://example.test/pr/1");
    expect(icon.className).toContain("text-muted-foreground");
    expect(icon.querySelector("svg")).toBeTruthy();
    cleanup();
    expect(draw({ part: "field.pr", element: "icon", label: true }).textContent).toBe("PR");
    cleanup();
    // A value that isn't a web address stays text beside the field's icon.
    const plain = render(
      <Part
        item={{ part: "field.pr", element: "icon" }}
        ticket={{ ...t, fields: { ...t.fields, pr: "see #12" } }}
        structure={structure}
      />,
    ).container.firstElementChild as HTMLElement;
    expect(plain.textContent).toBe("see #12");
    expect(plain.getAttribute("aria-label")).toBeNull();
  });

  it("draws the key as a link to its source in the key's own look, and as text on a local ticket", () => {
    const synced: Ticket = {
      ...t,
      key: "ENG-90",
      source: {
        feature: "linear",
        label: "Linear",
        key: "ENG-90",
        url: "https://linear.app/acme/issue/ENG-90",
        live: true,
        note: null,
        details: [],
        owns: { fields: [], comments: false },
        writes: [],
        agents: false,
      },
    };
    const item: LayoutItem = { part: "key", element: "link", mono: true, tone: "muted" };
    const link = render(<Part item={item} ticket={synced} structure={structure} />).container
      .firstElementChild as HTMLElement;
    expect(link.textContent).toBe("ENG-90");
    expect(link.getAttribute("title")).toBe("https://linear.app/acme/issue/ENG-90");
    expect(link.getAttribute("aria-label")).toBe("ENG-90 in Linear");
    for (const c of ["font-mono", "text-muted-foreground", "hover:underline"])
      expect(link.className).toContain(c);
    cleanup();
    const local = draw(item);
    expect(local.textContent).toBe("T-3");
    expect(local.className).toContain("font-mono");
    expect(local.className).not.toContain("hover:underline");
  });

  it("opens a link in a new tab without opening the ticket", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const onClick = vi.fn();
    render(
      <TicketLayout
        ticket={t}
        doc={{
          rows: [{ left: [title], center: [], right: [{ part: "field.pr", element: "icon" }] }],
        }}
        place="row"
        onClick={onClick}
        data-testid="t"
      />,
    );
    const icon = screen
      .getByTestId("t")
      .querySelector<HTMLElement>("[data-slot=item-title] [aria-label=PR]")!;
    act(() => icon.click());
    expect(open).toHaveBeenCalledWith("https://example.test/pr/1", "_blank", "noopener,noreferrer");
    expect(onClick).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it("draws an element its part no longer allows as the part's first, without its options", () => {
    expect(
      drawn({ part: "field.owner", element: "dot", tone: "info", size: "sm" }, structure),
    ).toEqual({
      part: "field.owner",
      element: "text",
      tone: "info",
      size: "sm",
    });
    expect(
      drawn({ part: "field.pr", element: "chip", weight: "medium", priority: "low" }, structure),
    ).toEqual({
      part: "field.pr",
      element: "link",
      weight: "medium",
      priority: "low",
    });
  });
});

describe("a layout's rows", () => {
  const layout = (rows: LayoutRow[], place: "card" | "row" = "row") =>
    render(<TicketLayout ticket={t} doc={{ rows }} place={place} data-testid="t" />);
  const lines = () => [...screen.getByTestId("t").querySelectorAll<HTMLElement>("[data-fit=meta]")];

  it("puts the title anywhere: a row above it sits above, its right items end its line", () => {
    layout([
      { left: [{ part: "state", element: "text" }], center: [], right: [] },
      { left: [], center: [], right: [title, { part: "key", element: "text" }] },
    ]);
    const root = screen.getByTestId("t");
    const content = root.querySelector("[data-slot=item-content]")!;
    expect(content.firstElementChild!.getAttribute("data-slot")).toBe("item-description");
    expect(within(lines()[0]!).getByText("Todo")).toBeTruthy();
    const trail = root.querySelector<HTMLElement>("[data-slot=item-title] > [data-trail]")!;
    expect(trail.textContent).toBe("T-3");
    expect(trail.className).toContain("ms-auto");
  });

  it("keeps the title's right items on its line, not a column beside every row (T-113)", () => {
    layout([
      { left: [{ part: "key", element: "text" }], center: [], right: [] },
      { left: [title], center: [], right: [{ part: "sessions", element: "icon" }] },
      {
        left: [{ part: "state", element: "text" }],
        center: [],
        right: [{ part: "field.size", element: "text" }],
      },
    ]);
    const root = screen.getByTestId("t");
    // No trail column: the rows above and below the title take the layout's whole width.
    expect(root.querySelector("[data-slot=item-actions]")).toBeNull();
    const trail = root.querySelector<HTMLElement>("[data-slot=item-title] > [data-trail]")!;
    expect(trail.textContent).toBe("Needs you");
    expect(trail.className).toContain("ms-auto");
    expect(within(lines()[1]!).getByText("large").closest(".ms-auto")).toBeTruthy();
  });

  it("aligns a line's slots: center in the middle, right at its end", () => {
    layout([
      { left: [title], center: [], right: [] },
      {
        left: [{ part: "state", element: "text" }],
        center: [{ part: "field.owner", element: "text" }],
        right: [{ part: "field.size", element: "text" }],
      },
    ]);
    const groups = [...lines()[0]!.children] as HTMLElement[];
    expect(groups.map((g) => g.textContent)).toEqual(["Todo", "Ana", "large"]);
    expect(groups[1]!.className).toContain("mx-auto");
    expect(groups[2]!.className).toContain("ms-auto");
  });

  it("leaves out a row whose condition doesn't hold", () => {
    layout([
      { left: [title], center: [], right: [] },
      {
        left: [{ part: "field.owner", element: "text" }],
        center: [],
        right: [],
        when: [{ on: "state", is: "done" }],
      },
    ]);
    expect(lines()).toHaveLength(0);
  });

  it("keeps an unseen description under a lone title, which levels the lead column with it", () => {
    layout([{ left: [{ part: "key", element: "text" }, title], center: [], right: [] }]);
    const content = screen.getByTestId("t").querySelector("[data-slot=item-content]")!;
    const description = content.querySelector("[data-slot=item-description]")!;
    expect(description.textContent).toBe("");
    expect(description.className).toContain("hidden");
  });

  it("gives the title its lines, and a card no lead column while it would be empty", () => {
    layout([{ left: [{ ...title, lines: 1 }], center: [], right: [] }], "card");
    const root = screen.getByTestId("t");
    expect(within(root).getByText("Make the board fluid").className).toContain("truncate");
    expect(root.querySelector("[data-slot=item-media]")).toBeNull();
  });
});

describe("a part another feature draws (T-24)", () => {
  const offer = (name: "card" | "row", parts: string[]) =>
    act(() => {
      customisationStore.dispatch({
        type: "hub.customised",
        customisation: {
          project: "p1",
          feature: "tickets",
          name,
          document: { rows: [] },
          set: false,
          parts: ["title", "key", "state", "sessions", ...parts],
          partTypes: Object.fromEntries(parts.map((p) => [p, "drawn"])),
        } as unknown as CustomisationItem,
      });
      customisationStore.flush();
    });
  const Fake = (p: { id: string; form: string; size: string; tone: string }) =>
    p.form === "words" ? (
      <>PR #7 open</>
    ) : (
      <span data-testid="drawn">{`${p.id} ${p.form} ${p.size} ${p.tone}`}</span>
    );
  beforeEach(() => setBadges(new Map([["tickets.part:gh.pr", [Fake as never]]])));
  afterEach(() => setBadges(new Map()));
  const rows = (item: LayoutItem): LayoutRow[] => [
    { left: [title], center: [], right: [] },
    { left: [item], center: [], right: [] },
  ];

  it("draws it through its outlet with the ticket, the form, the size and the tone", () => {
    offer("row", ["gh.pr"]);
    render(
      <TicketLayout
        ticket={t}
        doc={{ rows: rows({ part: "gh.pr", element: "chip", tone: "info" }) }}
        place="row"
      />,
    );
    // Once on the line, and twice in the measuring copy (full and compact).
    const drawnParts = screen.getAllByTestId("drawn").map((e) => e.textContent);
    expect(drawnParts).toContain("a full xs info");
    expect(drawnParts).toContain("a compact xs info");
  });

  it("puts what it says in the tooltip and the screen readers' text, even when it is hidden", () => {
    offer("row", ["gh.pr"]);
    render(
      <TicketLayout
        ticket={t}
        doc={{ rows: rows({ part: "gh.pr", element: "chip" }) }}
        place="row"
        data-testid="t"
      />,
    );
    const root = screen.getByTestId("t");
    expect(root.title.split("\n")[1]).toBe("PR #7 open");
    const said = [...root.querySelectorAll(".sr-only")].map((e) => e.textContent).join("");
    expect(said).toContain(", PR #7 open");
  });

  it("draws nothing for it where the place doesn't offer it (its feature stopped)", () => {
    offer("card", ["gh.pr"]);
    offer("row", []);
    render(
      <TicketLayout
        ticket={t}
        doc={{ rows: rows({ part: "gh.pr", element: "chip" }) }}
        place="row"
      />,
    );
    expect(screen.queryAllByTestId("drawn")).toHaveLength(0);
  });

  it("keeps the element it was placed with: a drawn part isn't read as a field", () => {
    expect(drawn({ part: "gh.pr", element: "chip", size: "sm" }, structure)).toEqual({
      part: "gh.pr",
      element: "chip",
      size: "sm",
    });
  });
});
