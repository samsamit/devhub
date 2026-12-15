// @vitest-environment happy-dom
// The generic customisation form: each schema kind renders and saves as the
// whole document; condition lists are laid out as a board (moves by menu,
// Not shown, each entry's rule and tone under it) beside a feature's live
// preview of the draft; gone names are marked.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  closeSettings,
  customisationStore,
  type CustomisationItem,
  type CustomisationPreviewProps,
} from "@dev-hub/core/client";
import { optionsOf, pickOption } from "@dev-hub/core/ui/testing";
import * as features from "../features.ts";
import { registerFeatureUis } from "../features.ts";
import { CustomiseForm } from "./Customise.tsx";

afterEach(() => {
  cleanup();
  act(() => closeSettings({ discard: true }));
  registerFeatureUis([]);
  vi.unstubAllGlobals();
});

let projectSeq = 0;

const card = (project: string, patch: Partial<CustomisationItem> = {}): CustomisationItem => ({
  feature: "demo",
  name: "card",
  project,
  label: "Card",
  description: "What a card shows.",
  schema: {
    dense: { kind: "boolean", label: "Dense" },
    size: { kind: "enum", values: ["s", "m"], label: "Size" },
    note: { kind: "text", label: "Note" },
    states: {
      kind: "records",
      label: "States",
      fields: {
        name: { kind: "text", label: "Name" },
        category: { kind: "enum", values: ["open", "done"], label: "Category" },
      },
    },
    below: { kind: "conditions", label: "Below" },
  },
  document: { dense: false, size: "m", note: "", states: [], below: ["key"] },
  default: { dense: false, size: "m", note: "", states: [], below: ["key"] },
  set: false,
  setAside: null,
  stale: [],
  parts: ["key", "state", "field.plan"],
  subjects: [
    { name: "state", type: "enum", values: ["todo", "done"] },
    { name: "field.owner", type: "text", label: "Owner" },
    { name: "field.notes", type: "presence", label: "Notes" },
  ],
  labels: { "field.plan": "Plan", "field.description": "Description" },
  ...patch,
});

/** Serves the form's verbs; returns the documents `hub.customise` was sent. */
function serve(item: CustomisationItem, extra: Record<string, unknown> = {}) {
  const saved: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const verb = url.split("/").pop()!;
      const body = JSON.parse((init?.body as string) ?? "{}") as { document?: unknown };
      if (verb === "hub.customise") {
        saved.push(body.document);
        // The server publishes hub.customised; the store applies it as the socket would.
        const document = (body.document ?? item.default) as Record<string, unknown>;
        const customisation = { ...item, document, set: body.document !== null };
        act(() => {
          customisationStore.dispatch({ type: "hub.customised", customisation });
          customisationStore.flush();
        });
        return Response.json({ ok: true, output: { customisation } });
      }
      if (verb === "hub.customisations" && !(verb in extra))
        return Response.json({ ok: true, output: { customisations: [item] } });
      if (verb in extra) {
        const out = extra[verb];
        // A function answers from the input, like a try verb about a draft.
        const output = typeof out === "function" ? (out as (b: unknown) => unknown)(body) : out;
        return Response.json({ ok: true, output });
      }
      return Response.json({ ok: false, error: `no verb "${verb}"` }, { status: 404 });
    }),
  );
  return saved;
}

async function form(patch: Partial<CustomisationItem> = {}) {
  const project = `p${++projectSeq}`;
  const item = card(project, patch);
  const saved = serve(item);
  render(<CustomiseForm project={project} feature="demo" name="card" />);
  await screen.findByRole("button", { name: "Save" });
  const save = async () => {
    const before = saved.length;
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(saved.length).toBe(before + 1));
    // Saved: the form shows the stored document again, not a draft.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true),
    );
    return saved.at(-1) as Record<string, unknown>;
  };
  return { item, saved, save };
}

