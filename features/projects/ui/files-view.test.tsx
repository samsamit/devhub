// @vitest-environment happy-dom
// The files view (docs/specs/file-view.md 5 and 6): the tree opens folder by folder, the filter
// takes its place, a file chosen is the pane's next view, and a narrow pane shows one side at a time.

import { layoutStore, openView, paneBack, type ViewRef } from "@dev-hub/core/client";
import { TooltipProvider } from "@dev-hub/core/ui";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { TreeEntry } from "../tree.ts";
import ui from "./index.tsx";
import { filesView, fileView } from "./lines.ts";
import { forgetTrees } from "./tree-data.ts";

const hub = vi.hoisted(() => ({
  folders: {} as Record<string, unknown[]>,
  truncated: false,
  reads: [] as string[],
  fail: new Map<string, string>(),
  fileReads: 0,
}));
vi.mock("@dev-hub/core/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dev-hub/core/client")>()),
  listenToHub: () => () => {},
  callVerb: async (name: string, input: { path?: string; query?: string }) => {
    const path = input.path ?? "";
    if (name === "projects.list") {
      return { projects: [{ id: "p1", name: "alpha", path: "/w", hidden: false }] };
    }
    if (name === "projects.folder") {
      hub.reads.push(path);
      const failure = hub.fail.get(path);
      if (failure) throw new Error(failure);
      return { entries: hub.folders[path] ?? [], truncated: hub.truncated };
    }
    if (name === "projects.files") {
      const failure = hub.fail.get("filter");
      if (failure) throw new Error(failure);
      const all = ["src/deep/b.ts", "README.md"].filter((p) => p.includes(input.query!));
      return {
        files: [{ path: "src/deep", kind: "dir" }, ...all.map((p) => ({ path: p, kind: "file" }))],
      };
    }
    if (name === "projects.readFile") {
      hub.fileReads++;
      return { path, absolute: `/w/${path}`, size: 3, text: `text of ${path}`, binary: false };
    }
    return { opens: "here", command: null, editor: null, source: null, presets: [] };
  },
}));

const entry = (path: string, kind: TreeEntry["kind"] = "file"): TreeEntry => ({
  name: path.split("/").at(-1)!,
  path,
  kind,
});

/** The right pane, as the shell shows it: keyed by what the view says makes it another. */
function RightPane() {
  const ref = useSyncExternalStore(
    layoutStore.subscribe,
    () => layoutStore.getState().views.right,
  ) as ViewRef;
  const view = ui.views!.find((v) => v.kind === ref.kind)!;
  return (
    <TooltipProvider>
      <view.View
        key={JSON.stringify([ref.kind, view.key?.(ref.params) ?? ref.params])}
        params={ref.params}
        pane="right"
      />
    </TooltipProvider>
  );
}
const show = (view: ViewRef) => {
  openView(view, "right");
  return render(<RightPane />);
};
const row = (name: string | RegExp) => screen.findByRole("button", { name, hidden: true });
const shown = () => layoutStore.getState().views.right!.params;
const filter = () => screen.getByLabelText<HTMLInputElement>("Find a file by name");
const type = (value: string) => fireEvent.change(filter(), { target: { value } });
const treeHidden = async (name: string) => (await row(name)).closest("[hidden]") !== null;

