// Projects: the local folders dev-hub works in (board v0, layer 1). The list
// lives in dev-hub's database; the folders themselves are never modified.

import { defineFeature } from "@dev-hub/core";
import { fileContext } from "./context.ts";
import { migrations } from "./project.ts";
import { add } from "./verbs/add.ts";
import { browse } from "./verbs/browse.ts";
import { files } from "./verbs/files.ts";
import { folder } from "./verbs/folder.ts";
import { list } from "./verbs/list.ts";
import { editor, openInEditor, openPath, setEditor } from "./verbs/editor.ts";
import { pathInfo, readFile, reveal } from "./verbs/paths.ts";
import { remove } from "./verbs/remove.ts";
import { setHidden } from "./verbs/set-hidden.ts";
import { update } from "./verbs/update.ts";

export default defineFeature({
  name: "projects",
  description:
    "Keeps the list of projects: local folders (usually git repos) the user works in with " +
    "Claude. Add a folder by path (browse the machine's folders to find one), list them, find files in one or list one of its folders, or remove one from the list " +
    "without touching the folder. Rename one or point it at another folder. For the user's " +
    "own screen (not agents' tools): reveal a path in the file browser, preview a project " +
    "file read-only, open one (or the project's folder) in the user's editor. Where files open " +
    "(in dev-hub or an external editor, and its command) is the user's setting: read it with " +
    "projects.editor, propose a change with settings.propose. A hidden project (a folder dev-hub keeps " +
    "for itself) stays out of lists.",
  summary: "The folders you work in with Claude.",
  verbs: [
    add,
    browse,
    list,
    remove,
    files,
    folder,
    setHidden,
    update,
    pathInfo,
    reveal,
    readFile,
    editor,
    setEditor,
    openInEditor,
    openPath,
  ],
  migrations,
  // Lines of a file the person marks in a file view and attaches to a message.
  context: [fileContext],
});
