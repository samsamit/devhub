// The lead in the shell: its row in the sidebar's top area (its chat),
// the `lead` view (the way into its chat; the center's start view), and its
// page in Settings (the projects it sees, its wakes, its general notes), and
// each project's lead notes as a part of that project's settings, and the
// sidebar tree's node its helper sessions go under (helpers.ts).

import {
  defineFeatureUi,
  focusPane,
  openSettings,
  openView,
  SETTINGS_GROUPS,
} from "@dev-hub/core/client";
import { NotebookPenIcon, SparklesIcon } from "lucide-react";
import { LEAD_SETTINGS, newLeadChat } from "./data.ts";
import { helpersSource } from "./helpers.ts";
import { ProjectLeadNotes } from "./LeadNotes.tsx";
import { LeadRow } from "./LeadRow.tsx";
import { LeadSettings } from "./LeadSettings.tsx";
import { LeadView } from "./LeadView.tsx";

const LEAD = { kind: "lead", params: {} };

export default defineFeatureUi({
  // Below the shell's New button (at 0) and what needs the user.
  sidebarTop: [{ id: "lead.chat", order: 20, Row: LeadRow }],
  // The lead's helper sessions, out of their projects' lists: LeadRow draws them (T-65).
  sidebarTree: { sources: [helpersSource] },
  startView: LEAD,
  views: [{ kind: "lead", title: () => "Lead", View: LeadView }],
  settings: [
    {
      id: LEAD_SETTINGS,
      title: "Lead",
      description:
        "The session you talk to first: which projects it sees, when it is woken, and what it remembers.",
      group: SETTINGS_GROUPS.agents,
      order: 210,
      icon: SparklesIcon,
      keywords: ["notes", "memory", "wakes", "visible", "projects"],
      Page: LeadSettings,
    },
  ],
  projectSettings: [
    {
      id: "lead.projectNotes",
      title: "Lead notes",
      group: "Lead",
      icon: NotebookPenIcon,
      Part: ProjectLeadNotes,
    },
  ],
  commands: [
    {
      id: "lead.open",
      title: "Open the lead",
      group: "Lead",
      order: -100,
      keywords: ["assistant", "chat", "delegate"],
      run: () => {
        openView(LEAD, "center");
        focusPane("center");
      },
    },
    {
      id: "lead.newChat",
      title: "New chat with the lead",
      group: "Lead",
      order: -100,
      keywords: ["fresh", "clear", "reset"],
      run: () =>
        void newLeadChat(false).catch((e: unknown) =>
          console.error("dev-hub: no new lead chat", e),
        ),
    },
    {
      id: "lead.newChatForget",
      title: "New chat with the lead, forget this one",
      group: "Lead",
      order: -100,
      keywords: ["fresh", "clear", "reset", "forget"],
      run: () =>
        void newLeadChat(true).catch((e: unknown) => console.error("dev-hub: no new lead chat", e)),
    },
    {
      id: "lead.notes",
      title: "Open the lead's notes",
      group: "Lead",
      order: -100,
      keywords: ["memory", "remember"],
      run: () => openSettings(LEAD_SETTINGS, "notes"),
    },
    {
      id: "lead.projects",
      title: "Choose the projects the lead sees",
      group: "Lead",
      order: -100,
      keywords: ["visible", "scope"],
      run: () => openSettings(LEAD_SETTINGS, "projects"),
    },
    {
      id: "lead.wakes",
      title: "Set the lead's wakes",
      group: "Lead",
      order: -100,
      keywords: ["wake", "pause", "reports"],
      run: () => openSettings(LEAD_SETTINGS, "wakes"),
    },
  ],
});
