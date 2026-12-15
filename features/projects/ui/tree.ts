// The projects in the sidebar's one tree: each shown project is a root (the
// shell draws its row), with browsing its files, opening its folder in the
// person's editor, its settings and "Manage projects…" in its menu. Hidden
// projects (dev-hub's own folders) stay out.

import type { SidebarTreePart, TreeLoad, TreeSnapshot } from "@dev-hub/core/client";
import {
  focusPane,
  openSettings,
  openView,
  projectSettingsItem,
  SETTINGS_PROJECT_SETTINGS,
  SETTINGS_PROJECTS,
  type ItemState,
} from "@dev-hub/core/client";
import type { RowAction } from "@dev-hub/core/ui";
import { FolderCogIcon, FolderTreeIcon, SlidersHorizontalIcon, SquarePenIcon } from "lucide-react";
import type { Project } from "../project.ts";
import { editorState, holdEditor, openInEditor, openInLabel } from "./editor-data.ts";
import { filesView } from "./lines.ts";
import { holdProjects, projectsLoad, retryProjects, type Load } from "./load.ts";
import { projectsStore } from "./store.ts";

/** The roots for these projects, in the list's order. */
export function projectNodes(state: ItemState<Project>, load: Load): TreeSnapshot {
  const nodes = state.ids.flatMap((id) => {
    const p = state.items.get(id);
    return p && !p.hidden
      ? [{ kind: "project", id, parent: null, label: p.name, detail: p.path }]
      : [];
  });
  const treeLoad: TreeLoad =
    load.state === "error" ? { ...load, retry: retryProjects } : { state: load.state };
  return { nodes, load: treeLoad };
}

/** The two ways to open a project's files, the one the person set first. */
function openActions(id: string): RowAction[] {
  const editor = editorState.get();
  const here: RowAction = {
    type: "item",
    label: "Browse files",
    icon: FolderTreeIcon,
    // Runs once the menu has closed, so focus lands in the view.
    afterClose: true,
    onSelect: () => {
      openView(filesView(id), "center");
      requestAnimationFrame(() => focusPane("center"));
    },
  };
  const there: RowAction = {
    type: "item",
    label: openInLabel(editor),
    icon: SquarePenIcon,
    onSelect: () => void openInEditor({ project: id }),
  };
  return editor.state === "ready" && editor.opens === "editor" ? [there, here] : [here, there];
}

let last: { state: ItemState<Project>; load: Load; snapshot: TreeSnapshot } | undefined;

export const projectsTree: SidebarTreePart = {
  sources: [
    {
      id: "projects.roots",
      subscribe: (listener) => {
        const a = projectsStore.subscribe(listener);
        const b = projectsLoad.subscribe(listener);
        return () => {
          a();
          b();
        };
      },
      getSnapshot: () => {
        const state = projectsStore.getState();
        const load = projectsLoad.get();
        if (last?.state !== state || last.load !== load) {
          last = { state, load, snapshot: projectNodes(state, load) };
        }
        return last.snapshot;
      },
      // The editor too: its name is in the projects' menus.
      start: () => {
        const stops = [holdProjects(), holdEditor()];
        return () => stops.forEach((stop) => stop());
      },
    },
  ],
  rootActions: [
    {
      on: "project",
      order: 100,
      actions: (id) => [
        ...openActions(id),
        { type: "separator" },
        {
          type: "item",
          label: "Project settings…",
          icon: SlidersHorizontalIcon,
          onSelect: () => openSettings(SETTINGS_PROJECT_SETTINGS, projectSettingsItem(id)),
        },
        {
          type: "item",
          label: "Manage projects…",
          icon: FolderCogIcon,
          onSelect: () => openSettings(SETTINGS_PROJECTS),
        },
      ],
    },
  ],
};
