// Branch sync in the shell (docs/specs/branch-sync.md 7): the setting and its state in Project
// settings, a mark on the project's row, and its problem in Needs you. No view of its own.

import { defineFeatureUi } from "@dev-hub/core/client";
import { FolderSyncIcon } from "lucide-react";
import { syncKind } from "./needs-you.tsx";
import { openSync, SYNC_PART } from "./Problem.tsx";
import { ProjectSync } from "./ProjectSync.tsx";
import { proposeEdit } from "./proposed.ts";
import { SyncBadge } from "./SyncBadge.tsx";

export default defineFeatureUi({
  needsYou: [syncKind],
  badges: [{ on: "project", Badge: SyncBadge }],
  projectSettings: [
    {
      id: SYNC_PART,
      title: "Branch sync",
      group: "Git",
      order: 10,
      icon: FolderSyncIcon,
      Part: ProjectSync,
    },
  ],
  proposalEditors: [
    {
      verb: "sync.setSetting",
      open: (input) => {
        const project = String(input.projectId);
        proposeEdit(project, input);
        openSync(project);
      },
    },
  ],
});
