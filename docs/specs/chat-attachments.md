# Chat attachments: any file, sent to Claude as a path (T-50)

**Status:** decided 2026-12-18 by the building agent. The full spec, with the
architecture review and the part shared with T-98, is the page linked to T-50.
Store: core's file store (`docs/specs/files.md`, T-98), its named copies.

## 1. What it does

- In a session's composer (and in the New session view), any file can be
  dropped, pasted or picked with the paperclip. Images (PNG, JPEG, GIF, WebP)
  still go inline as image blocks.
- Any other file is a **copy**. A browser gives a dropped file's bytes and
  name, never its path. dev-hub writes the copy to the session's folder of
  named copies (`ctx.files.copies`),
  `$DEV_HUB_HOME/files/_copies/sessions/<session id>/<name>`, and Claude gets
  the copy's absolute path at the end of the message, never the content.
- A real path is used only where dev-hub knows it: a project file chosen with
  `@` or the context picker. That stays an `@path` mention.
- Chips say which one happened. The composer's chip shows the name, the size
  and "copy". The chat history shows a path chip `name · copy`; a click
  reveals the copy in the file browser.

## 2. Rules

- Limits, checked in the browser and again on the server: 10 MB per file,
  25 MB and 10 files per message, no empty file (a dropped folder reads as
  one). With files on, an image too large to go inline (over 5 MB) or past
  the 10th goes as a copy. A refusal says what to do instead. `sessions.start` needs a prompt beside files; `sessions.send` takes
  files alone.
- Nothing changes on a refusal. The host checks everything first and copies
  only once the session's query is up. A failed write removes the copies
  already made.
- Each launch passes the session's folder and its ancestors' folders as
  `additionalDirectories`, so Claude reads the copies without asking. A path
  handed on to another session, or read from `claude --resume` in a
  terminal, is outside those folders: Claude asks first there.
- A subagent that resumes in place refuses files, as it refuses images.
- Deleting a session deletes its folder and its subsessions' folders.

- Copies older than 30 days go, and the folders left empty with them: the
  sessions feature sweeps when it starts and once a day while it runs (slice
  2). A chip in an older message then shows the copy as gone.

## 3. Later slices

3. Rooms: files in the room composer, copied per member session.
4. A text preview from the history chip, if the reveal in the file browser
   turns out not to be enough (a read verb, as `sessions.attachment` is for
   images; no route).