/** Opens a menu button and picks one of its items. */
function menu(button: string, item: string) {
  fireEvent.keyDown(screen.getByRole("button", { name: button }), { key: "Enter" });
  fireEvent.click(screen.getByRole("menuitem", { name: item }));
}
const rule = (name: RegExp) => screen.getByRole("button", { name });

describe("the customisation form", () => {
  it("shows the document in force, says it is the default, and saves nothing until something changes", async () => {
    await form();
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "Reset to default" })).toBeNull();
    expect(screen.getByText("Default")).toBeTruthy();
  });

  it("folds a long description to two lines, with a toggle for the rest", async () => {
    await form({ description: "What a card shows. ".repeat(12) });
    const toggle = screen.getByRole("button", { name: "More about this" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: "Less" }).getAttribute("aria-expanded")).toBe("true");
  });

  it("boolean, enum and text fields save the whole document", async () => {
    const { save, item } = await form();
    fireEvent.click(screen.getByRole("switch", { name: "Dense" }));
    pickOption("Size", "s");
    fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: "hi" } });
    expect(await save()).toEqual({ ...item.document, dense: true, size: "s", note: "hi" });
  });

  it("undoes a draft back to the document in force", async () => {
    await form();
    fireEvent.click(screen.getByRole("switch", { name: "Dense" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo changes" }));
    expect(screen.getByRole("switch", { name: "Dense" }).getAttribute("aria-checked")).toBe(
      "false",
    );
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
  });

  it("notices a change made elsewhere while editing, and reloads instead of saving over it", async () => {
    const { item } = await form();
    fireEvent.click(screen.getByRole("switch", { name: "Dense" }));
    // The lead writes meanwhile.
    act(() => {
      customisationStore.dispatch({
        type: "hub.customised",
        customisation: { ...item, document: { ...item.document, size: "s" }, set: true },
      });
      customisationStore.flush();
    });
    expect(screen.getByText(/changed this while you edited/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Reload their version" }));
    expect(screen.queryByText(/changed this while you edited/)).toBeNull();
    expect(screen.getByRole("combobox", { name: "Size" }).textContent).toBe("s");
    expect(screen.getByRole("switch", { name: "Dense" }).getAttribute("aria-checked")).toBe(
      "false",
    );
  });

  it("a list of records adds a blank record and edits its flat values", async () => {
    const { save } = await form();
    const states = screen.getByRole("group", { name: "States" });
    fireEvent.click(within(states).getByRole("button", { name: "Add to States" }));
    fireEvent.change(screen.getByRole("textbox", { name: "States 1 Name" }), {
      target: { value: "todo" },
    });
    pickOption("States 1 Category", "done");
    expect((await save()).states).toEqual([{ name: "todo", category: "done" }]);
  });

  it("shows the parts no list names under Not shown, and places one from there", async () => {
    const { save } = await form();
    const notShown = screen.getByRole("region", { name: "Not shown" });
    expect(within(notShown).getByText("Plan")).toBeTruthy();
    expect(within(notShown).getByText("State")).toBeTruthy();
    menu("Show Plan", "Add to Below");
    expect(within(notShown).queryByText("Plan")).toBeNull();
    expect((await save()).below).toEqual(["key", "field.plan"]);
  });

  it("adds a part to a list, moves it and takes it out again, from the menus", async () => {
    const { save } = await form();
    menu("Add to Below", "Plan");
    menu("Actions for Plan in Below 2", "Move up");
    expect((await save()).below).toEqual(["field.plan", "key"]);
    menu("Actions for Plan in Below 1", "Move down");
    expect((await save()).below).toEqual(["key", "field.plan"]);
    menu("Actions for Plan in Below 2", "Remove");
    expect((await save()).below).toEqual(["key"]);
  });

  it("moves an entry to another list, keeping its rule", async () => {
    const { save } = await form({
      schema: { ...card("x").schema, start: { kind: "conditions", label: "Start" } },
      document: { ...card("x").document, start: [], below: [{ part: "key", tone: "info" }] },
    });
    menu("Actions for Key in Below 1", "Move to Start");
    const saved = await save();
    expect(saved.start).toEqual([{ part: "key", tone: "info" }]);
    expect(saved.below).toEqual([]);
  });

  it("reads each entry's rule in words, and edits its tone and Only when rows under it", async () => {
    const { save } = await form();
    fireEvent.click(rule(/^Rule for Key: Always/));
    fireEvent.click(screen.getByRole("radio", { name: "warning" }));
    expect((await save()).below).toEqual([{ part: "key", tone: "warning" }]);

    fireEvent.click(screen.getByRole("button", { name: "Only when…" }));
    // The first subject, an enum, starts as "is" its first value.
    expect((await save()).below).toEqual([
      { part: "key", tone: "warning", when: [{ on: "state", is: "todo" }] },
    ]);
    expect(rule(/^Rule for Key: Only when state is todo/)).toBeTruthy();
    expect(optionsOf("Below 1 condition 1 operator")).toEqual(["is", "is not"]);
    pickOption("Below 1 condition 1 operator", "is not");
    pickOption("Below 1 condition 1 value", "done");
    expect((await save()).below).toEqual([
      { part: "key", tone: "warning", when: [{ on: "state", not: "done" }] },
    ]);

    // A text subject takes a typed value; a presence subject only empty or not.
    pickOption("Below 1 condition 1 subject", "Owner");
    expect(optionsOf("Below 1 condition 1 operator")).toEqual([
      "is",
      "is not",
      "is empty",
      "has a value",
    ]);
    fireEvent.change(screen.getByRole("textbox", { name: "Below 1 condition 1 value" }), {
      target: { value: "Ann" },
    });
    fireEvent.click(screen.getByRole("button", { name: "And…" }));
    pickOption("Below 1 condition 2 subject", "Notes");
    expect(optionsOf("Below 1 condition 2 operator")).toEqual(["is empty", "has a value"]);
    pickOption("Below 1 condition 2 operator", "has a value");
    expect((await save()).below).toEqual([
      {
        part: "key",
        tone: "warning",
        when: [
          { on: "field.owner", is: "Ann" },
          { on: "field.notes", empty: false },
        ],
      },
    ]);
    expect(rule(/Only when Owner is Ann and Notes has a value/)).toBeTruthy();

    // Without conditions and tone, an entry is its name again.
    fireEvent.click(screen.getByRole("button", { name: "Remove Below 1 condition 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove Below 1 condition 1" }));
    fireEvent.click(screen.getByRole("radio", { name: "No tone" }));
    expect((await save()).below).toEqual(["key"]);
  });

  it("a rules field adds rules (any one enough) and conditions in each (all must hold)", async () => {
    const show = { kind: "rules", label: "Show when" } as const;
    const { save } = await form({
      schema: { show },
      document: { show: [] },
      default: { show: [] },
    });
    expect(screen.getByText("No rules: nothing is shown.")).toBeTruthy();
    // A new rule starts with one condition: the first subject is its first value.
    fireEvent.click(screen.getByRole("button", { name: "Add a rule" }));
    expect((await save()).show).toEqual([[{ on: "state", is: "todo" }]]);
    fireEvent.click(screen.getByRole("button", { name: "And…" }));
    pickOption("Show when rule 1 condition 2 subject", "Owner");
    fireEvent.change(screen.getByRole("textbox", { name: "Show when rule 1 condition 2 value" }), {
      target: { value: "Ann" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Or…" }));
    pickOption("Show when rule 2 condition 1 value", "done");
    expect((await save()).show).toEqual([
      [
        { on: "state", is: "todo" },
        { on: "field.owner", is: "Ann" },
      ],
      [{ on: "state", is: "done" }],
    ]);
    // A rule with no conditions always holds; removing a rule drops it whole.
    fireEvent.click(screen.getByRole("button", { name: "Remove Show when rule 2 condition 1" }));
    expect(screen.getByText("Always")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove Show when rule 1" }));
    expect((await save()).show).toEqual([[]]);
  });

  it("draws the feature's preview beside the board, from the unsaved draft", async () => {
    const seen: unknown[] = [];
    const Preview = ({ document }: CustomisationPreviewProps) => {
      seen.push(document.below);
      return <p>Preview of {JSON.stringify(document.below)}</p>;
    };
    act(() => {
      features.shellUi.previews = new Map([["demo.card", Preview]]);
    });
    await form();
    expect(screen.getByRole("region", { name: "Preview" })).toBeTruthy();
    expect(screen.getByText('Preview of ["key"]')).toBeTruthy();
    menu("Show Plan", "Add to Below");
    expect(screen.getByText('Preview of ["key","field.plan"]')).toBeTruthy();
  });

  it("marks gone names, and says why a stored document was set aside", async () => {
    await form({
      set: true,
      setAside:
        "The saved document no longer fits, so the default is in force: size: must be one of: s, m",
      stale: ["field.size"],
      document: {
        ...card("x").document,
        below: [{ part: "field.size", when: [{ on: "field.size", is: "m" }] }],
      },
    });
    expect(screen.getByText(/no longer fits/)).toBeTruthy();
    expect(screen.getAllByText("gone").length).toBeGreaterThanOrEqual(1);
    fireEvent.click(rule(/^Rule for field.size: Only when field.size is m/));
    expect(screen.getByRole("combobox", { name: "Below 1 condition 1 subject" }).textContent).toBe(
      "field.size (gone)",
    );
  });

  it("shows the server's reason when a save is refused", async () => {
    const project = `p${++projectSeq}`;
    serve(card(project));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.endsWith("hub.customise")
          ? Response.json(
              { ok: false, error: 'below: "key" appears more than once' },
              { status: 422 },
            )
          : Response.json({ ok: true, output: { customisations: [card(project)] } }),
      ),
    );
    render(<CustomiseForm project={project} feature="demo" name="card" />);
    fireEvent.click(await screen.findByRole("switch", { name: "Dense" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/appears more than once/)).toBeTruthy();
  });

  it("resets to the default after a confirm, sending null", async () => {
    const { saved } = await form({ set: true });
    fireEvent.click(screen.getByRole("button", { name: "Reset to default" }));
    fireEvent.click(await screen.findByRole("button", { name: "Reset" }));
    await waitFor(() => expect(saved).toEqual([null]));
  });
});

// A registration with picks and a try verb (docs/specs/ticket-integrations.md 4, 11.2).
describe("the form with a try verb", () => {
  const mapping = (project: string): CustomisationItem => ({
    feature: "sync",
    name: "mapping",
    project,
    label: "Mapping",
    description: "How outside issues become tickets.",
    try: "sync.test",
    schema: {
      links: {
        kind: "records",
        label: "Links",
        key: "field",
        fields: {
          field: { kind: "pick", label: "Ticket field", values: [] },
          from: { kind: "pick", label: "From", values: [] },
          direction: { kind: "enum", label: "Direction", values: ["read"] },
        },
      },
      states: {
        kind: "records",
        label: "State map",
        fields: { from: { kind: "text", label: "Value" } },
      },
    },
    document: { links: [{ field: "title", from: "title", direction: "read" }], states: [] },
    default: { links: [{ field: "title", from: "title", direction: "read" }], states: [] },
    set: false,
    setAside: null,
    stale: [],
    parts: [],
    subjects: [],
    labels: {
      title: "Title",
      "assignee.name": "Assignee",
      dueDate: "Due date",
      "field.owner": "Owner",
    },
    picks: {
      "links.field": ["title", "field.owner"],
      "links.from": ["title", "assignee.name", "dueDate"],
    },
  });
  const answer = {
    summary: "Read from 2 of ENG's issues",
    readAt: new Date().toISOString(),
    hints: {
      "links.from": {
        title: { text: "One, Two · feeds Title" },
        "assignee.name": { text: "Ann Lee, Bo Chen" },
        dueDate: { text: "empty in these samples", muted: true },
      },
    },
    suggestions: { "states.from": ["In Review", "QA"] },
    proposed: {
      summary: "Suggested: link Owner to Linear's assignee.",
      document: {
        links: [
          { field: "title", from: "title", direction: "read" },
          { field: "field.owner", from: "assignee.name", direction: "read" },
        ],
        states: [],
      },
    },
    previewTitle: "What these issues become",
    preview: [
      {
        title: "ENG-1 · One",
        rows: [{ label: "Owner", value: "Ann Lee", now: "(empty)" }],
        note: "Plan stays dev-hub's.",
      },
    ],
    problems: [{ tone: "warning", message: "QA becomes qa: this project has no such state." }],
    confirm: {
      title: "Re-read ENG's synced tickets?",
      description: "12 values replaced.",
      action: "Save and re-read",
    },
  };

  async function tryForm() {
    const project = `p${++projectSeq}`;
    const item = mapping(project);
    const tried: unknown[] = [];
    // The warning comes only for a draft with two links: Save must ask about the draft it saves.
    const saved = serve(item, {
      "sync.test": (body: { document?: { links?: unknown[] } }) => {
        const { confirm, ...rest } = answer;
        return (body.document?.links?.length ?? 0) > 1 ? { ...rest, confirm } : rest;
      },
    });
    const fetchMock = globalThis.fetch as unknown as { mock: { calls: [string, RequestInit][] } };
    render(<CustomiseForm project={project} feature="sync" name="mapping" />);
    await screen.findByText(/Read from 2 of ENG's issues/);
    for (const [url, init] of fetchMock.mock.calls)
      if (url.endsWith("sync.test")) tried.push(JSON.parse(init.body as string));
    return { saved, tried, fetchMock };
  }

  it("asks the try verb about the document in force, and shows what it read", async () => {
    const { tried } = await tryForm();
    expect(tried[0]).toMatchObject({ document: { links: [{ field: "title" }] } });
    expect(screen.getByText("Read from 2 of ENG's issues, just now")).toBeTruthy();
    expect(screen.getByText("What these issues become")).toBeTruthy();
    expect(screen.getByText("Ann Lee")).toBeTruthy();
    expect(screen.getByText("now: (empty)")).toBeTruthy();
    expect(screen.getByText("Plan stays dev-hub's.")).toBeTruthy();
    expect(screen.getByText("QA becomes qa: this project has no such state.")).toBeTruthy();
    // A one-value enum is nothing to choose: it reads once, under the list.
    expect(screen.getByText("Direction: Read for each.")).toBeTruthy();
  });

  it("offers each pick's names with the samples' values, the empty ones last and muted", async () => {
    await tryForm();
    fireEvent.click(screen.getByRole("combobox", { name: "Links 1 From" }));
    const options = await screen.findAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([
      "Titletitle" + "One, Two · feeds Title",
      "Assigneeassignee.name" + "Ann Lee, Bo Chen",
      "Due datedueDate" + "empty in these samples",
    ]);
    fireEvent.click(options[1]!);
    expect(screen.getByRole("combobox", { name: "Links 1 From" }).textContent).toBe("Assignee");
  });

  it("loads the suggestion into the draft on Review, and asks before a save with a warning", async () => {
    const { saved } = await tryForm();
    // Saved at once after the edit: the answer shown is for the document before it, with no
    // warning; the save asks about its own draft.
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(screen.getByRole("combobox", { name: "Links 2 Ticket field" }).textContent).toBe(
      "Owner",
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toMatch(/12 values replaced/);
    expect(saved).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Save and re-read" }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toEqual(answer.proposed.document);
  });

  it("offers the samples' values while typing a text value", async () => {
    await tryForm();
    fireEvent.click(screen.getByRole("button", { name: "Add to State map" }));
    const input = screen.getByRole("textbox", { name: "State map 1 Value" });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "q" } });
    fireEvent.click(await screen.findByRole("option", { name: "QA" }));
    expect((input as HTMLInputElement).value).toBe("QA");
  });
});

// T-51: records with colours and numbers, presets from a verb, and the draft checked as
// it is edited.
describe("the form for a board-like registration", () => {
  const lanes = (project: string, patch: Partial<CustomisationItem> = {}) =>
    card(project, {
      name: "board",
      label: "Board",
      schema: {
        columns: {
          kind: "records",
          label: "Columns",
          key: "name",
          fields: {
            name: { kind: "text", label: "Name" },
            tone: { kind: "tone", label: "Colour" },
            wip: { kind: "number", min: 0, max: 999, label: "WIP limit" },
          },
        },
        rows: { kind: "enum", values: ["none", "field"], label: "Rows" },
        groupBy: {
          kind: "enum",
          values: ["state", "category"],
          label: "Group by",
        },
      },
      document: { columns: [], rows: "none", groupBy: "state" },
      default: { columns: [], rows: "none", groupBy: "state" },
      presets: "demo.presets",
      ...patch,
    });
  const column = { name: "Doing", tone: "", wip: 0 };

  async function boardForm(patch: Partial<CustomisationItem> = {}, presets: unknown[] = []) {
    const project = `p${++projectSeq}`;
    const item = lanes(project, patch);
    const saved = serve(item, { "demo.presets": { presets } });
    render(<CustomiseForm project={project} feature="demo" name="board" />);
    await screen.findByRole("button", { name: "Save" });
    const save = async () => {
      const before = saved.length;
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(saved.length).toBe(before + 1));
      return saved.at(-1) as Record<string, unknown>;
    };
    return { save };
  }

  it("checks the draft as it is edited: says where and why, and Save waits", async () => {
    await boardForm();
    fireEvent.click(screen.getByRole("button", { name: "Add to Columns" }));
    // Two columns named alike: the key must be unique.
    fireEvent.click(screen.getByRole("button", { name: "Add to Columns" }));
    const names = screen.getAllByRole("textbox", { name: /Columns \d Name/ });
    fireEvent.change(names[0]!, { target: { value: "A" } });
    fireEvent.change(names[1]!, { target: { value: "A" } });
    expect(screen.getByRole("alert").textContent).toMatch(/Columns: each "name" must be unique/);
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
    fireEvent.change(names[1]!, { target: { value: "B" } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(false);
  });

  it("says a draft over 64 KiB is too big before Save, and Save waits", async () => {
    await boardForm({
      set: true,
      document: {
        columns: [{ ...column, name: "x".repeat(70_000) }],
        rows: "none",
        groupBy: "state",
      },
    });
    fireEvent.change(screen.getAllByRole("spinbutton", { name: /WIP limit/ })[0]!, {
      target: { value: "2" },
    });
    expect(screen.getByRole("alert").textContent).toMatch(/Too big to save .* of 65536 bytes/);
    expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
  });

  it("starts the draft from a preset, asking first when there is a draft", async () => {
    const preset = {
      name: "two",
      label: "Two columns",
      description: "Doing and Review.",
      document: {
        columns: [column, { ...column, name: "Review" }],
        rows: "none",
        groupBy: "state",
      },
    };
    const { save } = await boardForm({}, [preset]);
    fireEvent.keyDown(screen.getByRole("button", { name: "Presets" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: /Two columns/ }));
    expect(((await save()).columns as unknown[]).length).toBe(2);
    pickOption("Rows", "field");
    fireEvent.keyDown(screen.getByRole("button", { name: "Presets" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: /Two columns/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Replace" }));
    expect((await save()).rows).toBe("none");
  });

  it("draws a feature's preview above the fields when the registration has no board", async () => {
    const Preview = ({ document }: CustomisationPreviewProps) => (
      <p>Preview of {(document.columns as unknown[]).length} columns</p>
    );
    act(() => {
      features.shellUi.previews = new Map([["demo.board", Preview]]);
    });
    await boardForm();
    expect(screen.getByText("Preview of 0 columns")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add to Columns" }));
    expect(screen.getByText("Preview of 1 columns")).toBeTruthy();
  });
});
