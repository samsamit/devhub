// Connectors in the shell: Settings, Data connectors (the connections), each
// project's Ticket source part in its settings, the project's source mark on
// tickets' board and sidebar headers, a synced ticket's unsent edits on its
// page and card, a project's enrichments (fields a command fills) in its
// settings with each ticket's last answer and Refresh on its page, and a
// palette command to link a project. Synced tickets
// themselves are tickets' to show, from their `source`.

import { defineFeatureUi, openSettings, SETTINGS_GROUPS } from "@dev-hub/core/client";
import { PlugIcon } from "lucide-react";
import { ConnectorsSettings } from "./ConnectorsSettings.tsx";
import { EnrichedLine, ProjectEnrichments } from "./enrichments.tsx";
import { SourceMark } from "./mark.tsx";
import { CONNECTORS_SETTINGS, ITEMS, PROJECT_PART } from "./parts.tsx";
import { ProjectSource } from "./ProjectSource.tsx";
import { UnsentCardMark, UnsentEdits } from "./unsent.tsx";

/** tickets' outlet for marks on a project's tickets (its board and sidebar headers). */
const PROJECT_TICKETS = "tickets.project";
/** tickets' outlet for parts on one ticket's page, in its Work tab. */
const TICKET_PAGE = "tickets.ticket";
/** tickets' outlet for a line under a ticket's card (board and sidebar). */
const TICKET_CARD = "tickets.card";

export default defineFeatureUi({
  settings: [
    {
      id: CONNECTORS_SETTINGS,
      title: "Data connectors",
      description:
        "Ticket sources: a Linear workspace or your own command. A project linked to one shows its records as tickets, kept in step.",
      group: SETTINGS_GROUPS.work,
      order: 140,
      icon: PlugIcon,
      keywords: [
        "linear",
        "custom",
        "command",
        "connector",
        "issues",
        "tracker",
        "sync",
        "api key",
      ],
      Page: ConnectorsSettings,
    },
  ],
  // A project's link, its Test and the undo live in that project's settings, beside the
  // field mapping (core's form for connectors.mapping, which registers the same group).
  projectSettings: [
    {
      id: PROJECT_PART,
      title: "Ticket source",
      group: "Tickets",
      order: 10,
      Part: ProjectSource,
    },
    {
      id: "connectors.enrichments",
      title: "Fields from a command",
      group: "Tickets",
      order: 15,
      Part: ProjectEnrichments,
    },
  ],
  badges: [
    { on: PROJECT_TICKETS, Badge: SourceMark },
    { on: TICKET_PAGE, Badge: UnsentEdits },
    { on: TICKET_PAGE, Badge: EnrichedLine },
    { on: TICKET_CARD, Badge: UnsentCardMark },
  ],
  commands: [
    {
      id: "connectors.link",
      title: "Link a project to a ticket source",
      group: "Connectors",
      order: 40,
      keywords: ["linear", "custom", "connector", "issues", "tracker", "sync"],
      run: () => openSettings(CONNECTORS_SETTINGS, ITEMS.link),
    },
  ],
});
