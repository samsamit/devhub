// @vitest-environment happy-dom
// Where files open (docs/specs/file-view.md 2): a file chip and the project's menu follow the
// setting, a failed editor shows the file here, and Settings → Files edits it.

import {
  closeSettings,
  getSettings,
  layoutStore,
  MentionScopeProvider,
  setMentions,
} from "@dev-hub/core/client";
import { Markdown } from "@dev-hub/core/ui";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { EditorSetting } from "../editor.ts";
import { editorFailure, loadEditor, openInEditor } from "./editor-data.ts";
import { FilesSettings } from "./FilesSettings.tsx";
import { FileView } from "./FileView.tsx";
import ui from "./index.tsx";
import { forgetPathInfos, projectsMentions } from "./mentions.tsx";
import { projectsTree } from "./tree.ts";

const hub = vi.hoisted(() => ({
  setting: {} as EditorSetting,
  calls: [] as [string, unknown][],
  fail: new Map<string, string>(),
  emit: new Set<(event: object) => void>(),
}));
vi.mock("@dev-hub/core/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dev-hub/core/client")>()),
  listenToHub: ({ onEvent }: { onEvent: (event: object) => void }) => {
    hub.emit.add(onEvent);
    return () => hub.emit.delete(onEvent);
  },
  callVerb: async (name: string, input: Partial<EditorSetting>) => {
    hub.calls.push([name, input]);
    const failure = hub.fail.get(name);
    if (failure) throw new Error(failure);
    if (name === "projects.list") {
      return { projects: [{ id: "p1", name: "alpha", path: "/w/alpha", hidden: false }] };
    }
    if (name === "projects.pathInfo") return { path: "/w", exists: true, kind: "file", size: 3 };
    if (name === "projects.readFile") {
      return { path: "src/a.ts", absolute: "/w/a.ts", size: 3, text: "one\ntwo", binary: false };
    }
    if (name === "projects.setEditor") {
      hub.setting = { ...hub.setting, ...input, editor: "Zed", source: "setting" };
      return hub.setting;
    }
    if (name === "projects.editor") {
      return {
        ...hub.setting,
        presets: [
          { id: "code", name: "VS Code", command: ["/bin/code", "-g", "{path}:{line}"] },
          { id: "zed", name: "Zed", command: null },
        ],
      };
    }
    return {};
  },
}));

const opened = () => hub.calls.filter(([name]) => name === "projects.openInEditor");
const zed: EditorSetting = {
  opens: "editor",
  command: ["/bin/zed", "{path}"],
  editor: "Zed",
  source: "setting",
};
const none: EditorSetting = { opens: "here", command: null, editor: null, source: null };

beforeEach(() => {
  hub.calls = [];
  hub.fail.clear();
  hub.setting = none;
  forgetPathInfos();
  setMentions(projectsMentions);
  layoutStore.closeView("right");
});
afterEach(() => {
  cleanup();
  editorFailure.set(null);
  act(() => closeSettings({ discard: true }));
});

describe("a file chip", () => {
  const chip = async (name: RegExp) => {
    render(
      <MentionScopeProvider project="p1">
        <Markdown text="See [it](devhub:file/src/a.ts:L2-L3)." />
      </MentionScopeProvider>,
    );
    return screen.findByRole("button", { name });
  };

  it("opens the editor at the line when files open there, and Alt-click shows it here", async () => {
    hub.setting = zed;
    const button = await chip(/in Zed/);
    fireEvent.click(button);
    expect(opened()).toEqual([["projects.openInEditor", { id: "p1", path: "src/a.ts", line: 2 }]]);
    expect(layoutStore.getState().views.right).toBeNull();
    fireEvent.click(button, { altKey: true });
    expect(layoutStore.getState().views.center?.kind).toBe("projects.file");
    expect(opened()).toHaveLength(1);
  });

  it("previews here otherwise, and its menu still offers the editor", async () => {
    hub.setting = { ...zed, opens: "here" };
    const button = await chip(/Preview/);
    fireEvent.click(button);
    expect(layoutStore.getState().views.right?.kind).toBe("projects.file");
    fireEvent.contextMenu(button);
    const items = await screen.findAllByRole("menuitem");
    expect(items[0]!.textContent).toContain("Open on the right");
    fireEvent.click(screen.getByRole("menuitem", { name: "Open in Zed" }));
    expect(opened()).toHaveLength(1);
  });

  it("follows the setting as it changes, the click's way first in its menu", async () => {
    hub.setting = { ...zed, opens: "here" };
    await chip(/Preview/);
    act(() => hub.emit.forEach((send) => send({ type: "projects.editor", ...zed })));
    const button = await screen.findByRole("button", { name: /in Zed/ });
    fireEvent.contextMenu(button);
    expect((await screen.findAllByRole("menuitem"))[0]!.textContent).toBe("Open in Zed");
  });

  it("shows the file here with the reason when the editor fails", async () => {
    hub.setting = zed;
    hub.fail.set("projects.openInEditor", "Zed stopped with exit code 4");
    fireEvent.click(await chip(/in Zed/));
    await waitFor(() => expect(layoutStore.getState().views.right).not.toBeNull());
    const { params } = layoutStore.getState().views.right!;
    expect(Object.values(params).join()).not.toContain("exit code");
    render(<FileView params={params} pane="right" />);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Zed stopped with exit code 4",
    );
    fireEvent.click(screen.getByRole("button", { name: "Editor settings" }));
    expect(getSettings()).toMatchObject({ open: true, page: "projects.files" });
    // The view's own button tries again, at the same line.
    fireEvent.click(screen.getByRole("button", { name: "Open in Zed" }));
    expect(opened()).toHaveLength(2);
    expect(opened()[1]).toEqual(opened()[0]);
  });
});

