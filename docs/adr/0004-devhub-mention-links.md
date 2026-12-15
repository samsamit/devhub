---
status: proposed 2026-12-03 (T-20), built with the mentions spec
---

# Agents mark mentions with `devhub:` links; the person alone reveals paths

Live mentions (`docs/specs/mentions.md`) let a chat's text name tickets,
pages, sessions, files and paths as chips. Two parts of it are hard to
reverse: the link form agents write into transcripts (Claude's files keep it
forever, so every later dev-hub must still read it), and a verb that makes
the person's desktop act on a path an agent wrote.

## Decision

1. **One link form, `devhub:<kind>/<target>`**, in ordinary Markdown links:
   `[T-12](devhub:ticket/T-12)`. The kind names a registered mention kind;
   the target is the rest, percent-decoded. Core owns the form
   (`core/mentions.ts`) and the sentence agents read about it; features own
   the kinds. A kind no running feature registers renders as its link text,
   so an old transcript never breaks. Plain text is recognised best-effort on
   top; the link form is the exact way.
2. **Revealing a path is the person's alone** (`projects.reveal`,
   `agents: false`). It only reveals (`open -R`, `explorer /select,`, the
   folder through `xdg-open`), passes the path as one argument to `execFile`,
   never through a shell, and refuses a path that doesn't exist. It never
   opens, runs or reads the file. An agent's text can put a chip on screen;
   only the person's click acts on it.

## Considered

- A custom Markdown directive (`:mention[T-12]`): not rendered by anything
  else that reads Claude's transcripts, where a link still reads well.
- `xdg-open` on the file itself (Linux): opens it, which a reveal must not do.
