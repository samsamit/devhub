// The projects feature in the shell: the project list as a part of Settings'
// Projects page (the shell's own page; each project's own settings are on
// Project settings), the projects as the roots of the sidebar's tree
// (tree.ts), the commands that open the list, the Files page (where files open), and file and path mentions with
// the file preview they open.

import {
  defineFeatureUi,
  openSettings,
  SETTINGS_GROUPS,
  SETTINGS_PROJECTS,
  SETTINGS_PROJECTS_ADD,
  useItem,
} from "@dev-hub/core/client";
import { FileCodeIcon } from "lucide-react";
import type { Opens } from "../editor.ts";
import { FILES_SETTINGS, proposedEdit } from "./editor-data.ts";
import { FilesSettings } from "./FilesSettings.tsx";
import { FilesView } from "./FilesView.tsx";
import { FileView } from "./FileView.tsx";
import { filesContext } from "./lines.ts";
import { projectsMentions } from "./mentions.tsx";
import { ProjectsList } from "./ProjectsList.tsx";
import { projectsStore } from "./store.ts";
import { projectsTree } from "./tree.ts";

export default defineFeatureUi({
  settingsParts: [{ page: SETTINGS_PROJECTS, id: "projects.list", Part: ProjectsList }],
  settings: [
    {
      id: FILES_SETTINGS,
      title: "Files",
      description: "Where your projects' files open: in dev-hub, or in your own editor.",
      group: SETTINGS_GROUPS.general,
      order: 30,
      icon: FileCodeIcon,
      keywords: ["editor", "external", "vs code", "cursor", "zed", "jetbrains", "command"],
      Page: FilesSettings,
    },
  ],
  // A setting proposal's Edit: the page with the proposed values in it, for the person to save.
  proposalEditors: [
    {
      verb: "projects.setEditor",
      open: (input) => {
        proposedEdit.set(input as { opens?: Opens; command?: string[] | null });
        openSettings(FILES_SETTINGS);
      },
    },
  ],
  sidebarTree: projectsTree,
  // Live mentions (docs/specs/mentions.md): files in a project and paths on this machine.
  mentions: projectsMentions,
  // Lines of a file, marked in its view and added to a chat (context-picker.md 4).
  context: [filesContext],
  views: [
    {
      kind: "projects.file",
      title: (p) => p.path?.split("/").at(-1) || "File",
      View: FileView,
    },
    {
      kind: "projects.files",
      title: (p) => p.path?.split("/").at(-1) || "Files",
      useTitle: (p) => {
        const project = useItem(projectsStore, p.project ?? "", (item) => item?.name);
        return [p.path?.split("/").at(-1) || "Files", project].filter(Boolean).join(" · ");
      },
      // From file to file the tree stays as it is.
      key: (p) => p.project ?? "",
      View: FilesView,
    },
  ],
  commands: [
    {
      id: "projects.manage",
      title: "Manage projects",
      group: "Projects",
      order: 100,
      keywords: ["folders", "repositories"],
      shortcut: "g p",
      run: () => openSettings(SETTINGS_PROJECTS),
    },
    {
      id: "projects.add",
      title: "Add a project folder",
      group: "Projects",
      order: 100,
      keywords: ["new", "folder", "repository"],
      // The page's "add" item: its folder field takes focus.
      run: () => openSettings(SETTINGS_PROJECTS, SETTINGS_PROJECTS_ADD),
    },
  ],
});