describe("a project's menu", () => {
  const items = () =>
    projectsTree.rootActions![0]!.actions("p1").flatMap((a) => (a.type === "item" ? [a] : []));
  const item = (name: RegExp) => items().find((a) => name.test(a.label))!;

  it("opens the project's folder in the editor by its name, or the setting when there is none", async () => {
    await loadEditor();
    item(/^Open in an editor…$/).onSelect();
    expect(getSettings()).toMatchObject({ open: true, page: "projects.files" });
    hub.setting = zed;
    await loadEditor();
    item(/^Open in Zed$/).onSelect();
    expect(opened()).toEqual([["projects.openInEditor", { id: "p1" }]]);
  });

  it("puts the way the setting names first, and browses in the center", async () => {
    hub.setting = { ...zed, opens: "here" };
    await loadEditor();
    const two = () =>
      items()
        .slice(0, 2)
        .map((a) => a.label);
    expect(two()).toEqual(["Browse files", "Open in Zed"]);
    item(/Browse/).onSelect();
    expect(layoutStore.getState().views.center).toEqual({
      kind: "projects.files",
      params: { project: "p1" },
    });
    hub.setting = zed;
    await loadEditor();
    expect(two()).toEqual(["Open in Zed", "Browse files"]);
  });

  it("opens once for two clicks in a row", async () => {
    hub.setting = zed;
    await loadEditor();
    await Promise.all([openInEditor({ project: "p1" }), openInEditor({ project: "p1" })]);
    expect(opened()).toHaveLength(1);
  });

  it("goes to the setting with the reason when the folder doesn't open", async () => {
    hub.setting = zed;
    hub.fail.set("projects.openInEditor", "Zed couldn't start: ENOENT");
    await loadEditor();
    await openInEditor({ project: "p1" });
    expect(getSettings().page).toBe("projects.files");
    render(<FilesSettings />, { wrapper: StrictMode });
    await act(() => new Promise((done) => setTimeout(done)));
    expect((await screen.findByRole("alert")).textContent).toContain("ENOENT");
    // A command saved since answers it.
    fireEvent.change(screen.getByLabelText("Editor command"), { target: { value: "zed {path}" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Saved")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("Settings → Files", () => {
  const command = () => screen.findByLabelText<HTMLInputElement>("Editor command");
  const save = () => screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
  const saved = () => hub.calls.filter(([name]) => name === "projects.setEditor");

  it("fills in an editor found here and saves it as an argument list", async () => {
    render(<FilesSettings />);
    const field = await command();
    expect(save().disabled).toBe(true);
    expect(screen.getByText(/Not found on this computer: Zed/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "VS Code" }));
    expect(field.value).toBe("/bin/code -g {path}:{line}");
    fireEvent.click(save());
    await waitFor(() =>
      expect(saved()).toEqual([
        ["projects.setEditor", { opens: "here", command: ["/bin/code", "-g", "{path}:{line}"] }],
      ]),
    );
  });

  it("says what is wrong with a command, before and after saving", async () => {
    render(<FilesSettings />);
    const field = await command();
    fireEvent.change(field, { target: { value: "code" } });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(save());
    expect(screen.getByRole("alert").textContent).toMatch(/add \{path\}/i);
    expect(document.activeElement).toBe(field);
    expect(saved()).toEqual([]);
    hub.fail.set("projects.setEditor", "there is no executable nope");
    fireEvent.change(field, { target: { value: "nope {path}" } });
    fireEvent.click(save());
    expect(await screen.findByText(/no executable nope/)).toBeTruthy();
  });

  it("shows the environment's editor apart from the person's own, which clearing goes back to", async () => {
    hub.setting = { ...zed, source: "environment" };
    const view = render(<FilesSettings />);
    expect((await command()).value).toBe("");
    expect(view.container.textContent).toContain("Left empty, dev-hub uses Zed");
    cleanup();
    hub.setting = zed;
    render(<FilesSettings />);
    const field = await screen.findByDisplayValue("/bin/zed {path}");
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.click(save());
    await waitFor(() => expect(saved()[0]![1]).toEqual({ opens: "editor", command: null }));
  });

  it("takes a proposal's values from its Edit, for the person to save", async () => {
    const edit = ui.proposalEditors!.find((e) => e.verb === "projects.setEditor")!;
    act(() => edit.open({ opens: "editor", command: ["/My Apps/zed", "{path}"] }));
    expect(getSettings().page).toBe("projects.files");
    render(<FilesSettings />);
    expect((await command()).value).toBe('"/My Apps/zed" {path}');
    expect(saved()).toEqual([]);
    fireEvent.click(save());
    await waitFor(() =>
      expect(saved()[0]![1]).toEqual({ opens: "editor", command: ["/My Apps/zed", "{path}"] }),
    );
  });
});
