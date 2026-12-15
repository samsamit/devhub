// @vitest-environment happy-dom
// The tree editor of core's generic form (ADR 0017), on a test registration
// that is not the board: its outline (tree roles), the fields of the node
// picked, add (before a catch-all), nest, duplicate, remove, moves by menu
// and by keyboard drag, the limits with their reasons, announcements, problem
// marking, the narrow drill-in and the preview picking both ways.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  closeSettings,
  customisationStore,
  type CustomisationItem,
  type CustomisationPreviewProps,
} from "@dev-hub/core/client";
import * as features from "../features.ts";
import { registerFeatureUis } from "../features.ts";
import { CustomiseForm } from "./Customise.tsx";

afterEach(() => {
  cleanup();
  act(() => closeSettings({ discard: true }));
  registerFeatureUis([]);
  vi.unstubAllGlobals();
});

type N = Record<string, unknown>;
const list = (name: string, state = "todo", extra: N = {}): N => ({
  name,
  direction: "column",
  tone: "",
  when: [[{ on: "state", is: state }]],
  wip: 0,
  ...extra,
});
const rest = (name = "Other"): N => list(name, "todo", { when: [[]] });
const group = (name: string, children: N[], extra: N = {}): N => ({
  name,
  direction: "row",
  tone: "",
  collapse: "never",
  children,
  ...extra,
});

const parts = (project: string, nodes: N[], limits = { depth: 3, max: 8 }): CustomisationItem => ({
  feature: "demo",
  name: "parts",
  project,
  label: "Parts",
  description: "Parts in a tree.",
  schema: {
    parts: {
      kind: "tree",
      label: "Parts",
      key: "name",
      noun: "part",
      unnamed: "No header",
      lastTakesRest: true,
      ...limits,
      fields: {
        name: { kind: "text", label: "Name" },
        direction: {
          kind: "enum",
          label: "Lays out",
          values: ["row", "column"],
          valueLabels: { row: "Side by side", column: "Stacked" },
        },
        tone: { kind: "tone", label: "Colour" },
      },
      branch: { collapse: { kind: "enum", label: "Can collapse", values: ["never", "open"] } },
      leaf: {
        when: {
          kind: "rules",
          label: "Takes",
          always: "Every ticket that reaches it",
          never: "No tickets",
        },
        wip: {
          kind: "number",
          label: "WIP limit",
          min: 0,
          max: 99,
          disabledWhile: { field: "direction", is: ["row"], why: "Side by side has no limit." },
        },
      },
      outline: ["when", "wip", "direction"],
      add: [
        { label: "List", node: list("New list") },
        { label: "Group", node: group("New group", []) },
        { label: "Other (the rest)", node: rest() },
      ],
    },
  },
  document: { parts: nodes },
  default: { parts: [] },
  set: false,
  setAside: null,
  stale: [],
  parts: [],
  subjects: [{ name: "state", type: "enum", values: ["todo", "doing", "done"], label: "State" }],
  labels: {},
});

let seq = 0;
async function open(
  nodes: N[],
  limits?: { depth: number; max: number },
  extra: Record<string, unknown> = {},
) {
  const project = `t${++seq}`;
  const item = parts(project, nodes, limits);
  const saved: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const verb = url.split("/").pop()!;
      const body = JSON.parse((init?.body as string) ?? "{}") as { document?: unknown };
      if (verb === "hub.customise") {
        saved.push(body.document);
        const customisation = { ...item, document: body.document as N, set: true };
        act(() => {
          customisationStore.dispatch({ type: "hub.customised", customisation });
          customisationStore.flush();
        });
        return Response.json({ ok: true, output: { customisation } });
      }
      if (verb in extra) return Response.json({ ok: true, output: extra[verb] });
      if (verb === "hub.customisations")
        return Response.json({ ok: true, output: { customisations: [item] } });
      return Response.json({ ok: false, error: `no verb "${verb}"` }, { status: 404 });
    }),
  );
  if ("demo.presets" in extra) item.presets = "demo.presets";
  render(<CustomiseForm project={project} feature="demo" name="parts" />);
  await screen.findByRole("region", { name: "Parts" });
  await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toBeTruthy());
  return { saved, item };
}

