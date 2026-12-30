// Hiring in the shell: the `hiring` view (the Hirings page), reached from
// Settings → Agents (an entry that opens the view in the center, like the
// harness), a project's settings (Agents → Hiring candidates, T-108), the "Show
// hirings" command, the sidebar's top row only while candidates wait, and
// the hiring card a chat shows under each hiring.propose or hiring.update call.
// Every waiting candidate is also a card in Needs you (T-37). "Chat with
// recruiter" opens the recruiter's session with the candidate pinned (T-54).

import { defineFeatureUi, focusPane, openView, SETTINGS_GROUPS } from "@dev-hub/core/client";
import { BookOpenCheckIcon, UserPlusIcon } from "lucide-react";
import { CARD_VERBS } from "../contract.ts";
import { CandidateCard } from "./CandidateCard.tsx";
import { HIRINGS, HiringRow } from "./HiringRow.tsx";
import { HiringGuide } from "./HiringGuide.tsx";
import { HiringView } from "./HiringView.tsx";
import { candidatesContext } from "./chat.ts";
import { MessageNote } from "./MessageNote.tsx";
import { ProjectHirings } from "./ProjectHirings.tsx";
import { RECRUITER_VIEW, RecruiterView } from "./RecruiterChat.tsx";
import { candidatesKind } from "./needs-you.tsx";

export default defineFeatureUi({
  sidebarTop: [{ id: "hiring.waiting", order: 25, Row: HiringRow }],
  needsYou: [candidatesKind],
  settings: [
    {
      id: "hiring",
      title: "Hirings",
      description:
        "Agents proposed for your team: hire them into your library, or decline. Opens as a view of its own.",
      group: SETTINGS_GROUPS.agents,
      order: 215,
      icon: UserPlusIcon,
      keywords: ["hire", "candidates", "agents", "team", "roles"],
      view: HIRINGS,
    },
    {
      id: "hiring.guide",
      title: "Hiring guide",
      description:
        "The rules the recruiter follows for every candidate: tools, frontmatter, model, where a hire goes.",
      group: SETTINGS_GROUPS.agents,
      order: 216,
      icon: BookOpenCheckIcon,
      keywords: ["recruiter", "hire", "rules", "least privilege", "guide"],
      Page: HiringGuide,
    },
  ],
  projectSettings: [
    {
      id: "hiring.project",
      title: "Hiring candidates",
      group: "Agents",
      order: 30,
      icon: UserPlusIcon,
      Part: ProjectHirings,
    },
  ],
  views: [
    { kind: "hiring", title: () => "Hirings", View: HiringView },
    { kind: RECRUITER_VIEW, title: () => "Recruiter", View: RecruiterView },
  ],
  toolViews: [
    ...CARD_VERBS.map((verb) => ({ verb, View: CandidateCard })),
    { verb: "hiring.message", View: MessageNote },
  ],
  // A candidate, or all of them, as context: what "Chat with recruiter" pins to its chat.
  context: [candidatesContext],
  commands: [
    {
      id: "hiring.open",
      title: "Show hirings",
      group: "Hiring",
      order: 55,
      keywords: ["hire", "candidates", "agents"],
      run: () => {
        openView(HIRINGS, "center");
        focusPane("center");
      },
    },
  ],
});
