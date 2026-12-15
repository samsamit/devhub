// @vitest-environment happy-dom
// The add form's folder browser: it opens at home (or the typed path), moves
// with the list, the breadcrumb, Up and keys, marks repos and projects, says
// when a folder can't be read, and "Choose this folder" adds the folder open.

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { FolderListing } from "../folders.ts";
import { ProjectsList } from "./ProjectsList.tsx";

const hub = vi.hoisted(() => ({
  calls: [] as [string, Record<string, unknown>][],
  // A small POSIX tree: each folder's subfolders.
  tree: {
    "/": ["home"],
    "/home": ["ada"],
    "/home/ada": [".config", "notes", "work"],
    "/home/ada/notes": [],
    "/home/ada/work": ["repo", "added"],
    "/home/ada/work/repo": [],
    "/home/ada/work/added": [],
  } as Record<string, string[]>,
  locked: new Set<string>(),
}));

function listing(path: string, showHidden: boolean): FolderListing {
  const parent = path === "/" ? null : path.slice(0, path.lastIndexOf("/")) || "/";
  const crumbs = [];
  for (let at: string | null = path; at !== null;) {
    crumbs.unshift({ name: at === "/" ? "/" : at.slice(at.lastIndexOf("/") + 1), path: at });
    at = at === "/" ? null : at.slice(0, at.lastIndexOf("/")) || "/";
  }
  if (hub.locked.has(path)) {
    return {
      path,
      parent,
      crumbs,
      folders: [],
      truncated: false,
      unreadable: `dev-hub isn't allowed to read ${path}`,
    };
  }
  const folders = (hub.tree[path] ?? [])
    .filter((name) => showHidden || !name.startsWith("."))
    .map((name) => ({
      name,
      path: `${path === "/" ? "" : path}/${name}`,
      hidden: name.startsWith("."),
      git: name === "repo",
      project: name === "added",
    }));
  return { path, parent, crumbs, folders, truncated: false };
}

vi.mock("@dev-hub/core/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@dev-hub/core/client")>();
  return {
    ...real,
    callVerb: async (name: string, input: Record<string, unknown>) => {
      hub.calls.push([name, input]);
      if (name === "projects.list") return { projects: [] };
      if (name === "projects.browse") {
        const path = (input.path as string | undefined) ?? "/home/ada";
        if (!(path in hub.tree)) throw new Error(`there is no folder at ${path}`);
        return listing(path, Boolean(input.showHidden));
      }
      if (name === "projects.add") {
        const path = input.path as string;
        return { project: { id: "new", name: path.split("/").pop(), path, hidden: false } };
      }
      return {};
    },
    listenToHub: () => () => {},
  };
});

beforeEach(() => {
  hub.calls = [];
  hub.locked.clear();
});
afterEach(cleanup);

const browses = () => hub.calls.filter(([name]) => name === "projects.browse").map(([, i]) => i);

async function openBrowser() {
  render(<ProjectsList />);
  fireEvent.click(await screen.findByRole("button", { name: /browse/i }));
  const dialog = await screen.findByRole("dialog", { name: "Choose a folder" });
  await within(dialog).findByText("work");
  return dialog;
}

const option = (dialog: HTMLElement, name: string) =>
  within(dialog).getByRole("option", { name: new RegExp(`^${name}`) });

it("opens at the home folder, listing its folders without hidden ones until asked", async () => {
  const dialog = await openBrowser();
  // Focus starts in the filter, so typing and arrows work at once.
  expect(document.activeElement).toBe(within(dialog).getByPlaceholderText("Filter folders…"));
  expect(browses()[0]).toEqual({ showHidden: false });
  expect(within(dialog).queryByText(".config")).toBeNull();
  expect(within(dialog).getByText("notes")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("switch"));
  expect(await within(dialog).findByText(".config")).toBeTruthy();
  expect(browses().at(-1)).toEqual({ showHidden: true });
});

