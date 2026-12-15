// Triggers in the shell: their page in Settings (the list, the form for a new
// one, one trigger with Test and its runs), the same list as a part of Project
// settings, the confirmations (hosted once, in the background) and the
// "trigger" card kind in Needs you. They act on items, not on the clock:
// Schedules start work on a time, and the two pages point to each other.

import { defineFeatureUi, openSettings, SETTINGS_GROUPS } from "@dev-hub/core/client";
import { ZapIcon } from "lucide-react";
import { newItem } from "./apply.ts";
import { SessionMark, TicketMark } from "./Marks.tsx";
import { triggersKind } from "./needs-you.tsx";
import { TriggerDialogs, TRIGGERS_SETTINGS } from "./parts.tsx";
import { ProjectTriggers } from "./ProjectTriggers.tsx";
import { TriggersSettings } from "./TriggersSettings.tsx";

export default defineFeatureUi({
  needsYou: [triggersKind],
  // What a trigger did: on a session (row and header) and on a ticket's page.
  badges: [
    { on: "session", Badge: SessionMark },
    { on: "tickets.ticket", Badge: TicketMark },
  ],
  settings: [
    {
      id: TRIGGERS_SETTINGS,
      title: "Triggers",
      description:
        "Rules that act on tickets and sessions by themselves: when one has matched your conditions for a set time, dev-hub stops or archives its sessions, starts one, moves its ticket, comments or tells you. Each starts off until you test and approve it.",
      group: SETTINGS_GROUPS.work,
      order: 135,
      icon: ZapIcon,
      keywords: ["rule", "automation", "cleanup", "when", "stop sessions", "react"],
      Page: TriggersSettings,
    },
  ],
  projectSettings: [
    {
      id: "triggers.list",
      title: "Triggers",
      group: "Tickets",
      order: 30,
      icon: ZapIcon,
      Part: ProjectTriggers,
    },
  ],
  commands: [
    {
      id: "triggers.new",
      title: "New trigger",
      group: "Triggers",
      order: 30,
      keywords: ["rule", "automation", "cleanup"],
      run: () => openSettings(TRIGGERS_SETTINGS, newItem()),
    },
  ],
  background: [TriggerDialogs],
});
