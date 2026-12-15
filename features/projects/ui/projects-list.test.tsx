// @vitest-environment happy-dom
// The project list in Settings: a part of the shell's Projects page, with
// adding, editing a project's link (name, folder, hidden), removing in two
// steps, and each row opening its project's Project settings.

import {
  SETTINGS_PROJECT_SETTINGS,
  SETTINGS_PROJECTS,
  closeSettings,
  getSettings,
  projectSettingsItem,
} from "@dev-hub/core/client";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import ui from "./index.tsx";
import { ProjectsList } from "./ProjectsList.tsx";
import { projectsTree } from "./tree.ts";

const hub = vi.hoisted(() => ({
  projects: [] as { id: string; name: string; path: string; hidden: boolean }[],
  calls: [] as [string, unknown][],
  fail: new Map<string, string>(),
}));

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string, input: unknown) => {
      hub.calls.push([name, input]);
      const failure = hub.fail.get(name);
      if (failure) throw new Error(failure);
      if (name === "projects.list") return { projects: hub.projects };
      if (name === "projects.update" || name === "projects.setHidden") {
        const { id, ...change } = input as { id: string };
        const project = { ...hub.projects.find((p) => p.id === id)!, ...change };
        hub.projects = hub.projects.map((p) => (p.id === id ? project : p));
        return { project };
      }
      if (name === "projects.add") {
        return { project: { id: "new", name: "gamma", path: "/w/gamma", hidden: false } };
      }
      return {};
    },
    listenToHub: () => () => {},
  };
});

beforeEach(() => {
  hub.calls = [];
  hub.fail.clear();
  hub.projects = [{ id: "p1", name: "alpha", path: "/w/alpha", hidden: false }];
});
afterEach(() => {
  cleanup();
  act(() => closeSettings());
});

const ctx = { pane: "center" as const, view: null, views: { center: null, right: null } };

it("is a part of the shell's Projects page, with no sidebar section", () => {
  expect(ui.settingsParts?.map((p) => [p.page, p.id])).toEqual([
    [SETTINGS_PROJECTS, "projects.list"],
  ]);
  expect(ui.sidebar).toBeUndefined();
  ui.commands?.find((c) => c.id === "projects.manage")?.run(ctx);
  expect(getSettings()).toEqual({ open: true, page: SETTINGS_PROJECTS, item: undefined });
  ui.commands?.find((c) => c.id === "projects.add")?.run(ctx);
  expect(getSettings()).toEqual({ open: true, page: SETTINGS_PROJECTS, item: "add" });
});

it("lists the projects and adds a folder through projects.add", async () => {
  render(<ProjectsList />);
  expect(await screen.findByText("alpha")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Add a folder"), { target: { value: "~/w/gamma" } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(await screen.findByText("gamma")).toBeTruthy();
  expect(hub.calls).toContainEqual(["projects.add", { path: "~/w/gamma" }]);
});

it("puts focus in the folder field when asked to add", async () => {
  render(<ProjectsList item="add" />);
  expect(document.activeElement).toBe(screen.getByLabelText("Add a folder"));
});

it("removes a project only after a confirmation", async () => {
  render(<ProjectsList />);
  fireEvent.click(await screen.findByRole("button", { name: "Remove alpha" }));
  expect(hub.calls.some(([name]) => name === "projects.remove")).toBe(false);
  fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
  await waitFor(() => expect(screen.queryByText("alpha")).toBeNull());
  expect(hub.calls).toContainEqual(["projects.remove", { id: "p1" }]);
});

it("opens a project's settings from its row, on Project settings", async () => {
  render(<ProjectsList />);
  fireEvent.click(await screen.findByRole("button", { name: "Settings for alpha" }));
  expect(getSettings()).toEqual({
    open: true,
    page: SETTINGS_PROJECT_SETTINGS,
    item: projectSettingsItem("p1"),
  });
});

it("edits a project's name and folder through projects.update, and hides it", async () => {
  render(<ProjectsList />);
  fireEvent.click(await screen.findByRole("button", { name: "Edit alpha" }));
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Alpha app" } });
  fireEvent.change(screen.getByLabelText("Folder"), { target: { value: "/w/alpha-2" } });
  fireEvent.click(screen.getByRole("switch", { name: "Hidden" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(hub.calls).toContainEqual([
      "projects.update",
      { id: "p1", name: "Alpha app", path: "/w/alpha-2" },
    ]),
  );
  await waitFor(() =>
    expect(hub.calls).toContainEqual(["projects.setHidden", { id: "p1", hidden: true }]),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  // Hidden now: it folds under the list's hidden ones.
  expect(screen.queryByText("Alpha app")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show 1 hidden project" }));
  expect(screen.getByText("Alpha app")).toBeTruthy();
  expect(screen.getByText("/w/alpha-2")).toBeTruthy();
});

it("calls nothing for a save that changes nothing, and shows a refusal in the dialog", async () => {
  render(<ProjectsList />);
  fireEvent.click(await screen.findByRole("button", { name: "Edit alpha" }));
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(hub.calls.filter(([name]) => name !== "projects.list")).toEqual([]);
  hub.fail.set("projects.update", "there is no folder at /nope");
  fireEvent.click(screen.getByRole("button", { name: "Edit alpha" }));
  fireEvent.change(await screen.findByLabelText("Folder"), { target: { value: "/nope" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("there is no folder at /nope")).toBeTruthy();
  expect(screen.getByRole("dialog")).toBeTruthy();
});

it("loads hidden projects too, folded away until asked for", async () => {
  hub.projects = [...hub.projects, { id: "lead", name: "lead", path: "/h/lead", hidden: true }];
  render(<ProjectsList />);
  expect(await screen.findByText("alpha")).toBeTruthy();
  expect(hub.calls).toContainEqual(["projects.list", { includeHidden: true }]);
  expect(screen.queryByText("/h/lead")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show 1 hidden project" }));
  expect(screen.getByText("/h/lead")).toBeTruthy();
});

it("adds no part of its own to a project's settings: the link is edited on the list", () => {
  expect(ui.projectSettings).toBeUndefined();
});

it("puts the project's settings and the list in each project's sidebar menu", () => {
  const actions = projectsTree.rootActions![0]!.actions("p1");
  const items = actions.flatMap((a) => (a.type === "item" ? [a] : []));
  expect(items.slice(-2).map((a) => a.label)).toEqual(["Project settings…", "Manage projects…"]);
  items.at(-2)!.onSelect();
  expect(getSettings()).toMatchObject({
    page: SETTINGS_PROJECT_SETTINGS,
    item: projectSettingsItem("p1"),
  });
});

it("shows the empty state, and an error with a retry", async () => {
  hub.projects = [];
  hub.fail.set("projects.list", "the server is away");
  render(<ProjectsList />);
  expect(await screen.findByText(/the server is away/i)).toBeTruthy();
  hub.fail.clear();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("No projects yet")).toBeTruthy();
});