it("enters a folder, marks repos and projects, and goes up by button, key and breadcrumb", async () => {
  const dialog = await openBrowser();
  fireEvent.click(option(dialog, "work"));
  await within(dialog).findByText("repo");
  expect(within(option(dialog, "repo")).getByText("git")).toBeTruthy();
  expect(within(option(dialog, "added")).getByText("Project")).toBeTruthy();

  fireEvent.click(within(dialog).getByRole("button", { name: "Up one folder" }));
  await within(dialog).findByText("notes");

  // Enter opens the highlighted folder; Backspace in the empty filter goes up.
  const filter = within(dialog).getByPlaceholderText("Filter folders…");
  fireEvent.change(filter, { target: { value: "wor" } });
  fireEvent.keyDown(filter, { key: "Enter" });
  await within(dialog).findByText("repo");
  // A held key (repeat) doesn't climb; a fresh press does, and so does Alt+Up.
  fireEvent.keyDown(filter, { key: "Backspace", repeat: true });
  expect(within(dialog).queryByText("notes")).toBeNull();
  fireEvent.keyDown(filter, { key: "Backspace" });
  await within(dialog).findByText("notes");
  fireEvent.keyDown(filter, { key: "ArrowUp", altKey: true });
  await within(dialog).findByText("ada");
  fireEvent.click(option(dialog, "ada"));
  await within(dialog).findByText("notes");

  // The breadcrumb jumps straight to a folder above.
  fireEvent.click(within(dialog).getByRole("button", { name: "home" }));
  await within(dialog).findByText("ada");
  expect(browses().at(-1)).toEqual({ path: "/home", showHidden: false });
});

it("starts at the typed path, or home when that can't be listed", async () => {
  render(<ProjectsList />);
  fireEvent.change(await screen.findByLabelText("Add a folder"), {
    target: { value: "/home/ada/work" },
  });
  fireEvent.click(screen.getByRole("button", { name: /browse/i }));
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByText("repo")).toBeTruthy();
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  fireEvent.change(screen.getByLabelText("Add a folder"), { target: { value: "/nowhere" } });
  fireEvent.click(screen.getByRole("button", { name: /browse/i }));
  const again = await screen.findByRole("dialog");
  expect(await within(again).findByText("notes")).toBeTruthy();
  expect(within(again).getByRole("status").textContent).toMatch(
    /Couldn't open the typed path \(there is no folder at \/nowhere\)/,
  );
});

it("says when a folder can't be read, and still lets you go up", async () => {
  hub.locked.add("/home/ada/notes");
  const dialog = await openBrowser();
  fireEvent.click(option(dialog, "notes"));
  expect(await within(dialog).findByText(/isn't allowed to read/)).toBeTruthy();
  // A folder dev-hub can't read isn't offered as a project.
  expect(within(dialog).getByRole("button", { name: "Choose this folder" })).toHaveProperty(
    "disabled",
    true,
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Up one folder" }));
  expect(await within(dialog).findByText("work")).toBeTruthy();
});

it("adds the folder open now with Choose this folder, and closes", async () => {
  const dialog = await openBrowser();
  fireEvent.click(option(dialog, "work"));
  await within(dialog).findByText("repo");
  fireEvent.click(within(dialog).getByRole("button", { name: "Choose this folder" }));
  await waitFor(() =>
    expect(hub.calls).toContainEqual(["projects.add", { path: "/home/ada/work" }]),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("chooses with Mod+Enter from the keyboard", async () => {
  const dialog = await openBrowser();
  const filter = within(dialog).getByPlaceholderText("Filter folders…");
  fireEvent.keyDown(filter, { key: "Enter", metaKey: true });
  await waitFor(() => expect(hub.calls).toContainEqual(["projects.add", { path: "/home/ada" }]));
});

it("shows a folder that fails to list with its error and a retry", async () => {
  const dialog = await openBrowser();
  const notes = hub.tree["/home/ada/notes"]!;
  delete hub.tree["/home/ada/notes"];
  try {
    fireEvent.click(option(dialog, "notes"));
    expect(await within(dialog).findByText("there is no folder at /home/ada/notes")).toBeTruthy();
  } finally {
    hub.tree["/home/ada/notes"] = notes;
  }
  fireEvent.click(within(dialog).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(within(dialog).queryByRole("button", { name: "Retry" })).toBeNull());
  expect(browses().at(-1)).toEqual({ path: "/home/ada/notes", showHidden: false });
});