const lines = () => screen.getAllByRole("treeitem");
const line = (name: string) => screen.getByRole("treeitem", { name });
const names = () => lines().map((l) => l.getAttribute("aria-label"));
const pick = (name: string) => fireEvent.click(within(line(name)).getAllByText(name)[0]!);
const act1 = (line_: string) =>
  fireEvent.keyDown(screen.getByRole("button", { name: `Actions for ${line_}` }), { key: "Enter" });
const doIt = (on: string, item: RegExp | string) => {
  act1(on);
  fireEvent.click(screen.getByRole("menuitem", { name: item }));
};
/** What the editor last announced politely (the drag library has its own live region). */
const said = () => document.querySelector("p[aria-live=polite]")?.textContent;
const saved = async (s: unknown[]) => {
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(s.length).toBeGreaterThan(0));
  return (s.at(-1) as { parts: N[] }).parts;
};

describe("the outline", () => {
  const nodes = [list("Todo"), group("Work", [list("Doing", "doing", { wip: 3 }), rest("Else")])];

  it("is a tree whose lines say their place and open and close", async () => {
    await open(nodes);
    expect(screen.getByRole("tree")).toBeTruthy();
    expect(names()).toEqual(["Todo", "Work", "Doing", "Else"]);
    const work = line("Work");
    expect(work.getAttribute("aria-level")).toBe("1");
    expect(work.getAttribute("aria-setsize")).toBe("2");
    expect(work.getAttribute("aria-posinset")).toBe("2");
    expect(work.getAttribute("aria-expanded")).toBe("true");
    expect(line("Todo").getAttribute("aria-expanded")).toBeNull();
    expect(line("Else").getAttribute("aria-level")).toBe("2");
    expect(line("Else").getAttribute("aria-posinset")).toBe("2");
    fireEvent.click(screen.getByRole("button", { name: "Collapse Work" }));
    expect(work.getAttribute("aria-expanded")).toBe("false");
    expect(names()).toEqual(["Todo", "Work"]);
    fireEvent.click(screen.getByRole("button", { name: "Expand Work" }));
    expect(names()).toHaveLength(4);
  });

  it("says each line's chips and its rules in words", async () => {
    await open([...nodes, list("", "done")]);
    const doing = line("Doing");
    expect(within(doing).getByText("State is doing")).toBeTruthy();
    expect(within(doing).getByText("WIP limit 3")).toBeTruthy();
    expect(within(doing).getByText("Stacked")).toBeTruthy();
    expect(within(line("Else")).getByText("Every ticket that reaches it")).toBeTruthy();
    // A node without a name says what the registration calls it.
    expect(line("No header")).toBeTruthy();
  });

  it("moves focus along the lines by arrow keys", async () => {
    await open(nodes);
    line("Todo").focus();
    fireEvent.keyDown(line("Todo"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(line("Work"));
    fireEvent.keyDown(line("Work"), { key: "ArrowLeft" });
    expect(line("Work").getAttribute("aria-expanded")).toBe("false");
    fireEvent.keyDown(line("Work"), { key: "ArrowRight" });
    fireEvent.keyDown(line("Work"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(line("Doing"));
  });
});

describe("the fields of a line", () => {
  const nodes = [list("Todo"), group("Work", [list("Doing", "doing")])];

  it("show the node's own fields: a group's layout, a list's ticket settings", async () => {
    await open(nodes);
    pick("Work");
    const group_ = screen.getByRole("region", { name: "Work: fields" });
    expect(within(group_).getByText("Can collapse")).toBeTruthy();
    expect(within(group_).queryByText("Takes")).toBeNull();
    expect(within(group_).queryByText("WIP limit")).toBeNull();
    pick("Todo");
    const leaf = screen.getByRole("region", { name: "Todo: fields" });
    expect(within(leaf).getByText("Takes")).toBeTruthy();
    expect(within(leaf).getByText("WIP limit")).toBeTruthy();
    expect(within(leaf).queryByText("Can collapse")).toBeNull();
    expect(within(leaf).getByRole("combobox", { name: "Lays out" }).textContent).toBe("Stacked");
  });

  it("edit the node and save the whole document", async () => {
    const { saved: s } = await open(nodes);
    pick("Doing");
    const fields = screen.getByRole("region", { name: "Doing: fields" });
    fireEvent.change(within(fields).getByRole("textbox", { name: "Name" }), {
      target: { value: "Underway" },
    });
    expect(names()).toContain("Underway");
    fireEvent.change(within(fields).getByRole("spinbutton", { name: "WIP limit" }), {
      target: { value: "4" },
    });
    const doc = await saved(s);
    expect(doc[1]).toMatchObject({ children: [{ name: "Underway", wip: 4 }] });
  });

  it("say a rules field's always and never in words", async () => {
    await open([list("Todo"), rest()]);
    pick("Other");
    expect(
      within(screen.getByRole("region", { name: "Other: fields" })).getByText(
        "Every ticket that reaches it",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove Takes rule 1" }));
    expect(
      within(screen.getByRole("region", { name: "Other: fields" })).getByText("No tickets"),
    ).toBeTruthy();
  });
});

describe("adding", () => {
  it("puts a new node before a last one that takes every ticket, and picks it", async () => {
    const { saved: s } = await open([list("Todo"), rest()]);
    fireEvent.keyDown(screen.getByRole("button", { name: "Add" }), { key: "Enter" });
    fireEvent.click(screen.getByRole("menuitem", { name: "List" }));
    expect(names()).toEqual(["Todo", "New list", "Other"]);
    expect(line("New list").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("region", { name: "New list: fields" })).toBeTruthy();
    expect((await saved(s)).map((n) => n.name)).toEqual(["Todo", "New list", "Other"]);
  });

  it("adds anywhere else where it is asked, and names no node twice", async () => {
    await open([list("New list"), group("Work", [])]);
    doIt("New list", /^Add after/);
    // One item: the submenu opens by key.
    fireEvent.keyDown(screen.getByRole("menuitem", { name: /^Add after/ }), { key: "ArrowRight" });
    fireEvent.click(screen.getByRole("menuitem", { name: "List" }));
    expect(names()).toEqual(["New list", "New list 2", "Work"]);
  });

  it("nests inside a group only", async () => {
    await open([list("Todo"), group("Work", [])]);
    act1("Todo");
    expect(screen.queryByRole("menuitem", { name: /^Add inside/ })).toBeNull();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    act1("Work");
    fireEvent.keyDown(screen.getByRole("menuitem", { name: /^Add inside/ }), { key: "ArrowRight" });
    fireEvent.click(screen.getByRole("menuitem", { name: "Group" }));
    expect(line("New group").getAttribute("aria-level")).toBe("2");
  });

  it("is off at the limits, saying why: count, depth and a copy past either", async () => {
    await open([list("a"), list("b")], { depth: 3, max: 2 });
    expect(screen.getByRole("button", { name: "Add" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("At most 2 parts in all.")).toBeTruthy();
    act1("a");
    const copy = screen.getByRole("menuitem", { name: /^Duplicate/ });
    expect(copy.getAttribute("aria-disabled")).toBe("true");
    expect(within(copy).getByText("At most 2 parts in all.")).toBeTruthy();
    cleanup();
    await open([group("a", [group("b", [])])], { depth: 2, max: 8 });
    act1("b");
    const inside = screen.getByRole("menuitem", { name: /^Add inside/ });
    expect(inside.getAttribute("aria-disabled")).toBe("true");
    expect(within(inside).getByText("Nests at most 2 levels deep.")).toBeTruthy();
  });
});

describe("duplicating and removing", () => {
  it("duplicates a node with all below it, under a name of its own", async () => {
    await open([group("Work", [list("Doing")])]);
    doIt("Work", "Duplicate");
    expect(names()).toEqual(["Work", "Doing", "Work 2", "Doing"]);
  });

  it("removes a list at once and picks its neighbour", async () => {
    await open([list("a"), list("b")]);
    doIt("a", "Remove");
    expect(names()).toEqual(["b"]);
    expect(line("b").getAttribute("aria-selected")).toBe("true");
  });

  it("asks before removing a group that holds others", async () => {
    await open([group("Work", [list("Doing")]), list("b")]);
    doIt("Work", "Remove");
    expect(screen.getAllByRole("treeitem", { hidden: true })).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(names()).toEqual(["b"]));
  });
});

describe("moving by menu", () => {
  const nodes = [list("a"), group("Work", [list("x"), list("y")]), list("c")];

  it("moves up and down, and says where it went", async () => {
    await open(nodes);
    doIt("c", /^Move up/);
    expect(names()).toEqual(["a", "c", "Work", "x", "y"]);
    expect(said()).toBe("c moved up, 2 of 3");
    doIt("c", /^Move down/);
    expect(names()).toEqual(["a", "Work", "x", "y", "c"]);
    expect(said()).toBe("c moved down, 3 of 3");
  });

  it("moves into the previous group and out of its parent, naming both", async () => {
    await open(nodes);
    act1("c");
    expect(screen.getByRole("menuitem", { name: /^Move into Work/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: /^Move into Work/ }));
    expect(line("c").getAttribute("aria-level")).toBe("2");
    expect(said()).toBe("c moved into Work, 3 of 3");
    doIt("c", /^Move out of Work/);
    expect(line("c").getAttribute("aria-level")).toBe("1");
    expect(said()).toBe("c moved out of Work, 3 of 3");
  });

  it("keeps focus on the moved line", async () => {
    await open(nodes);
    doIt("c", /^Move up/);
    await waitFor(() => expect(document.activeElement).toBe(line("c")));
  });

  it("disables what can't apply, with its reason in the item, still reachable", async () => {
    await open(nodes);
    act1("a");
    const up = screen.getByRole("menuitem", { name: /^Move up/ });
    expect(up.getAttribute("aria-disabled")).toBe("true");
    // Not the library's disabled (skipped by the keys): the reason can be reached.
    expect(up.hasAttribute("data-disabled")).toBe(false);
    expect(within(up).getByText("It is already first.")).toBeTruthy();
    expect(
      within(screen.getByRole("menuitem", { name: /^Move out/ })).getByText(
        "It is not inside anything.",
      ),
    ).toBeTruthy();
    // The other moves name their neighbour.
    expect(screen.getByRole("menuitem", { name: /^Move down, after Work/ })).toBeTruthy();
    fireEvent.click(up);
    expect(screen.getByRole("menu")).toBeTruthy();
    const all = screen.getAllByRole("treeitem", { hidden: true });
    expect(all.map((l) => l.getAttribute("aria-label"))).toEqual(["a", "Work", "x", "y", "c"]);
  });

  it("moves down past a last node that takes every ticket, and says so", async () => {
    await open([list("a"), rest()]);
    doIt("a", /^Move down/);
    expect(names()).toEqual(["Other", "a"]);
    expect(said()).toBe("a moved down, 2 of 2");
  });

  it("refuses a move that would repeat a name, naming the group", async () => {
    await open([group("g", [list("a")]), list("a")]);
    fireEvent.keyDown(screen.getAllByRole("button", { name: "Actions for a" })[1]!, {
      key: "Enter",
    });
    const into = screen.getByRole("menuitem", { name: /^Move into g/ });
    expect(into.getAttribute("aria-disabled")).toBe("true");
    expect(within(into).getByText("g already holds a")).toBeTruthy();
  });

  it("keeps a fold through a move", async () => {
    await open([group("Work", [list("x")]), list("b")]);
    fireEvent.click(screen.getByRole("button", { name: "Collapse Work" }));
    doIt("b", /^Move up/);
    expect(names()).toEqual(["b", "Work"]);
    expect(line("Work").getAttribute("aria-expanded")).toBe("false");
  });
});

describe("moving by keyboard drag", () => {
  /** Lines laid out one under another, 40px each, as a browser would. */
  function layout() {
    for (const row of document.querySelectorAll("[data-tree-row]")) {
      const i = lines().findIndex((l) => l === row.closest("[role=treeitem]"));
      const rect = {
        top: i * 40,
        left: 0,
        width: 300,
        height: 36,
        right: 300,
        bottom: i * 40 + 36,
      };
      (row as HTMLElement).getBoundingClientRect = () =>
        ({ ...rect, x: 0, y: rect.top, toJSON: () => rect }) as DOMRect;
    }
  }
  /** What the drag library says in its own live region. */
  const library = () => document.querySelector("[id^=DndLiveRegion]")?.textContent;
  /** Picks a line up by key and presses an arrow (25px each) `presses` times. */
  async function drag(from: string, key: "ArrowDown" | "ArrowUp", presses: number) {
    layout();
    const handle = screen.getByRole("button", { name: `Drag ${from}` });
    handle.focus();
    fireEvent.keyDown(handle, { code: "Space", key: " " });
    await waitFor(() => expect(library()).toMatch(/^(Picked up|Would go)/));
    // The sensor listens for the arrows from the next task on.
    await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
    for (let i = 0; i < presses; i++) fireEvent.keyDown(document, { code: key, key });
  }
  const drop = async () => {
    fireEvent.keyDown(document, { code: "Space", key: " " });
    await waitFor(() => expect(library()).toBe("Dropped."));
  };

  it("drops inside a group, announces the move, and keeps focus on the line", async () => {
    await open([list("a"), list("b"), group("Work", [])]);
    // Three presses: the dragged line's centre is over Work's line.
    await drag("a", "ArrowDown", 3);
    await waitFor(() => expect(screen.getByText("Drop inside Work")).toBeTruthy());
    await drop();
    expect(said()).toBe("a moved into Work, 1 of 1");
    expect(names()).toEqual(["b", "Work", "a"]);
    expect(line("a").getAttribute("aria-level")).toBe("2");
    await waitFor(() => expect(document.activeElement).toBe(line("a")));
  });

  it("drops after a last node that takes every ticket, where it is put", async () => {
    await open([list("a"), rest()]);
    await drag("a", "ArrowDown", 2);
    await waitFor(() => expect(screen.getByText("Drop after Other")).toBeTruthy());
    await drop();
    expect(names()).toEqual(["Other", "a"]);
    expect(said()).toBe("a moved after Other, 2 of 2");
  });

  it("drops before a line from its top part", async () => {
    await open([list("a"), list("b")]);
    await drag("b", "ArrowUp", 2);
    await screen.findByText("Drop before a");
    await drop();
    expect(names()).toEqual(["b", "a"]);
  });

  it("says nothing when the drop leaves the line where it was", async () => {
    await open([list("a"), list("b")]);
    await drag("a", "ArrowDown", 0);
    await drop();
    expect(names()).toEqual(["a", "b"]);
    expect(said()).toBe("");
  });
});

describe("keys and words", () => {
  it("leaves one Tab stop: the picked line and its own controls", async () => {
    await open([group("Work", [list("x")]), list("b")]);
    pick("x");
    const stops = [...screen.getByRole("tree").querySelectorAll("[tabindex='0']")];
    expect(stops.length).toBeGreaterThan(0);
    for (const el of stops) expect(el.closest("[role=treeitem]")).toBe(line("x"));
    // A fold that hides the picked line passes the stop to the nearest line drawn.
    fireEvent.click(screen.getByRole("button", { name: "Collapse Work" }));
    const after = [...screen.getByRole("tree").querySelectorAll("[tabindex='0']")];
    for (const el of after) expect(el.closest("[role=treeitem]")).toBe(line("Work"));
    expect(after.length).toBeGreaterThan(0);
  });

  it("turns off an input while another field holds the value that disables it", async () => {
    await open([list("a", "todo", { direction: "row" }), list("b")]);
    pick("a");
    const wip = within(screen.getByRole("region", { name: "a: fields" })).getByRole("spinbutton", {
      name: "WIP limit",
    });
    // A disabled fieldset turns off every input in it.
    expect(wip.closest("fieldset")?.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("Side by side has no limit.")).toBeTruthy();
    pick("b");
    expect(
      within(screen.getByRole("region", { name: "b: fields" }))
        .getByRole("spinbutton", { name: "WIP limit" })
        .closest("fieldset")
        ?.hasAttribute("disabled"),
    ).toBe(false);
  });
});

describe("problems", () => {
  it("mark their line and field, describe the line, and are shown on request", async () => {
    await open([list("a"), list("b")]);
    pick("b");
    const fields = screen.getByRole("region", { name: "b: fields" });
    fireEvent.change(within(fields).getByRole("textbox", { name: "Name" }), {
      target: { value: "a" },
    });
    // The line the check names is marked, and described by its summary and the problem.
    const marked = lines().filter((l) => within(l).queryByRole("img", { name: "Has a problem" }));
    expect(marked).toEqual([lines()[1]]);
    const described = lines()[1]!
      .getAttribute("aria-describedby")!
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent)
      .join(" ");
    expect(described).toContain("State is todo");
    expect(described).toMatch(/used twice/);
    expect(within(fields).getByText(/used twice among its siblings/)).toBeTruthy();
    expect(screen.getByText(/Fix a before saving/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
    // From another line it is said under the outline, with a way to it.
    fireEvent.click(within(lines()[0]!).getByText("a"));
    fireEvent.click(screen.getByRole("button", { name: "Show it" }));
    expect(lines()[1]!.getAttribute("aria-selected")).toBe("true");
  });
});

describe("an empty tree", () => {
  it("offers the add buttons and the presets", async () => {
    await open([], undefined, {
      "demo.presets": {
        presets: [{ name: "one", label: "One list", document: { parts: [list("Solo")] } }],
      },
    });
    expect(screen.getByText("No parts yet")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Other (the rest)" })).toBeTruthy();
    fireEvent.keyDown(screen.getAllByRole("button", { name: "Presets" })[0]!, { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: /One list/ }));
    expect(names()).toEqual(["Solo"]);
  });
});

describe("a narrow page", () => {
  it("shows the outline, then the fields behind a back arrow", async () => {
    class Narrow {
      cb: (e: { contentRect: { width: number } }[]) => void;
      constructor(cb: (e: { contentRect: { width: number } }[]) => void) {
        this.cb = cb;
      }
      observe() {
        this.cb([{ contentRect: { width: 360 } }]);
      }
      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal("ResizeObserver", Narrow);
    await open([list("a"), list("b")]);
    expect(screen.queryByRole("region", { name: "a: fields" })).toBeNull();
    pick("a");
    await screen.findByRole("region", { name: "a: fields" });
    expect(screen.queryByRole("tree")).toBeNull();
    // Going in puts focus on the fields' heading.
    await waitFor(() => expect(document.activeElement?.tagName).toBe("H4"));
    fireEvent.click(screen.getByRole("button", { name: "Back to the outline" }));
    expect(screen.getByRole("tree")).toBeTruthy();
    // Coming back, on the line it came from.
    await waitFor(() => expect(document.activeElement).toBe(line("a")));
    expect(screen.queryByRole("region", { name: "a: fields" })).toBeNull();
  });
});

describe("the preview", () => {
  it("takes the picked node, and picks one from a click", async () => {
    const seen: (readonly number[] | null | undefined)[] = [];
    const Preview = ({ selected, onSelect }: CustomisationPreviewProps) => {
      seen.push(selected);
      return (
        <button type="button" onClick={() => onSelect?.([1, 0])}>
          Box y
        </button>
      );
    };
    act(() => {
      features.shellUi.previews = new Map([["demo.parts", Preview]]);
    });
    await open([list("a"), group("Work", [list("x")])]);
    pick("a");
    expect(seen.at(-1)).toEqual([0]);
    fireEvent.click(screen.getByRole("button", { name: "Box y" }));
    expect(line("x").getAttribute("aria-selected")).toBe("true");
    expect(seen.at(-1)).toEqual([1, 0]);
  });

  it("opens the lines above a node the preview picks", async () => {
    const Preview = ({ onSelect }: CustomisationPreviewProps) => (
      <button type="button" onClick={() => onSelect?.([0, 0])}>
        Box x
      </button>
    );
    act(() => {
      features.shellUi.previews = new Map([["demo.parts", Preview]]);
    });
    await open([group("Work", [list("x")])]);
    fireEvent.click(screen.getByRole("button", { name: "Collapse Work" }));
    expect(names()).toEqual(["Work"]);
    fireEvent.click(screen.getByRole("button", { name: "Box x" }));
    await waitFor(() => expect(names()).toEqual(["Work", "x"]));
  });
});
