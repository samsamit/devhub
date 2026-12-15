// dev-hub's library (board layer 4): a plain Claude Code plugin folder of
// skills and agents, loaded into every session dev-hub starts, beside each
// project's own (plugin items are namespaced, so they shadow nothing), and a
// personal library per project, loaded only into that project's sessions.
// The harness lists and edits their files; sessions load the folders
// library.plugins names. `createLibraryFeature` takes the folders in tests.

import { defineFeature } from "@dev-hub/core";
import { defaultLibraryDir, defaultPersonalRoot, ensureLibrary } from "./library.ts";
import type { LibraryDirs } from "./personal.ts";
import { copyVerb, moveVerb } from "./verbs/copy.ts";
import { infoVerb } from "./verbs/info.ts";
import { personalVerb } from "./verbs/personal.ts";
import { pluginsVerb } from "./verbs/plugins.ts";

export function createLibraryFeature(
  options: { dir?: () => string; personalRoot?: () => string } = {},
) {
  const dirs: LibraryDirs = {
    common: options.dir ?? defaultLibraryDir,
    personalRoot: options.personalRoot ?? defaultPersonalRoot,
  };
  return defineFeature({
    name: "library",
    description:
      "dev-hub's libraries of skills and agents, plain Claude Code plugin folders (each with " +
      ".claude-plugin/plugin.json, skills/ and agents/; they also work in a plain terminal " +
      "with `claude --plugin-dir <folder>`). The common library ($DEV_HUB_HOME/library) is " +
      "loaded into every session dev-hub starts, so an item written there once is offered in " +
      "every project as <plugin>:<name> (dev-hub:<name> in a new one). Each project also " +
      "has a personal library ($DEV_HUB_HOME/project-libraries/<folder>-<hash>), loaded only " +
      "into that project's sessions as personal:<name>: for skills and agents meant for one " +
      "project and kept out of its repo. Plugin items never override the project's or " +
      "~/.claude's own (Claude Code knows them by the prefixed name), so the same name can " +
      "sit in all three places. library.info and library.personal describe them; " +
      "library.plugins names the folders a session loads. Items are listed and changed with " +
      "the harness verbs (scope library or personal): content is a write, fields that widen " +
      "what agents may do are the user's, deleting is approve. A session's in-session devhub " +
      "tools can't change the common library, as every project loads it. A library with a " +
      "broken plugin.json is not loaded (info says why). Sessions pick up a change at their " +
      "next launch. library.copy copies a skill or agent between the common library, the " +
      "project's personal library and its .claude (never overwriting); library.move moves " +
      "one (the user's alone). Removing a project from dev-hub leaves its personal library.",
    summary: "Your skills and agents: for every session, or for one project's sessions only.",
    requires: ["sessions", "harness", "projects"],
    verbs: [infoVerb(dirs), personalVerb(dirs), pluginsVerb(dirs), copyVerb(dirs), moveVerb(dirs)],
    start: () => ensureLibrary(dirs.common()),
  });
}

export default createLibraryFeature();
