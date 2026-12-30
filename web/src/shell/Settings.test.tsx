// @vitest-environment happy-dom
// The Settings page: a navigation of the shell's pages and the running
// features', in groups; one page shown beside it; opened at a page from code;
// a feature's page comes and goes with the feature; a phone shows the
// navigation first, then the page with a way back.

import {
  SETTINGS_PROJECT_SETTINGS,
  SETTINGS_PROJECTS,
  closeSettings,
  getSettings,
  layoutStore,
  openCustomisation,
  openSettings,
  projectSettingsItem,
  readProjectSettingsItem,
  useUnsavedSettings,
  type CustomisationItem,
  type SettingsPageProps,
  type TreeSnapshot,
  type TreeSource,
} from "@dev-hub/core/client";
import { pickOption } from "@dev-hub/core/ui/testing";
import { TooltipProvider } from "@dev-hub/core/ui";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import * as features from "../features.ts";
import { installedUis, registerFeatureUis } from "../features.ts";
import { settingsCommands } from "./shell-commands.ts";
import { SettingsDialog, settingsPages } from "./Settings.tsx";

let narrow = false;

/** As the shell renders it: inside the tooltip provider. */
const show = () =>
  render(
    <TooltipProvider>
      <SettingsDialog />
    </TooltipProvider>,
  );

