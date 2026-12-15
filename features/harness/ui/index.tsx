// The harness feature in the shell: the `harness` view (one project's skills,
// agents and rules), `harness.file` (one of them) and `harness.settings` (the
// merged settings). It is reached from Settings: an entry in the navigation
// that opens the `harness` view in the center, not a page inside Settings,
// because the view has its own navigation and opens its files and editors in
// the panes, which sit behind the floating page.

import { defineFeatureUi, focusPane, openView, SETTINGS_GROUPS } from "@dev-hub/core/client";
import { BookOpenIcon } from "lucide-react";
import { FileView } from "./FileView.tsx";
import { HarnessView } from "./HarnessView.tsx";
import { SettingsView } from "./SettingsView.tsx";

const HARNESS = { kind: "harness", params: {} };

export default defineFeatureUi({
  settings: [
    {
      id: "harness",
      title: "Harness",
      description:
        "Skills, agents and rules, and Claude's merged settings, per project. Opens as a view of its own.",
      group: SETTINGS_GROUPS.agents,
      order: 220,
      icon: BookOpenIcon,
      keywords: ["skills", "agents", "rules", "claude.md", "permissions", "subagents"],
      view: HARNESS,
    },
  ],
  views: [
    { kind: "harness", title: () => "Harness", View: HarnessView },
    { kind: "harness.file", title: (p) => p.name || "Harness file", View: FileView },
    { kind: "harness.settings", title: () => "Claude settings", View: SettingsView },
  ],
  commands: [
    {
      id: "harness.open",
      title: "Show skills, agents and rules",
      group: "Harness",
      order: 50,
      keywords: ["harness", "claude.md", "settings", "permissions", "subagents"],
      shortcut: "g h",
      run: () => {
        openView(HARNESS, "center");
        focusPane("center");
      },
    },
  ],
});
