// Setting proposals in the shell (docs/specs/setting-proposals.md 4): the card
// under an agent's settings.propose and settings.reviseProposal calls in its
// chat, every waiting proposal in Needs you, and a project's proposals in its
// Project settings. Edit opens the setting's own editor, which the feature
// owning the verb registers (`proposalEditors`).

import { defineFeatureUi, openSettings, SETTINGS_AGENTS } from "@dev-hub/core/client";
import { SlidersHorizontalIcon } from "lucide-react";
import { CARD_VERBS } from "../contract.ts";
import { proposalsKind } from "./needs-you.tsx";
import { ProjectProposals } from "./ProjectProposals.tsx";
import { ProposalCard } from "./ProposalCard.tsx";

export default defineFeatureUi({
  toolViews: CARD_VERBS.map((verb) => ({ verb, View: ProposalCard })),
  needsYou: [proposalsKind],
  // Core's own proposable verb has no feature of its own: its page is the shell's Agents page.
  proposalEditors: [{ verb: "hub.setAgentTool", open: () => openSettings(SETTINGS_AGENTS) }],
  projectSettings: [
    {
      id: "settings.proposals",
      title: "Setting proposals",
      group: "Agents",
      order: 10,
      icon: SlidersHorizontalIcon,
      Part: ProjectProposals,
    },
  ],
});