beforeEach(() => {
  narrow = false;
  vi.stubGlobal("matchMedia", () => ({
    matches: narrow,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  // Every verb answers with empty lists.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({ ok: true, output: { customisations: [], features: [], agents: [] } }),
    ),
  );
  registerFeatureUis([]);
});

afterEach(() => {
  cleanup();
  act(() => closeSettings({ discard: true }));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Adds settings pages as a running feature would. */
function withPages() {
  features.shellUi.settings = [
    {
      id: "demo",
      title: "Demo things",
      description: "What the demo feature keeps.",
      group: "Work",
      order: 130,
      keywords: ["sample"],
      Page: ({ item }: SettingsPageProps) => <p>Demo page{item ? ` at ${item}` : ""}</p>,
    },
    {
      id: "you",
      title: "You",
      description: "About you.",
      group: "General",
      order: 10,
      Page: () => <p>Your page</p>,
    },
  ];
}

const entries = () =>
  within(screen.getByRole("navigation", { name: "Settings pages" }))
    .getAllByRole("button")
    .map((b) => b.textContent);
const entry = (name: string) =>
  within(screen.getByRole("navigation", { name: "Settings pages" })).getByRole("button", { name });

describe("the navigation", () => {
  it("lists the shell's pages and the features' in their groups, by order", () => {
    withPages();
    show();
    act(() => openSettings());
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();
    expect(entries()).toEqual([
      "Features",
      "Appearance",
      "You",
      "Projects",
      "Project settings",
      "Demo things",
      "Agents",
    ]);
    const groups = screen.getAllByRole("group").map((g) => [
      g.getAttribute("aria-labelledby") &&
        document.getElementById(g.getAttribute("aria-labelledby")!)?.textContent,
      within(g)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ]);
    expect(groups).toEqual([
      ["General", ["Features", "Appearance", "You"]],
      ["Work", ["Projects", "Project settings", "Demo things"]],
      ["Agents", ["Agents"]],
    ]);
  });

  it("opens on the first page, marks it current and shows its title and line", async () => {
    show();
    act(() => openSettings());
    expect(entry("Features").getAttribute("aria-current")).toBe("page");
    expect(entry("Agents").getAttribute("aria-current")).toBeNull();
    expect(screen.getByRole("heading", { name: "Features" })).toBeTruthy();
    expect(screen.getByText(/Each change applies at once/)).toBeTruthy();
    expect(screen.getByRole("region", { name: "Features" })).toBeTruthy();
  });

  it("shows the chosen page and moves the mark", () => {
    withPages();
    show();
    act(() => openSettings());
    fireEvent.click(entry("Demo things"));
    expect(entry("Demo things").getAttribute("aria-current")).toBe("page");
    expect(entry("Features").getAttribute("aria-current")).toBeNull();
    expect(screen.getByText("Demo page")).toBeTruthy();
    expect(screen.getByText("What the demo feature keeps.")).toBeTruthy();
  });

  it("moves between entries with the arrow keys, Home and End, without choosing", () => {
    withPages();
    show();
    act(() => openSettings());
    entry("Features").focus();
    fireEvent.keyDown(entry("Features"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(entry("Appearance"));
    fireEvent.keyDown(entry("Appearance"), { key: "End" });
    expect(document.activeElement).toBe(entry("Agents"));
    fireEvent.keyDown(entry("Agents"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(entry("Features"));
    fireEvent.keyDown(entry("Features"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(entry("Agents"));
    fireEvent.keyDown(entry("Agents"), { key: "Home" });
    expect(document.activeElement).toBe(entry("Features"));
    expect(entry("Features").getAttribute("aria-current")).toBe("page");
  });

  it("closes on Escape and from its close button", () => {
    show();
    act(() => openSettings());
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(getSettings().open).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => openSettings());
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(getSettings().open).toBe(false);
  });
});

describe("opening from code", () => {
  it("opens at the page asked for, and hands the page its item", () => {
    withPages();
    show();
    act(() => openSettings("demo", "thing-1"));
    expect(entry("Demo things").getAttribute("aria-current")).toBe("page");
    expect(screen.getByText("Demo page at thing-1")).toBeTruthy();
    // Choosing the page in the navigation is its start: no item.
    fireEvent.click(entry("Demo things"));
    expect(screen.getByText("Demo page")).toBeTruthy();
  });

  it("has a palette command for every page, the features' too", () => {
    withPages();
    const opened: string[] = [];
    const commands = settingsCommands(settingsPages(features.shellUi.settings), (id) =>
      opened.push(id),
    );
    expect(commands.map((c) => c.title)).toEqual([
      "Settings: Features",
      "Settings: Appearance",
      "Settings: You",
      "Settings: Projects",
      "Settings: Project settings",
      "Settings: Demo things",
      "Settings: Agents",
    ]);
    expect(commands.find((c) => c.title === "Settings: Demo things")?.keywords).toContain("sample");
    commands[5]!.run({ pane: "center", view: null, views: { center: null, right: null } });
    expect(opened).toEqual(["demo"]);
  });

  it("opens on Project settings, at the project, when a feature asks for a customisation", async () => {
    show();
    act(() => openCustomisation({ project: "b", label: "Beta" }));
    expect(entry("Project settings").getAttribute("aria-current")).toBe("page");
    expect(await screen.findByText("Beta")).toBeTruthy();
    expect(await screen.findByText("Nothing to set here")).toBeTruthy();
    const asked = vi.mocked(globalThis.fetch).mock.calls.map(([url]) => url as string);
    expect(asked).toContain("/api/verbs/hub.customisations");
    // The shell names no feature: with `projects` off nothing it calls is missing.
    expect(asked.every((url) => url.startsWith("/api/verbs/hub."))).toBe(true);
  });
});

describe("the Projects and Project settings pages", () => {
  const List = () => <p>The project list</p>;
  /** The projects as the sidebar tree's roots, as the projects feature gives them. */
  let snapshot: TreeSnapshot;
  const roots: TreeSource = {
    id: "demo.roots",
    subscribe: () => () => {},
    getSnapshot: () => snapshot,
  };
  const two: TreeSnapshot = {
    nodes: [
      { kind: "project", id: "a", parent: null, label: "Alpha", detail: "/w/alpha" },
      { kind: "project", id: "b", parent: null, label: "Beta", detail: "/w/beta" },
    ],
  };
  const item = (project: string, name: string, label: string): CustomisationItem => ({
    feature: "demo",
    name,
    project,
    label,
    description: `The ${label.toLowerCase()} of ${project}.`,
    schema: { dense: { kind: "boolean", label: "Dense" } },
    document: { dense: false },
    default: { dense: false },
    set: false,
    setAside: null,
    stale: [],
    parts: [],
    subjects: [],
    labels: {},
  });

  beforeEach(() => {
    localStorage.clear();
    snapshot = two;
    features.shellUi.settingsParts = [{ page: SETTINGS_PROJECTS, id: "demo.list", Part: List }];
    features.shellUi.tree = { ...features.shellUi.tree, sources: [roots] };
    features.shellUi.projectSettings = [
      {
        id: "other.links",
        feature: "other",
        title: "Links",
        group: "Project",
        order: -100,
        Part: ({ project }) => <p>Links of {project}</p>,
      },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const { project } = JSON.parse((init?.body as string) ?? "{}") as { project?: string };
        const customisations = project
          ? [item(project, "card", "Card"), item(project, "page", "Page")]
          : [];
        return Response.json({ ok: true, output: { customisations, features: [] } });
      }),
    );
  });

  const parts = () =>
    within(screen.getByRole("navigation", { name: "Project settings" }))
      .getAllByRole("button")
      .map((b) => b.textContent);
  const part = (name: string) =>
    within(screen.getByRole("navigation", { name: "Project settings" })).getByRole("button", {
      name,
    });

  it("Projects holds the feature's list and nothing of one project's", () => {
    show();
    act(() => openSettings(SETTINGS_PROJECTS));
    expect(screen.getByText("The project list")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Project" })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Project settings" })).toBeNull();
  });

  it("Project settings starts at the first project, its parts in groups", async () => {
    show();
    act(() => openSettings(SETTINGS_PROJECT_SETTINGS));
    expect(await screen.findByText("Links of a")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Project" }).textContent).toContain("Alpha");
    expect(screen.getByText("/w/alpha")).toBeTruthy();
    expect(screen.queryByText("The project list")).toBeNull();
    await waitFor(() => expect(parts()).toEqual(["Links", "Card", "Page"]));
    const groups = within(screen.getByRole("navigation", { name: "Project settings" }))
      .getAllByRole("group")
      .map((g) => document.getElementById(g.getAttribute("aria-labelledby")!)?.textContent);
    expect(groups).toEqual(["Project", "Demo"]);
    expect(part("Links").getAttribute("aria-current")).toBe("page");
    fireEvent.click(part("Card"));
    expect(await screen.findByText("The card of a.")).toBeTruthy();
    expect(part("Card").getAttribute("aria-current")).toBe("page");
  });

  it("remembers the project chosen last, and starts there next time", async () => {
    show();
    act(() => openSettings(SETTINGS_PROJECT_SETTINGS));
    expect(await screen.findByText("Links of a")).toBeTruthy();
    pickOption("Project", "Beta");
    expect(await screen.findByText("Links of b")).toBeTruthy();
    act(() => closeSettings());
    act(() => openSettings(SETTINGS_PROJECT_SETTINGS));
    expect(await screen.findByText("Links of b")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Project" }).textContent).toContain("Beta");
  });

  it("starts at the first project when the one chosen last is gone", async () => {
    localStorage.setItem("dev-hub.settings.project", JSON.stringify("gone"));
    show();
    act(() => openSettings(SETTINGS_PROJECT_SETTINGS));
    expect(await screen.findByText("Links of a")).toBeTruthy();
  });

  it("names the one project there is", async () => {
    snapshot = { nodes: [two.nodes[0]!] };
    show();
    act(() => openSettings(SETTINGS_PROJECT_SETTINGS));
    expect(await screen.findByText("Links of a")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Project" }).textContent).toContain("Alpha");
  });

  it("says so when there is no project yet, and leads to adding one", () => {
    snapshot = { nodes: [] };
    show();
    act(() => openSettings(SETTINGS_PROJECT_SETTINGS));
    expect(screen.getByText("No projects yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add a project" }));
    expect(getSettings()).toMatchObject({ page: SETTINGS_PROJECTS, item: "add" });
  });

  it("switches project and keeps the part shown", async () => {
    show();
    act(() => openSettings(SETTINGS_PROJECT_SETTINGS, projectSettingsItem("a", "demo.page")));
    expect(await screen.findByText("The page of a.")).toBeTruthy();
    pickOption("Project", "Beta");
    expect(readProjectSettingsItem(getSettings().item)).toEqual({
      project: "b",
      part: "demo.page",
    });
    expect(await screen.findByText("The page of b.")).toBeTruthy();
    expect(screen.getByText("/w/beta")).toBeTruthy();
  });

  it("opens straight at the customisation a feature asks for", async () => {
    show();
    act(() => openCustomisation({ project: "b", feature: "demo", name: "card" }));
    expect(entry("Project settings").getAttribute("aria-current")).toBe("page");
    expect(await screen.findByText("The card of b.")).toBeTruthy();
    expect(part("Card").getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("combobox", { name: "Project" }).textContent).toContain("Beta");
  });

  it("takes a project's item given to Projects (an older link) to Project settings", async () => {
    show();
    act(() => openSettings(SETTINGS_PROJECTS, projectSettingsItem("b", "demo.card")));
    expect(entry("Project settings").getAttribute("aria-current")).toBe("page");
    expect(await screen.findByText("The card of b.")).toBeTruthy();
  });

  it("asks before leaving a part with an unsaved edit", async () => {
    show();
    act(() => openSettings(SETTINGS_PROJECT_SETTINGS, projectSettingsItem("a", "demo.card")));
    fireEvent.click(await screen.findByRole("switch", { name: "Dense" }));
    fireEvent.click(part("Page"));
    expect(await screen.findByText("Discard your unsaved changes?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(readProjectSettingsItem(getSettings().item)?.part).toBe("demo.card");
  });

  it("asks before switching project with an unsaved edit", async () => {
    show();
    act(() => openSettings(SETTINGS_PROJECT_SETTINGS, projectSettingsItem("a", "demo.card")));
    fireEvent.click(await screen.findByRole("switch", { name: "Dense" }));
    pickOption("Project", "Beta");
    expect(await screen.findByText("Discard your unsaved changes?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(readProjectSettingsItem(getSettings().item)?.project).toBe("a");
    pickOption("Project", "Beta");
    fireEvent.click(await screen.findByRole("button", { name: "Discard changes" }));
    expect(readProjectSettingsItem(getSettings().item)).toEqual({
      project: "b",
      part: "demo.card",
    });
    expect(await screen.findByText("The card of b.")).toBeTruthy();
  });

  it("shows the first part when the part asked for isn't there", async () => {
    show();
    act(() => openSettings(SETTINGS_PROJECT_SETTINGS, projectSettingsItem("a", "gone.part")));
    expect(await screen.findByText("Links of a")).toBeTruthy();
    expect(part("Links").getAttribute("aria-current")).toBe("page");
  });

  it("says why the customisations didn't load, and tries again", async () => {
    let fail = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const { project } = JSON.parse((init?.body as string) ?? "{}") as { project?: string };
        if (fail) return Response.json({ ok: false, error: "the server is away" }, { status: 500 });
        const customisations = project ? [item(project, "card", "Card")] : [];
        return Response.json({ ok: true, output: { customisations, features: [] } });
      }),
    );
    show();
    act(() => openSettings(SETTINGS_PROJECT_SETTINGS, projectSettingsItem("a")));
    expect(await screen.findByText("the server is away")).toBeTruthy();
    // The feature's own parts still show.
    expect(screen.getByText("Links of a")).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(parts()).toEqual(["Links", "Card"]));
  });

  it.each([
    ["on a phone", () => (narrow = true)],
    // A mid-size window (T-110): the page beside Settings' own list is too narrow for the
    // parts beside the part; its own width decides, not the window's.
    [
      "on a page too narrow for both columns",
      () => vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600),
    ],
  ])(
    "%s goes one level at a time: the project's parts, then one part, and back",
    async (_, set) => {
      set();
      show();
      act(() => openSettings(SETTINGS_PROJECT_SETTINGS, projectSettingsItem("a")));
      await waitFor(() => expect(parts()).toEqual(["Links", "Card", "Page"]));
      fireEvent.click(part("Card"));
      expect(await screen.findByText("The card of a.")).toBeTruthy();
      expect(screen.queryByRole("navigation", { name: "Project settings" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "All of Alpha's settings" }));
      expect(screen.getByRole("navigation", { name: "Project settings" })).toBeTruthy();
    },
  );

  it("goes one level at a time once the page narrows while open", async () => {
    let resized = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(900);
    show();
    act(() => openSettings(SETTINGS_PROJECT_SETTINGS, projectSettingsItem("a", "demo.card")));
    expect(await screen.findByText("The card of a.")).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Project settings" })).toBeTruthy();
    width.mockReturnValue(600);
    act(() => resized());
    expect(screen.queryByRole("navigation", { name: "Project settings" })).toBeNull();
    expect(screen.getByText("The card of a.")).toBeTruthy();
  });

  it("says how to get a project list when no feature lists the projects", () => {
    features.shellUi.settingsParts = [];
    show();
    act(() => openSettings(SETTINGS_PROJECTS));
    expect(screen.getByText("No project list")).toBeTruthy();
  });
});

describe("a page with an unsaved edit", () => {
  function Draft() {
    useUnsavedSettings(true);
    return <p>A draft</p>;
  }
  const withDraft = () => {
    features.shellUi.settings = [
      { id: "draft", title: "Draft", description: "Edits.", group: "Work", Page: Draft },
    ];
  };

  it("asks before another page replaces it, and stays on Keep editing", async () => {
    withDraft();
    show();
    act(() => openSettings("draft"));
    fireEvent.click(entry("Agents"));
    expect(await screen.findByText("Discard your unsaved changes?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.queryByText("Discard your unsaved changes?")).toBeNull();
    expect(screen.getByText("A draft")).toBeTruthy();
    expect(getSettings()).toMatchObject({ open: true, page: "draft" });
  });

  it("leaves on Discard changes, for where the user asked to go", async () => {
    withDraft();
    show();
    act(() => openSettings("draft"));
    fireEvent.click(entry("Agents"));
    fireEvent.click(await screen.findByRole("button", { name: "Discard changes" }));
    expect(getSettings()).toMatchObject({ open: true, page: "hub.agents" });
    expect(screen.queryByText("A draft")).toBeNull();
    // Nothing unsaved any more: the next move goes straight through.
    fireEvent.click(entry("Features"));
    expect(getSettings().page).toBe("hub.features");
  });

  it("asks before Settings closes too, from Escape or from code", async () => {
    withDraft();
    show();
    act(() => openSettings("draft"));
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Settings" }), { key: "Escape" });
    expect(await screen.findByText("Discard your unsaved changes?")).toBeTruthy();
    expect(getSettings().open).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    act(() => closeSettings());
    fireEvent.click(await screen.findByRole("button", { name: "Discard changes" }));
    expect(getSettings().open).toBe(false);
  });

  it("lets a page that just saved leave without asking", () => {
    withDraft();
    show();
    act(() => openSettings("draft"));
    act(() => openSettings("draft", "saved-item", { discard: true }));
    expect(getSettings()).toMatchObject({ page: "draft", item: "saved-item" });
    expect(screen.queryByText("Discard your unsaved changes?")).toBeNull();
  });
});

describe("focus inside a page", () => {
  function Steps({ item }: SettingsPageProps) {
    return item ? (
      <p>Step {item}</p>
    ) : (
      <button type="button" onClick={() => openSettings("steps", "two")}>
        Next
      </button>
    );
  }
  function Field({ item }: SettingsPageProps) {
    return <input aria-label="Folder" autoFocus={item === "add"} />;
  }

  it("moves to the page's heading when the control that led to an item is gone", () => {
    features.shellUi.settings = [
      { id: "steps", title: "Steps", description: "Two steps.", group: "Work", Page: Steps },
    ];
    show();
    act(() => openSettings("steps"));
    const next = screen.getByRole("button", { name: "Next" });
    next.focus();
    fireEvent.click(next);
    expect(screen.getByText("Step two")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Steps" }));
  });

  it("leaves focus in a field the page focused itself when Settings opens there", () => {
    features.shellUi.settings = [
      { id: "field", title: "Field", description: "A field.", group: "Work", Page: Field },
    ];
    show();
    act(() => openSettings("field", "add"));
    expect(document.activeElement).toBe(screen.getByLabelText("Folder"));
  });

  it("starts on the current page's entry otherwise", () => {
    show();
    act(() => openSettings("hub.agents"));
    expect(document.activeElement).toBe(entry("Agents"));
  });
});

// A feature whose first entry is a page (not one that opens a view).
const withPage = Object.entries(installedUis).find(([, ui]) => ui.settings?.[0]?.Page);

describe("an entry that opens a view", () => {
  const BENCH = { kind: "bench", params: {} };
  function Draft() {
    useUnsavedSettings(true);
    return <p>A draft</p>;
  }
  beforeEach(() => {
    layoutStore.closeView("center");
    features.shellUi.settings = [
      { id: "draft", title: "Draft", description: "Edits.", group: "Work", Page: Draft },
      {
        id: "bench",
        title: "Workbench",
        description: "A working view of its own.",
        group: "Work",
        view: BENCH,
      },
    ];
  });

  it("is listed like a page; choosing it closes Settings and opens the view in the center", () => {
    show();
    act(() => openSettings());
    expect(entries()).toContain("Workbench");
    expect(entry("Workbench").getAttribute("title")).toBe("A working view of its own.");
    fireEvent.click(entry("Workbench"));
    expect(getSettings().open).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(layoutStore.getState().views.center).toEqual(BENCH);
  });

  it("opens the view without showing Settings when asked for from code", () => {
    show();
    act(() => openSettings("bench"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(getSettings().open).toBe(false);
    expect(layoutStore.getState().views.center).toEqual(BENCH);
    // The gear opens Settings on its first page afterwards, not on the entry.
    act(() => openSettings());
    expect(entry("Features").getAttribute("aria-current")).toBe("page");
  });

  it("waits for an unsaved edit's Discard first", async () => {
    show();
    act(() => openSettings("draft"));
    fireEvent.click(entry("Workbench"));
    expect(await screen.findByText("Discard your unsaved changes?")).toBeTruthy();
    expect(layoutStore.getState().views.center).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(getSettings().open).toBe(false);
    expect(layoutStore.getState().views.center).toEqual(BENCH);
  });

  it("opens the view on a phone too, from the list", () => {
    narrow = true;
    show();
    act(() => openSettings());
    fireEvent.click(entry("Workbench"));
    expect(getSettings().open).toBe(false);
    expect(layoutStore.getState().views.center).toEqual(BENCH);
  });
});

describe("a feature's pages", () => {
  it.skipIf(!withPage)("come and go as the feature is switched, without a reload", () => {
    const [path, ui] = withPage!;
    const name = path.split("/").at(-3)!;
    const { id, title } = ui.settings![0]!;
    show();
    act(() => openSettings());
    expect(entries()).not.toContain(title);
    act(() => registerFeatureUis([name]));
    expect(entries()).toContain(title);
    act(() => openSettings(id));
    expect(entry(title).getAttribute("aria-current")).toBe("page");
    // Switched off while its page is shown: the first page takes its place.
    act(() => registerFeatureUis([]));
    expect(entries()).not.toContain(title);
    expect(entry("Features").getAttribute("aria-current")).toBe("page");
  });

  it("every installed feature's page has a title, a line, a group and a unique id", () => {
    const pages = Object.values(installedUis).flatMap((ui) => ui.settings ?? []);
    for (const page of pages) {
      expect(page.title, page.id).toBeTruthy();
      expect(page.description, page.id).toMatch(/\.$/);
      expect(page.group, page.id).toBeTruthy();
      expect(page.id.startsWith("hub."), page.id).toBe(false);
      // Its content, or the view it opens: one of the two.
      expect(Boolean(page.Page) !== Boolean(page.view), page.id).toBe(true);
    }
    expect(new Set(pages.map((p) => p.id)).size).toBe(pages.length);
  });
});

describe("on a phone", () => {
  beforeEach(() => {
    narrow = true;
  });

  it("shows the navigation first, then the page with a way back, moving focus with it", () => {
    withPages();
    show();
    act(() => openSettings());
    expect(entries()).toContain("Demo things");
    expect(screen.queryByRole("region")).toBeNull();
    fireEvent.click(entry("Demo things"));
    expect(screen.queryByRole("navigation", { name: "Settings pages" })).toBeNull();
    expect(screen.getByText("Demo page")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Demo things" }));
    fireEvent.click(screen.getByRole("button", { name: "All settings" }));
    expect(screen.queryByText("Demo page")).toBeNull();
    expect(document.activeElement).toBe(entry("Demo things"));
  });

  it("opens straight on a page asked for from code", () => {
    withPages();
    show();
    act(() => openSettings("demo"));
    expect(screen.getByText("Demo page")).toBeTruthy();
    expect(screen.getByRole("button", { name: "All settings" })).toBeTruthy();
  });
});
