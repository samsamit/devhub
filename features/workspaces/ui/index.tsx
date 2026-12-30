// Workspaces in the shell (workspaces.md 5): the project's setting and its
// workspaces in Project settings (Tickets group), and on a ticket's page its
// workspace in the Work tab (with the offer to remove it once it is ready) and
// its branch in the header with a button that opens it in the editor, which
// every ticket menu offers too (ticket-page.md 4, 5; T-83). The folder and branch also
// show as the provided fields every ticket has. A workspace only its uncommitted
// changes keep from being removed asks in Needs you (workspace-cleanup-ask.md
// 2.6). A custom workspace's app (workspace-app.md 4) shows as a chip in the
// header, a line in the Work tab and the part `workspaces.app` on cards and
// rows. No sidebar section or view.

import {
  defineFeatureUi,
  openSettings,
  projectSettingsItem,
  SETTINGS_PROJECT_SETTINGS,
} from "@dev-hub/core/client";
import { proposeEdit } from "./data.ts";
import { FolderGit2Icon } from "lucide-react";
import { asksKind } from "./needs-you.ts";
import { OpeningHolder, workspaceActions } from "./open.ts";
import { ProjectWorkspaces } from "./ProjectWorkspaces.tsx";
import { AppHeaderChip, AppPart, appActions } from "./AppChip.tsx";
import { TicketWorkspace, WorkspaceBranch } from "./TicketWorkspace.tsx";

/** tickets' outlet for parts in one ticket's Work tab. */
const TICKET_PAGE = "tickets.ticket";
/** tickets' outlet for parts in the ticket page's header. */
const TICKET_HEADER = "tickets.header";
/** tickets' outlet drawing the part `workspaces.app` on a card or row (workspace-app.md 4). */
const APP_PART = "tickets.part:workspaces.app";

export default defineFeatureUi({
  needsYou: [asksKind],
  projectSettings: [
    {
      id: "workspaces.setting",
      title: "Workspaces",
      group: "Tickets",
      order: 20,
      icon: FolderGit2Icon,
      Part: ProjectWorkspaces,
    },
  ],
  // A setting proposal's Edit: the project's Workspaces form, with the proposed values in it.
  proposalEditors: [
    {
      verb: "workspaces.setSetting",
      open: (input) => {
        const project = String(input.projectId);
        proposeEdit(project, input);
        openSettings(SETTINGS_PROJECT_SETTINGS, projectSettingsItem(project, "workspaces.setting"));
      },
    },
  ],
  // Open a ticket's workspace in the editor or the file browser, from its menus (T-83),
  // and a running app's first URL (T-111).
  itemActions: [
    { on: "ticket", order: 30, actions: workspaceActions },
    { on: "ticket", order: 31, actions: appActions },
  ],
  background: [OpeningHolder],
  badges: [
    { on: TICKET_PAGE, Badge: TicketWorkspace },
    { on: TICKET_HEADER, Badge: WorkspaceBranch },
    { on: TICKET_HEADER, Badge: AppHeaderChip },
    { on: APP_PART, Badge: AppPart },
  ],
});
