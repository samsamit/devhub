// Pull requests in the shell (pr-state.md 5.3): a mark on sessions (sidebar rows and the
// session header), the PR chip in a ticket page's header and its Pull request tab
// (ticket-page.md 4, 6), and the project's GitHub part in its settings. A ticket's card and
// sidebar row show its PR as the part `pulls.pr` (T-24, the chip) or the fields pulls provides
// (provided-fields.md 4), wherever the person places them.
// What needs the person (pr-attention.md 3, T-46): the "Needs you · PRs" block at the top of
// the sidebar and its full list; one PR on its own; a project's PRs without a ticket, from
// the project's menu. No sidebar section or "New" command.

import { defineFeatureUi, focusPane, openView, visible } from "@dev-hub/core/client";
import { GitPullRequestIcon } from "lucide-react";
import { PrChip } from "./chip.tsx";
import { prContext } from "./context.ts";
import { LinesView } from "./LinesView.tsx";
import { pullsMentions } from "./mentions.tsx";
import { SessionPrBadge } from "./marks.tsx";
import { NEEDS_YOU_VIEW, NeedsYouPrs, NeedsYouView } from "./needs-you.tsx";
import { PrPage, ProjectPrs, projectPrsView, usePrTitle, useProjectPrsTitle } from "./pages.tsx";
import { ProjectGitHub } from "./ProjectGitHub.tsx";
import { ReviewDialog } from "./review.tsx";
import { ProposalToolCard } from "./proposal.tsx";
import { prProposalsKind } from "./proposal-needs-you.tsx";
import { PR_TAB, PrHeaderChip, PrPanel, PrTabMark, useHasPr } from "./tab.tsx";

/** tickets' outlet for parts in a ticket page's header. */
const TICKET_HEADER = "tickets.header";
/** tickets' outlet drawing the part `pulls.pr` on a card or row (T-24). */
const PR_PART = "tickets.part:pulls.pr";

export default defineFeatureUi({
  background: [ReviewDialog],
  // Proposed GitHub actions (pr-proposals.md 4): under the session's calls, and in Needs you.
  toolViews: ["pulls.propose", "pulls.reviseProposal"].map((verb) => ({
    verb,
    View: ProposalToolCard,
  })),
  needsYou: [prProposalsKind],
  mentions: pullsMentions,
  // Lines of a file in a PR, chosen in its lines view and added to a chat (context-picker.md 7).
  context: [prContext],
  // Under the Needs you count (10), above the lead's chat (20); nothing while nothing waits.
  sidebarTop: [{ id: "pulls.needsYou", order: 11, Row: NeedsYouPrs }],
  views: [
    { kind: NEEDS_YOU_VIEW.kind, title: () => "Pull requests that need you", View: NeedsYouView },
    {
      kind: "pulls.pr",
      title: (p) => `#${p.number ?? ""}`,
      useTitle: usePrTitle,
      View: PrPage,
    },
    {
      kind: "pulls.lines",
      title: (p) => visible(`#${p.number ?? ""} ${(p.path ?? "").split("/").at(-1) ?? ""}`.trim()),
      View: LinesView,
    },
    {
      kind: "pulls.project",
      title: () => "Pull requests",
      useTitle: useProjectPrsTitle,
      View: ProjectPrs,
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
            label: "Pull requests without a ticket",
            icon: GitPullRequestIcon,
            onSelect: () => {
              openView(projectPrsView(projectId), "center");
              focusPane("center");
            },
          },
        ],
      },
    ],
  },
  commands: [
    {
      id: "pulls.needsYou",
      title: "Show pull requests that need you",
      group: "Pull requests",
      order: 60,
      keywords: ["review", "pr", "github", "attention"],
      run: () => {
        openView(NEEDS_YOU_VIEW, "center");
        focusPane("center");
      },
    },
  ],
  projectSettings: [
    {
      id: "pulls.github",
      title: "GitHub",
      group: "Pull requests",
      order: 60,
      icon: GitPullRequestIcon,
      Part: ProjectGitHub,
    },
  ],
  badges: [
    { on: "session", Badge: SessionPrBadge },
    { on: TICKET_HEADER, Badge: PrHeaderChip },
    { on: PR_PART, Badge: PrChip },
  ],
  // The ticket page's Pull request tab (ticket-page.md 6), while the ticket has a PR.
  tabs: [
    {
      on: "ticket",
      id: PR_TAB,
      label: "Pull request",
      order: 40,
      Mark: PrTabMark,
      Panel: PrPanel,
      useShown: useHasPr,
    },
  ],
});
