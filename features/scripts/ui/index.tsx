// The scripts feature in the shell: its Settings page (docs/specs/scripts.md 4).

import { defineFeatureUi, SETTINGS_GROUPS } from "@dev-hub/core/client";
import { FileTerminalIcon } from "lucide-react";
import { ScriptsSettings } from "./ScriptsSettings.tsx";

export default defineFeatureUi({
  settings: [
    {
      id: "scripts.folder",
      title: "Scripts",
      description:
        "The folder of the commands dev-hub runs for you, what uses each one and whether its pin holds.",
      group: SETTINGS_GROUPS.general,
      order: 35,
      icon: FileTerminalIcon,
      keywords: [
        "script",
        "command",
        "pin",
        "workspace",
        "trigger",
        "editor",
        "wrapper",
        "adapter",
      ],
      Page: ScriptsSettings,
    },
  ],
});
