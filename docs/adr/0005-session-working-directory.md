---
status: accepted 2026-12-03 (T-21), building agent
---

# A session may run in a workspace inside its project folder

Workspaces (`docs/specs/workspaces.md`) start a ticket's sessions inside the
ticket's own folder (a git worktree or a custom folder), not the project root. Until now
a session's working directory was always its project's folder.

## Decision

1. `sessions.start` takes an optional `directory`. A session stores it and
   runs there on every start and resume; its transcript, git branch and
   Claude Code settings are that folder's. Without one it runs in the project
   folder, as before.
2. The session keeps its project: its `projectId`, its tools' scopes, its
   switches and every check made by project stay the project's.
3. sessions accepts a `directory` only when, by real path, it is the project
   folder or a folder inside it that `workspaces.get` reports as one of the
   project's workspaces. The same rule holds for every caller (the person, an
   agent, a feature), so no caller needs the person's word to pass one, and an
   agent can't point a session at a folder of its choosing (a subfolder with
   its own `.claude/settings.json`, say). With workspaces off, only the
   project folder is accepted.
4. A session whose folder is gone doesn't resume elsewhere: Claude Code keys a
   transcript by its folder, and running in another one would split it. The
   resume is refused, saying so.

## Why it is hard to reverse

Sessions' transcripts live under their folder's name in Claude's projects
folder. Once sessions run in workspaces, moving them back (or allowing folders
outside the project) changes where their history is and what reads it.

## Considered

- **A user-only `directory`, passed by tickets as the person** (`asUser`).
  tickets.start is an agents' verb; passing the person's word on for it would
  make a path an agent asks for look like the person's.
- **Any folder the workspace command prints.** A custom command may place
  folders beside the repo; allowing them would make "kept to the project" a
  promise about tools only, not files. Folders nested inside the repo fit.
