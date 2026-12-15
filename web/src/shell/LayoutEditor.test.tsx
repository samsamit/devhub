// @vitest-environment happy-dom
// The generic form's layout editor (T-19, ADR 0005): rows of Left, Center and
// Right boxes; an item opened offers only what fits it (the elements its part
// allows, the options its element supports); the title is never removed, nor
// its row; Not shown adds a part in its first element; it saves the whole document.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  closeSettings,
  customisationStore,
  type CustomisationItem,
  type LayoutRow,
} from "@dev-hub/core/client";
import { registerFeatureUis } from "../features.ts";
import { CustomiseForm } from "./Customise.tsx";

afterEach(() => {
  cleanup();
  act(() => closeSettings({ discard: true }));
  registerFeatureUis([]);
  vi.unstubAllGlobals();
});

let seq = 0;
const rows = [
  {
    left: [
      { part: "key", element: "text", mono: true },
      { part: "title", element: "text", lines: 2 },
    ],
    center: [],
    right: [],
  },
  { left: [{ part: "state", element: "text" }], center: [], right: [] },
];

const item = (project: string): CustomisationItem => ({
  feature: "demo",
  name: "card",
  project,
  label: "Card",
  description: "How a card is laid out.",
  schema: {
    rows: {
      kind: "layout",
      label: "Rows",
      title: "title",
      elements: {
        title: ["text"],
        key: ["text", "badge"],
        state: ["text", "badge", "chip", "dot"],
        link: ["link", "badge"],
      },
    },
  },
  document: { rows },
  default: { rows },
  set: false,
  setAside: null,
  stale: [],
  parts: ["title", "key", "state", "field.pr"],
  partTypes: { "field.pr": "link" },
  subjects: [{ name: "state", type: "enum", values: ["todo", "done"] }],
  labels: { "field.pr": "PR" },
});

async function editor() {
  const project = `p${++seq}`;
  const it = item(project);
  const saved: Record<string, unknown>[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const verb = url.split("/").pop()!;
      const body = JSON.parse((init?.body as string) ?? "{}") as {
        document?: Record<string, unknown>;
      };
      if (verb === "hub.customise") {
        saved.push(body.document!);
        const customisation = { ...it, document: body.document!, set: true };
        act(() => {
          customisationStore.dispatch({ type: "hub.customised", customisation });
          customisationStore.flush();
        });
        return Response.json({ ok: true, output: { customisation } });
      }
      return Response.json({ ok: true, output: { customisations: [it] } });
    }),
  );
  render(<CustomiseForm project={project} feature="demo" name="card" />);
  await screen.findByRole("button", { name: "Save" });
  const save = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(saved.length).toBe(1));
    return saved[0]!.rows as LayoutRow[];
  };
  return { save };
}

function menu(button: string, entry: string) {
  fireEvent.keyDown(screen.getByRole("button", { name: button }), { key: "Enter" });
  fireEvent.click(screen.getByRole("menuitem", { name: entry }));
}

const open = (name: RegExp) => fireEvent.click(screen.getByRole("button", { name }));

describe("the layout editor", () => {
  it("lays out each row's Left, Center and Right boxes with their items", async () => {
    await editor();
    const row1 = screen.getByRole("region", { name: "Row 1" });
    const left = within(row1).getByRole("group", { name: "Row 1, Left" });
    expect(within(left).getByText("Key")).toBeTruthy();
    expect(within(left).getByText("Title")).toBeTruthy();
    expect(within(row1).getByText("The title's row: always shown")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Row 2" })).toBeTruthy();
    // field.pr is placed nowhere.
    expect(within(screen.getByRole("region", { name: "Not shown" })).getByText("PR")).toBeTruthy();
  });

  it("offers only the elements a part allows and the options its element supports", async () => {
    await editor();
    open(/^Key in Row 1, Left: Text\. Edit/);
    const edit = screen.getByRole("region", { name: "Edit Key in Row 1, Left" });
    const elements = within(edit).getByRole("radiogroup", { name: /element/ });
    expect(
      within(elements)
        .getAllByRole("radio")
        .map((b) => b.textContent),
    ).toEqual(["Text", "Badge"]);
    expect(within(edit).getByRole("switch", { name: /monospace/ })).toBeTruthy();
    expect(within(edit).queryByRole("radiogroup", { name: /style/ })).toBeNull();
    expect(within(edit).queryByRole("radiogroup", { name: /lines/ })).toBeNull();
    // A badge has a style; the title alone has lines, and no priority.
    fireEvent.click(within(elements).getByRole("radio", { name: "Badge" }));
    expect(
      within(screen.getByRole("region", { name: /Edit Key/ })).getByRole("radiogroup", {
        name: /style/,
      }),
    ).toBeTruthy();
    open(/^Title in Row 1, Left/);
    const t = screen.getByRole("region", { name: "Edit Title in Row 1, Left" });
    expect(within(t).getByRole("radiogroup", { name: /lines/ })).toBeTruthy();
    expect(within(t).queryByRole("radiogroup", { name: /priority/ })).toBeNull();
    expect(within(t).queryByRole("radiogroup", { name: /element/ })).toBeNull();
  });

  it("changes an element, dropping the options it doesn't support, and saves the whole document", async () => {
    const { save } = await editor();
    open(/^State in Row 2, Left/);
    const edit = () => screen.getByRole("region", { name: "Edit State in Row 2, Left" });
    fireEvent.click(
      within(within(edit()).getByRole("radiogroup", { name: /tone/ })).getByRole("radio", {
        name: "info",
      }),
    );
    fireEvent.click(
      within(within(edit()).getByRole("radiogroup", { name: /element/ })).getByRole("radio", {
        name: "Dot",
      }),
    );
    expect(within(edit()).queryByRole("radiogroup", { name: /weight/ })).toBeNull();
    fireEvent.click(
      within(within(edit()).getByRole("radiogroup", { name: /priority/ })).getByRole("radio", {
        name: "Low",
      }),
    );
    const out = await save();
    expect(out[1]!.left).toEqual([
      { part: "state", element: "dot", tone: "info", priority: "low" },
    ]);
  });

  it("never removes the title or its row, and moves an item to another row's box", async () => {
    const { save } = await editor();
    fireEvent.keyDown(screen.getByRole("button", { name: "Actions for Title in Row 1, Left" }), {
      key: "Enter",
    });
    expect(screen.queryByRole("menuitem", { name: "Remove" })).toBeNull();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    fireEvent.keyDown(screen.getByRole("button", { name: "Actions for Row 1" }), { key: "Enter" });
    expect(screen.getByRole("menuitem", { name: /Remove row/ }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    menu("Actions for Row 2", "Remove row");
    expect(screen.queryByRole("region", { name: "Row 2" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add row" }));
    menu("Add to Row 2, Right", "PR");
    const out = await save();
    expect(out).toHaveLength(2);
    expect(out[1]).toEqual({
      left: [],
      center: [],
      right: [{ part: "field.pr", element: "link" }],
    });
  });

  it("gives a row a condition, which the title's row never takes", async () => {
    const { save } = await editor();
    expect(screen.queryByRole("button", { name: /When Row 1 shows/ })).toBeNull();
    open(/When Row 2 shows: Always/);
    fireEvent.click(screen.getByRole("button", { name: "Only when…" }));
    const out = await save();
    expect(out[1]!.when).toEqual([{ on: "state", is: "todo" }]);
  });
});
