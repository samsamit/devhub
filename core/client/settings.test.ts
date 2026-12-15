import { afterEach, expect, it, vi } from "vite-plus/test";
import { openCustomisation, projectLabel } from "./customisations.ts";
import { collectFeatureUis } from "./discovery.ts";
import { defineFeatureUi, type SettingsPage } from "./feature-ui.ts";
import {
  SETTINGS_PROJECT_SETTINGS,
  SETTINGS_PROJECTS,
  closeSettings,
  getSettings,
  openSettings,
  projectSettingsItem,
  readProjectSettingsItem,
  subscribeSettings,
} from "./settings.ts";

afterEach(() => {
  closeSettings({ discard: true });
});

const page = (id: string, order?: number, group = "General"): SettingsPage => ({
  id,
  title: id,
  description: `About ${id}.`,
  group,
  order,
  Page: () => null,
});
const path = (name: string) => `../../features/${name}/ui/index.tsx`;

it("opens Settings at a page, and at one item of it", () => {
  const heard = vi.fn();
  const stop = subscribeSettings(heard);
  expect(getSettings()).toEqual({ open: false, page: null, item: undefined });
  openSettings("schedules", "s1");
  expect(getSettings()).toEqual({ open: true, page: "schedules", item: "s1" });
  openSettings("schedules");
  expect(getSettings()).toEqual({ open: true, page: "schedules", item: undefined });
  expect(heard).toHaveBeenCalledTimes(2);
  stop();
});

it("opens with no page named, leaving the choice to the shell, and closes", () => {
  openSettings("lead");
  openSettings();
  expect(getSettings()).toEqual({ open: true, page: null, item: undefined });
  closeSettings();
  expect(getSettings().open).toBe(false);
});

it("keeps the same state object while nothing changes", () => {
  openSettings("lead", "notes");
  const before = getSettings();
  openSettings("lead", "notes");
  expect(getSettings()).toBe(before);
});

it("names a project's settings, and one part of them, in the Projects page's item", () => {
  expect(readProjectSettingsItem(projectSettingsItem("p1"))).toEqual({ project: "p1" });
  expect(readProjectSettingsItem(projectSettingsItem("p:1", "tickets.card"))).toEqual({
    project: "p:1",
    part: "tickets.card",
  });
  // The list's own items aren't a project.
  expect(readProjectSettingsItem("add")).toBeNull();
  expect(readProjectSettingsItem(undefined)).toBeNull();
});

it("sends a project's item on the Projects page to Project settings, the list's own items not", () => {
  openSettings(SETTINGS_PROJECTS, projectSettingsItem("p1", "tickets.card"));
  expect(getSettings()).toEqual({
    open: true,
    page: SETTINGS_PROJECT_SETTINGS,
    item: projectSettingsItem("p1", "tickets.card"),
  });
  openSettings(SETTINGS_PROJECTS, "add");
  expect(getSettings()).toEqual({ open: true, page: SETTINGS_PROJECTS, item: "add" });
});

it("opens a project's settings at a customisation when a feature asks for one", () => {
  openCustomisation({ project: "p1", label: "Alpha", feature: "demo", name: "card" });
  expect(getSettings()).toMatchObject({ open: true, page: SETTINGS_PROJECT_SETTINGS });
  expect(readProjectSettingsItem(getSettings().item)).toEqual({
    project: "p1",
    part: "demo.card",
  });
  // The label stands in for a project the shell can't name itself.
  expect(projectLabel("p1")).toBe("Alpha");
  openCustomisation({ project: "p2" });
  expect(readProjectSettingsItem(getSettings().item)).toEqual({ project: "p2" });
  expect(projectLabel("p2")).toBeUndefined();
});

it("collects the enabled features' settings pages by order, then the enabled list's order", () => {
  const ui = collectFeatureUis(
    {
      [path("a")]: defineFeatureUi({ settings: [page("a1", 20), page("a2")] }),
      [path("b")]: defineFeatureUi({ settings: [page("b1", 20), page("b2", 5)] }),
      [path("off")]: defineFeatureUi({ settings: [page("off1", -5)] }),
    },
    ["b", "a"],
  );
  expect(ui.settings.map((p) => p.id)).toEqual(["a2", "b2", "b1", "a1"]);
});

it("keeps the first page when two claim an id, and refuses the shell's own ids", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const first = page("same");
  const ui = collectFeatureUis(
    {
      [path("a")]: defineFeatureUi({ settings: [first, page("hub.features")] }),
      [path("b")]: defineFeatureUi({ settings: [page("same")] }),
    },
    ["a", "b"],
  );
  expect(ui.settings).toEqual([first]);
  expect(warn).toHaveBeenCalledTimes(2);
  warn.mockRestore();
});

it("collects the parts features add to the shell's own pages, by order", () => {
  const List = () => null;
  const Extra = () => null;
  const ui = collectFeatureUis(
    {
      [path("a")]: defineFeatureUi({
        settingsParts: [{ page: SETTINGS_PROJECTS, id: "a.extra", order: 10, Part: Extra }],
      }),
      [path("b")]: defineFeatureUi({
        settingsParts: [{ page: SETTINGS_PROJECTS, id: "b.list", Part: List }],
      }),
      [path("off")]: defineFeatureUi({
        settingsParts: [{ page: SETTINGS_PROJECTS, id: "off", Part: () => null }],
      }),
    },
    ["a", "b"],
  );
  expect(ui.settingsParts.map((p) => p.id)).toEqual(["b.list", "a.extra"]);
  expect(collectFeatureUis({}, []).settingsParts).toEqual([]);
});

it("collects project settings parts with their feature, and previews by feature and name", () => {
  const General = () => null;
  const Link = () => null;
  const Preview = () => null;
  const ui = collectFeatureUis(
    {
      [path("a")]: defineFeatureUi({
        projectSettings: [{ id: "a.link", title: "Link", order: 10, Part: Link }],
        customisationPreviews: [{ name: "card", Preview }],
      }),
      [path("b")]: defineFeatureUi({
        projectSettings: [{ id: "b.general", title: "General", group: "Project", Part: General }],
      }),
      [path("off")]: defineFeatureUi({
        projectSettings: [{ id: "off.x", title: "X", Part: () => null }],
        customisationPreviews: [{ name: "page", Preview }],
      }),
    },
    ["a", "b"],
  );
  expect(ui.projectSettings.map((p) => [p.id, p.feature])).toEqual([
    ["b.general", "b"],
    ["a.link", "a"],
  ]);
  expect([...ui.previews.keys()]).toEqual(["a.card"]);
});