let width = 1000;
beforeEach(() => {
  forgetTrees();
  width = 1000;
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => width);
  hub.folders = {
    "": [entry("src", "dir"), entry("README.md"), entry("out", "link")],
    src: [entry("src/deep", "dir"), entry("src/a.ts")],
    "src/deep": [entry("src/deep/b.ts")],
  };
  hub.truncated = false;
  hub.reads = [];
  hub.fail.clear();
  hub.fileReads = 0;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("reads a folder when it is first opened, and keeps it for the next file and visit", async () => {
  const { unmount } = show(filesView("p1"));
  const src = await row("src");
  expect(hub.reads).toEqual([""]);
  expect(screen.getByText("Pick a file in the tree to read it here.")).toBeTruthy();
  fireEvent.click(src);
  fireEvent.click(await row("a.ts"));
  expect(await screen.findByText("text of src/a.ts")).toBeTruthy();
  expect((await row("a.ts")).getAttribute("aria-current")).toBe("true");
  expect(hub.reads).toEqual(["", "src"]);
  unmount();
  render(<RightPane />);
  // At once, from what was kept, while the open folders are read again.
  expect(screen.getByRole("button", { name: "a.ts" })).toBeTruthy();
  expect(hub.reads).toEqual(["", "src", "", "src"]);
});

it("makes each file an entry in the pane's history", async () => {
  show(filesView("p1", "README.md"));
  fireEvent.click(await row("src"));
  fireEvent.click(await row("a.ts"));
  expect(shown()).toEqual({ project: "p1", path: "src/a.ts" });
  act(() => paneBack("right"));
  expect(await screen.findByText("text of README.md")).toBeTruthy();
  expect((await row("README.md")).getAttribute("aria-current")).toBe("true");
  expect((await row("a.ts")).getAttribute("aria-current")).toBeNull();
  // Back restores the marked region's scroll: the file's, not the tree's.
  expect(screen.getByText("text of README.md").closest("[data-main-region]")).toBeTruthy();
  expect((await row("README.md")).closest("[data-main-region]")).toBeNull();
});

it("doesn't follow a link, and says when a folder is cut short, empty or can't be read", async () => {
  hub.truncated = true;
  hub.folders.src = [];
  show(filesView("p1"));
  const link = await row(/^out/);
  fireEvent.click(link);
  expect(link.getAttribute("aria-disabled")).toBe("true");
  expect(shown()).toEqual({ project: "p1" });
  expect(screen.getByText(/Only the first 3 are shown/)).toBeTruthy();
  fireEvent.click(await row("src"));
  expect(await screen.findByText(/No files to show/)).toBeTruthy();
  hub.fail.set("", "no such folder");
  fireEvent.click(screen.getByRole("button", { name: "Refresh the files" }));
  expect((await screen.findByRole("alert")).textContent).toContain("No such folder");
  // What was there stays beside the reason.
  expect(await row("README.md")).toBeTruthy();
  hub.fail.clear();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(document.activeElement).toBe(filter());
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

it("lists matching files in place of the tree; Enter opens the best, Escape brings the tree back", async () => {
  show(filesView("p1"));
  await row("src");
  type("README");
  expect(await screen.findByText("1 file")).toBeTruthy();
  type("b.ts");
  // Pressed before the answer is here: opens once it is, and not what was found before.
  fireEvent.keyDown(filter(), { key: "Enter" });
  expect(shown()).toEqual({ project: "p1" });
  await waitFor(() => expect(shown()).toEqual({ project: "p1", path: "src/deep/b.ts" }));
  expect(screen.getByText("1 file")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "src" })).toBeNull();
  fireEvent.keyDown(filter(), { key: "Escape" });
  expect(filter().value).toBe("");
  // The tree has opened down to the file.
  expect((await row("b.ts")).getAttribute("aria-current")).toBe("true");
});

it("shows one side at a time on a narrow pane: the file chosen, or the tree", async () => {
  width = 400;
  show(filesView("p1"));
  expect(await treeHidden("README.md")).toBe(false);
  fireEvent.click(await row("README.md"));
  expect(await treeHidden("README.md")).toBe(true);
  const file = await screen.findByText("text of README.md");
  expect(file.closest(".hidden")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Files" }));
  expect(await treeHidden("README.md")).toBe(false);
  expect(file.closest(".hidden")).toBeTruthy();
  // Back to where no file was chosen there is only the tree to show.
  fireEvent.click(screen.getByRole("button", { name: "Files" }));
  act(() => paneBack("right"));
  expect(await treeHidden("README.md")).toBe(false);
});

it("opens from a file's own view at its lines, the tree in sight", async () => {
  width = 400;
  show(fileView("p1", "src/a.ts", { from: 1, to: 1 }));
  fireEvent.click(await screen.findByRole("button", { name: "Browse files" }));
  expect(layoutStore.getState().views.right).toEqual({
    kind: "projects.files",
    params: { project: "p1", path: "src/a.ts", line: "1" },
  });
  expect(await treeHidden("a.ts")).toBe(false);
  // Another file starts with no lines marked, though the view stays.
  fireEvent.click(await row("README.md"));
  const heading = () => screen.getByRole("heading", { hidden: true }).textContent;
  await waitFor(() => expect(heading()).toBe("README.md"));
  expect(screen.queryByText(/Cited/)).toBeNull();
});

it("opens what was clicked since Enter was pressed, not the best match", async () => {
  show(filesView("p1"));
  await row("src");
  type("README");
  expect(await screen.findByText("1 file")).toBeTruthy();
  type("b.ts");
  fireEvent.keyDown(filter(), { key: "Enter" });
  fireEvent.click(await row("README.md"));
  expect(await row(/^b.ts/)).toBeTruthy();
  expect(shown()).toEqual({ project: "p1", path: "README.md" });
});

it("says when no file matches and when the search fails, with a retry", async () => {
  show(filesView("p1"));
  type("zzz");
  expect(await screen.findByText("No file matches.")).toBeTruthy();
  hub.fail.set("filter", "git couldn't list");
  type("README");
  expect((await screen.findByRole("alert")).textContent).toContain("Git couldn't list");
  hub.fail.clear();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("1 file")).toBeTruthy();
});

it("reads the open file again on Refresh, its text staying meanwhile", async () => {
  show(filesView("p1", "README.md"));
  await screen.findByText("text of README.md");
  fireEvent.click(screen.getByRole("button", { name: "Refresh the files" }));
  expect(screen.getByText("text of README.md")).toBeTruthy();
  await waitFor(() => expect(hub.fileReads).toBe(2));
});

it("offers the tree back when it was left hidden and no file is chosen", async () => {
  show(filesView("p1"));
  fireEvent.click(await screen.findByRole("button", { name: "Hide the file tree" }));
  fireEvent.click(await screen.findByText("Show the file tree", { selector: "button" }));
  expect(await treeHidden("README.md")).toBe(false);
});
