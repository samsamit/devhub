# The scripts folder (T-85)

dev-hub keeps the scripts it runs for the person in a folder of its own,
`$DEV_HUB_HOME/scripts` (`~/.dev-hub/scripts`), outside every project, like
the library. Built 2026-12-15 as the `scripts` feature (on by default).

## 1. The folder

- The feature's `start` makes the folder when missing and writes a `README.md`
  there once (the person's edits stay): what goes there, the stdin and argv
  contracts of each kind, and the workspace force mode
  (`docs/specs/workspace-cleanup-ask.md` 2.4, T-84).
- Agents may write draft scripts there (their own file tools, or
  `scripts.create`). They never make one executable, pin it or set a command:
  those stay the person's, or a setting proposal the person approves
  (ADR 0016). A proposal that sets a command names a file in this folder by
  default (`settings.propose`'s and the setters' descriptions, the lead's brief).

## 2. Where it lives (D8)

The commands stay with the features that run them: workspaces (custom and
setup commands), triggers (script actions), projects (the editor) and
connectors (Custom connections). `scripts` stores nothing. It reads each use
through those features' own verbs (`workspaces.setting`, `triggers.list` and
`triggers.get`, `projects.editor`, `connectors.connections`) and changes one
only through its setter (`workspaces.setSetting`, `triggers.setCommand`,
`projects.setEditor`, `connectors.edit`), called as the caller of the scripts
verb. A feature that is off is passed over. `requires: ["projects"]`.

## 3. Uses and pin states

A use is one command a setting runs: its file, its arguments, and the script
it runs (the command when it starts with `#!`, else the first absolute
argument naming a script). Its state:

- **pinned**: its files are as the person pinned them;
- **changed**: one differs, and what uses it stays stopped until the person
  re-pins it (each owner's existing rule);
- **checked**: not pinned, checked each run (an editor outside dev-hub's home).

A file in the folder that no use names is **not used**.

**The editor wrapper.** file-view.md 3 leaves the editor unpinned, because
what it names must lie outside the projects where agents write. Agents may
write in the scripts folder, so the editor command's files that lie in
dev-hub's home are pinned (`projects_settings.editor_pin`): a changed one
refuses to start until the person sets the command again or re-pins it.
Editors elsewhere stay unpinned, so their updates keep working.
A command set before this rule that already names a file there has no pin: it
asks to be set again once, rather than trusting a file nobody confirmed. An
editor from `$VISUAL` or `$EDITOR` is the person's environment, not a setting:
it is neither listed nor pinned.

## 4. Verbs

| Verb | Risk | Agents | What |
| --- | --- | --- | --- |
| `scripts.list` | read | yes (`lists: "projects"`) | The folder's files; each project's uses; shared uses (editor, connectors, triggers for all projects, the last for the person only). |
| `scripts.create` | write | yes (`free`) | Writes a fixed starting file of a kind (workspace, trigger, editor), mode 644; refuses a name already there. |
| `scripts.repin` | write | no | Confirms a use's files as they are now through its setter. A trigger that was on pauses. |
| `scripts.moveHere` | write | no | Copies a use's script into the folder (mode kept), re-points the setting at the copy and pins it, in one step. The old file stays. Only for a script in the person's home, not in an app bundle; refuses when a different file of that name, or a link, is there, and puts the setting back when the copy changed before it was pinned. |
| `scripts.openInEditor`, `scripts.reveal` | write | no | A file of the folder (or the folder) in the editor (`projects.openPath`) or the file browser (`projects.reveal`). |

`projects.openPath` (beyond, the person's alone) opens a file outside every
project in the editor.

## 5. Settings → Scripts

General group. "In the folder": each file with the settings that use it and
their state; its menu opens it in the editor or shows it in Finder. "Outside
the folder": each command a setting runs from elsewhere, with Move here where
it is a movable script. A changed use says it is stopped, and why, with
Re-pin. Re-pin and Move here both ask first, naming the file, the setting and
that a trigger pauses, and say afterwards what happened. "New script" writes a
starting file and says how to make it executable and where to set it.
