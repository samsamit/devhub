// The harness, visible (board Next, layer 2): a project's skills, agents,
// rules and settings, read and written straight in Claude Code's files (P1).
// dev-hub stores none of their content. `createHarnessFeature` takes other
// Claude folders in tests.

import { defineFeature } from "@dev-hub/core";
import { defaultPlaces, type HarnessPlaces } from "./places.ts";
import { createVerb } from "./verbs/create.ts";
import { deleteVerb } from "./verbs/delete.ts";
import { listVerb } from "./verbs/list.ts";
import { pluginFilesVerb } from "./verbs/plugin-files.ts";
import { readVerb } from "./verbs/read.ts";
import { setSettingVerb } from "./verbs/set-setting.ts";
import { settingsVerb } from "./verbs/settings.ts";
import { writeVerb } from "./verbs/write.ts";

export function createHarnessFeature(places: () => HarnessPlaces = defaultPlaces) {
  return defineFeature({
    name: "harness",
    description:
      "Shows a project's Claude Code harness as Claude Code sees it, and changes it in " +
      "place: skills, agents and rules (CLAUDE.md, .claude/rules) from the project, the " +
      "user's ~/.claude, the managed policy's CLAUDE.md and dev-hub's library (scope " +
      "library, when that feature is on), each with its problems and whether another file " +
      "overrides it, plus the merged settings with the file each value comes from. Keeps no " +
      "copy. Creating and editing skill, agent and rule content (harness.create, " +
      "harness.write) is a write, open to agents, except fields that widen what agents may " +
      "do (allowed-tools, tools, permissionMode, hooks, mcpServers): only the user changes " +
      "those. A session's in-session devhub tools can't change ~/.claude or the library, as " +
      "every project loads them. Deleting a file (harness.delete) and every settings change " +
      "(harness.setSetting: permission rules and modes) are approve, the user's alone. The " +
      "managed policy is never changed. Every change emits harness.changed with the " +
      "project, path and change.",
    summary: "See and edit each project's skills, agents, rules and settings.",
    requires: ["projects"],
    verbs: [
      listVerb(places),
      pluginFilesVerb(places),
      readVerb(places),
      settingsVerb(places),
      createVerb(places),
      writeVerb(places),
      deleteVerb(places),
      setSettingVerb(places),
    ],
  });
}

export default createHarnessFeature();
