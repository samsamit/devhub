// The dashboard in the shell: a row in the sidebar's top area, the
// `dashboard` view (center or right pane, like any view), a palette command,
// and "Dashboard" in each project's menu, which opens it for that project.

import { defineFeatureUi, focusPane, layoutStore, openView, useLayout } from "@dev-hub/core/client";
import { SidebarButton } from "@dev-hub/core/ui";
import { LayoutDashboardIcon } from "lucide-react";
import { DashboardView } from "./DashboardView.tsx";
import { DASHBOARD, dashboardView } from "./params.ts";

function open() {
  const views = layoutStore.getState().views;
  const shown = (["center", "right"] as const).find((pane) => views[pane]?.kind === DASHBOARD);
  if (shown) {
    focusPane(shown);
    return;
  }
  openView(dashboardView(), "center");
  focusPane("center");
}

function DashboardRow() {
  const views = useLayout();
  const shown = views.center?.kind === DASHBOARD || views.right?.kind === DASHBOARD;
  return (
    <SidebarButton
      aria-current={shown ? "page" : undefined}
      onClick={open}
      icon={<LayoutDashboardIcon />}
    >
      Dashboard
    </SidebarButton>
  );
}

export default defineFeatureUi({
  // After the New button (0) and Needs you, before the lead's chat (20).
  sidebarTop: [{ id: "dashboard.open", order: 15, Row: DashboardRow }],
  views: [
    {
      kind: DASHBOARD,
      title: () => "Dashboard",
      // One view whatever the projects and range: a filter click keeps it mounted.
      key: () => DASHBOARD,
      View: DashboardView,
    },
  ],
  commands: [
    {
      id: "dashboard.open",
      title: "Open the dashboard",
      group: "Dashboard",
      keywords: ["status", "metrics", "overview", "timeline", "cost", "agents"],
      run: open,
    },
  ],
  sidebarTree: {
    rootActions: [
      {
        on: "project",
        order: 40,
        actions: (projectId) => [
          {
            type: "item",
            label: "Dashboard",
            icon: LayoutDashboardIcon,
            onSelect: () => {
              openView(dashboardView({ projects: [projectId] }), "center");
              focusPane("center");
            },
          },
        ],
      },
    ],
  },
});
