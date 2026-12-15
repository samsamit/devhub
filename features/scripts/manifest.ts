// The scripts folder (docs/specs/scripts.md, T-85): `$DEV_HUB_HOME/scripts`, where the commands
// dev-hub runs for the person live by default, and what uses each of them. The commands
// themselves stay with the features that run them; this one reads and changes them only
// through their verbs.

import { defineFeature } from "@dev-hub/core";
import { ensureFolder } from "./folder.ts";
import { create } from "./verbs/create.ts";
import { list } from "./verbs/list.ts";
import { moveHere } from "./verbs/move-here.ts";
import { repin } from "./verbs/repin.ts";
import { openInEditor, reveal } from "./verbs/show.ts";

export default defineFeature({
  name: "scripts",
  description:
    "dev-hub's scripts folder, $DEV_HUB_HOME/scripts: where the commands dev-hub runs for the " +
    "user live by default (workspace adapters, trigger scripts, an editor wrapper). " +
    "scripts.list shows its files and every command a setting runs, with its pin state. An " +
    "agent writes a new script here (scripts.create for a starting file, or its own file " +
    "tools) and proposes the setting that names it with settings.propose; it never makes a " +
    "file executable, pins it or sets a command itself. Re-pinning, Move here, opening and " +
    "revealing are the user's.",
  summary: "The folder of the scripts dev-hub runs for you, and what uses each one.",
  requires: ["projects"],
  start: () => ensureFolder(),
  verbs: [list, create, repin, moveHere, openInEditor, reveal],
});
