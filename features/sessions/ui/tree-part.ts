// Sessions' part of the sidebar's one tree: its nodes (tree-source.ts), the
// rows that draw them (SessionsTree.tsx), its entries in a project's menu and
// the wrap that holds drag and drop and the delete dialog.

import { openView, type SidebarTreePart } from "@dev-hub/core/client";
import { ArchiveIcon, FolderPlusIcon, MailOpenIcon, PlusIcon } from "lucide-react";
import { newGroup, run } from "./section-state.ts";
import { ElsewhereRow, GroupRow, SessionRow, SessionsWrap } from "./SessionsTree.tsx";
import { ELSEWHERE, GROUP } from "./sidebar.ts";
import { sessionsSource } from "./tree-source.ts";
import { markAllRead, unreadIn } from "./unread-data.ts";

export const sessionsTree: SidebarTreePart = {
  sources: [sessionsSource],
  rows: [
    { kind: "session", Row: SessionRow },
    { kind: GROUP, Row: GroupRow },
    { kind: ELSEWHERE, Row: ElsewhereRow },
  ],
  rootActions: [
    {
      on: "project",
      order: 0,
      actions: (projectId) => [
        {
          type: "item",
          label: "New session…",
          icon: PlusIcon,
          onSelect: () => openView({ kind: "sessions.new", params: { projectId } }),
        },
        {
          type: "item",
          label: "New group…",
          icon: FolderPlusIcon,
          afterClose: true,
          onSelect: () => newGroup(projectId),
        },
        {
          type: "item",
          label: "Archived sessions",
          icon: ArchiveIcon,
          onSelect: () => openView({ kind: "sessions.archived", params: { projectId } }),
        },
        ...(unreadIn(projectId) > 0
          ? [
              {
                type: "item",
                label: "Mark all as read",
                icon: MailOpenIcon,
                onSelect: () => run(markAllRead(projectId)),
              } as const,
            ]
          : []),
      ],
    },
  ],
  Wrap: SessionsWrap,
};
