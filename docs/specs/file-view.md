# Files: browse a project's files here, or open them in your editor (spec, T-78)

**Status:** decided 2026-12-15 by the building agent; the person left the design
decisions to it. Builds on `mentions.md` 4 and 5 (the file preview, the editor,
the reveal), `code-references.md` (T-64) and `ticket-page.md` 7 (Files changed).

## 1. What it does

- Right-click a project in the sidebar (or its "…" menu): **Browse files** opens
  its files in dev-hub, **Open in VS Code** (the editor's own name) opens its
  folder there.
- Settings → **Files** says where files open: in dev-hub (the default) or in an
  external editor, and which command opens that editor.
- In dev-hub, the files view has the project's tree on the left and the file on
  the right, made of the same parts as a PR's Files changed: the tree, the
  resizable and collapsible split, highlighted code and lines that go to a chat.
  It is read-only.

## 2. Decisions

1. **One setting for every file a person opens.** `opens: "here" | "editor"`
   decides what a click does on a file chip and a `devhub:file` link, and which
   entry comes first in the project's menu. Every menu offers both ways
   whatever the setting is. Alt-click on a chip always opens here, in the center.
   A `devhub:path` chip still reveals the path: it may be no project's file.
   A PR's lines (`pulls.lines`) are another version of the file and stay here.
2. **No editor set: `$VISUAL`, else `$EDITOR`,** as before. With neither, "Open
   in an editor…" opens Settings → Files.
3. **A failed editor never loses the file.** It opens here instead, with the
   error above it and a link to the setting. One place for the error,
   wherever the click was. A project's folder has no such view of one file:
   its failure opens Settings → Files with the error.
4. **Opened where:** a chip or link in the right pane (T-64), the project's menu in the
   center. Either is an ordinary entry of that pane's history (T-76), and so is
   each file chosen in the tree.
5. **The setting belongs to the projects feature,** beside the verbs that use
   it, in its own table. It is per instance (the editor is the person's, not a
   project's).

## 3. The editor command

Stored as an argument list, the program first: `["/usr/local/bin/code", "-g",
"{path}:{line}"]`. The settings field takes one line; double or single quotes hold a
part with spaces together. It is never given to a shell.

- **Placeholders**, filled in one pass inside each argument, so a file named
  `{line}` stays itself: `{path}` the absolute real path, `{line}` the line,
  `{project}` the project's folder (an argument of its own, or after `=`).
  `{path}` is required; an unknown `{word}` is refused.
- **No line asked for, or a folder** (the project itself): `:{line}` beside `{path}` is
  cut, and an argument with `{line}` and no `{path}` goes, with the flag before
  it when it stands alone (`--line {line}`).
- **Checked when set:** the program is looked up on PATH and stored as an
  absolute path; it must be an executable file (an `.exe` on Windows), not a
  terminal editor, nor a program that runs the file it is given (`sh`, `node`,
  `open {path}`): a click on a file an agent wrote would run it. That list can't be
  complete, so a proposal's card says when dev-hub doesn't know the program.
  `{path}` stands alone, after `=` or before `:{line}`. Neither the program, its interpreter nor any file an argument names may
  be inside a project's folder, links followed, where an agent can write, nor may an argument write a project's
  path anywhere in it; PATH
  entries inside projects are passed over. This is triggers' rule (ADR 0014),
  moved to `core/commands.ts` for both. **Checked again each time it runs.** At most 20 arguments of 1,000 characters, no control characters.
- **Not pinned by hash.** Workspace and connector commands run without the
  person there, so a changed file stops them. An editor runs only on the
  person's own click, and it updates itself every few weeks: a pin would break
  it each time. What stands in its place is the path check above, on every run. A
  proposal's card still fingerprints the file between the proposal and the
  approval, marks the command as widening and notes that it isn't pinned after.
  **Except in dev-hub's home** (T-85, `docs/specs/scripts.md` 3): agents may
  write drafts in `$DEV_HUB_HOME/scripts`, so the files the command names
  there (an editor wrapper) are pinned when it is set; a changed one refuses
  to start until the person sets the command again or re-pins it in Settings
  → Scripts. `projects.openPath` opens a file outside every project.
- **Run** by core's `launchProgram`, beside `runPersonCommand` (which ends a
  command after 30 seconds and with dev-hub, and an editor stays): the
  arguments as they are, in the home folder, detached, with core's cut
  environment plus what a window needs (who the person is, their shell and SSH agent, the
  display, the session bus, Windows' own folders). A program that can't start, or exits with an error within 2 seconds, is the
  error "Cursor stopped with exit code 1"; after that it is taken as open.
- **Presets** (VS Code, Cursor, Zed, IntelliJ IDEA, WebStorm, Sublime Text) fill
  the command. Each looks on PATH, then in the app's usual macOS place, and
  says when it isn't found.

## 4. Verbs (projects)

| Verb | Risk | Agents | Does |
| --- | --- | --- | --- |
| `projects.editor` | read, free | yes | `{ editor, opens, command, source: "setting" \| "environment" \| null, presets }` |
| `projects.setEditor` | write, free | no, **proposable** | `{ opens?, command? }`: sets one or both; `command: null` goes back to the environment |
| `projects.openInEditor` | write, project | no | as before; without `path` it opens the project's folder |
| `projects.folder` | read, project | yes | one folder's entries (section 5) |
| `projects.readFile`, `projects.files`, `projects.reveal` | | | as before; `files` is the name filter |

`setEditor` emits `projects.editor` with what the read verb gives, less the
presets. Agents may read the setting, since they may propose a change
(`settings.propose`, ADR 0016; the list in `tests/architecture.test.ts` gains it);
the card shows the command verbatim. `projects.folder` is open to them too:
it says no more than `projects.files`, and the lead has no file tools of its own.
It is a verb apart because `files` ranks at most 200 matches by name.

## 5. The tree

`projects.folder { id, path, fresh? }` (`path` "" is the root) gives
`{ entries: [{ name, path, kind: "file" | "dir" | "link" }], truncated }`, folders
first, by name. The browser loads a folder when it is opened, keeps it, and
asks again on Refresh (`fresh`: git too, and the open file) and when the view opens.

- It reads the folder itself and keeps the entries git lists (tracked, plus
  untracked and not ignored) or that hold one it lists: a deleted file doesn't
  show, and an ignored one (`.env`, `node_modules`) doesn't either. The git
  listing is `projects.files`' own, kept for 5 seconds (fast even for a large repo's
  files), so opening folders doesn't run git each time.
- Outside git, and inside a nested repo or submodule, it is the folder without
  `node_modules`, `.git` and the others `projects.files` skips.
- git runs with the repo's own commands off (fsmonitor, hooks, a partial
  clone's fetch) and for at most 20 s. When it can't list a repo, that is said: the
  folder isn't read without it, which would show what it ignores.
- `path` goes through `projectFile`: no absolute path, no `..`, no symlink
  leading out; nor through a link inside the project (`.git`, an ignored folder). A link to a file inside the project is a file; a link to
  anything else is `link`, shown and not followed.
- At most 1,000 entries a folder; `truncated` is said, and the filter finds the rest.
- **Filter:** typing in the field lists matching files by path
  (`projects.files`, 200 at most) in place of the tree; Enter opens the best one.

Which folders are open and what was loaded is kept per project while dev-hub
is open in the browser, so each history entry finds the tree as it was left.

## 6. The view

`projects.files { project, path?, line? | from?, to? }`. `projects.file` (a
chip's view, in the right pane) stays the file alone, with **Browse
files** to open this one at that file. Both draw the same file body
(heading, code with the excerpt for cited lines, Add bar, binary and too-large
notices).

- Wide: tree and file side by side, each scrolling on its own. Narrow (a pane
  under 768px): one at a time, so one scroller; "Files" switches to the tree
  and choosing a file switches back.
- The view stays mounted from file to file, so the tree keeps its scroll
  and focus: `FeatureView` gets an optional `key(params)` (core), which says
  which params make it another view. It is the React key only: history and
  the scroll memory still go by every param. A view with two scrollers marks
  its main one (`data-main-region`), so Back restores the file's place and
  focusing the pane lands on it.
- Opening a file opens its parent folders in the tree and marks its row
  (`aria-current`).
- States: skeleton rows; a folder that can't be read says so in its place with
  Retry; nothing chosen yet: "Pick a file"; an empty project; no match.

## 7. Where the shared parts live

Features can't import each other, so what both use moves to `core/ui`:

- **The split** (pulls' `tree-split.tsx` and its saved width, T-75) and **the
  tree's rows** (folder and file rows, from pulls' `files.tsx`) become core's
  `FileTree` piece. It names no feature: the caller gives the storage key, and
  says whether the page scrolls (a PR) or each side does (files). pulls keeps
  its PR-only parts: statuses, thread counts, jumping, diffs, and joining
  lone folders (`src/routes`), which a tree loaded folder by folder can't do.
- `CodeExcerpt`, `CodeExcerptBar` are there already (T-64).
- The custom pieces are at their cap of 10. The person asked for these
  same components in both places, so the cap goes to 11 with `FileTree` in
  the inventory, rather than hiding it in another piece's file. shadcn has no
  tree; its Collapsible, Button and Resizable are the parts.

`MentionChip` gets one addition: a chip may have both a `view` and an action of
its own, and says which the click does. A failure's message is kept in memory,
never in view params, which go into the URL.

## 8. Slices

1. The setting, its verbs, how the command runs, Settings → Files, and the project's menu
   with Open in <editor>.
2. Chips and links follow the setting; the failure falls back to the preview.
3. The shared tree in core (after T-75), `projects.folder`, the files view,
   Browse files.

## 9. Tests

- Verb seam: set and read back; each refusal of section 3; the argv for a
  file, a line, a folder and a path with spaces or placeholders in it; an
  exit code; the environment fallback; agents refused; what a proposal shows
  (approving one is the settings feature's own test).
- Verb seam: `projects.folder` in git, outside git, a nested repo, links, `..`,
  a deleted file, the cap.
- UI: the settings page; a chip under each setting; the menu's order; a
  failure's fallback; the tree opening, filtering and marking; history.

## 10. Not in this

Editing; git status in the tree; browsing a ticket's workspace; searching in
files; watching the disk (Refresh reads again).
