# Live mentions in chats (T-20, slice 1)

In the chats (the lead's chat, session transcripts, room logs, ticket notes)
mentions of things dev-hub knows render as **chips**: a hover card with a
short summary, a click that opens the thing. Chips are live (D13): a ticket's
state or a session's status changes on the chip while the person reads.

Slice 2 (PRs, commits, branches, rooms, hiring candidates, small actions on a
chip) is a later ticket.

## 1. The seam: one mention layer in core (D8, P8)

- **Link form** (`core/mentions.ts`, shared by server and browser):
  `devhub:<kind>/<target>`, e.g. `[T-12](devhub:ticket/T-12)`,
  `[shots](devhub:path//tmp/t12-shots)`. The target is everything after the
  first `/`, percent-decoded. `MENTION_GUIDE` is the sentence that tells
  agents about it; the sessions feature puts it in every dev-hub session's
  `devhub` MCP instructions (the lead's and roles' included).
- **Registry** (`core/client/mentions.ts`): a feature's UI registers
  `mentions: MentionKind[]` in `defineFeatureUi`. A kind has a `kind` name, an
  optional `find(text, context)` that recognises it in plain text, and a
  `Chip` component. The shell publishes the running features' kinds plus its
  own (`settings`) on every registration, as with badges; a feature switched
  off drops its chips at once.
- **Rendering** (`core/ui/custom/Markdown.tsx`): a remark pass turns every
  recognised mention into a `devhub:` link; the link renderer looks the kind
  up and renders its `Chip`, or the link text when no running feature has the
  kind. `<Mention kind target label />` renders one outside Markdown (a ticket's
  hover card shows its waiting session's request this way, so tickets never
  import sessions).
- **Context**: `MentionScope` (a React context) carries the chat's project,
  so `src/a.ts:42` resolves in the session's own project. The lead's chat has
  no project: there a file needs the link form with `?project=<name or id>`.
- **Chip anatomy** is one custom component, `MentionChip` (core/ui/custom,
  inventory 7 of 8): icon, label, optional status, the hover card (title,
  facts, actions), the click and the menu. Every feature's chip looks alike by
  construction, as `SidebarButton` does for rows.
- **Opening and the menu** (T-64): a chip that names a view (`view`) opens it
  in the **right pane** on a click, wherever the chat is. A chat in the center
  stays; a chat in the right pane is replaced there, and that pane's history
  (T-60) brings it back with Back. Alt-click opens it in the center instead.
  Right-click opens a menu drawn by the row menus' own renderer (shadcn
  ContextMenu): Open on the right, Open in the center (hint ⌥Click; hidden
  below `md`, where the right pane covers the center), a separator and Copy
  link, the chip's `devhub:` link (`formatMention`, from core's `Mention`
  through `MentionLinkContext`), which says "Copied" (or "Couldn't copy the
  link") beside the chip and in a polite status. A chip with one action of its
  own (`onOpen`: Answer, Show in file browser, a Settings page) shows that
  action instead of the two open items; one with a view and an action (a file,
  which may open in an editor) says which its click does (`clickRuns`) and
  shows both, that one first; a chip with no action shows only Copy
  link. Keyboard: on a focused chip the ContextMenu key and Shift+F10
  (`aria-keyshortcuts`) open the menu (the chip raises the `contextmenu` event
  itself, beside the chip, as browsers differ on where they put it, and drops
  the native one of the same press); items work with the arrow keys, Enter and
  Esc. An open item runs once the menu has closed and focuses the pane it
  opened; Copy link and `onOpen` actions return focus to the chip. The hover
  card stays shut while the menu is open and for a second after. Chips stay
  selectable text. The chip's accessible name includes its status.
- **A replaced chat keeps its draft**: a composer's unsent text, pasted images
  and picked context chips are kept in browser memory per chat (kind and id,
  `core/client/chat-drafts.ts`, `useKeptState`) and are there when the chat is
  shown again; a send clears them, a reload loses them. Only the last 20 chats
  are kept, and a removed session or room's draft is cleared.
  `addToChatDraft(chat, option)` adds a chip to a chat's kept draft while the
  chat is not shown.

## 2. Recognition: exact for agents, best-effort for text

- A `devhub:` link is exact.
- Plain text is recognised best-effort, never inside fenced code. Inline code
  counts only when the whole span is one mention (`` `T-12` ``,
  `` `src/a.ts:42` ``, `` `/tmp/x` ``); the chip then keeps the code look.
- Overlaps: the earliest match wins, then the longest.
- A best-effort match the feature doesn't know (no ticket `UTF-8`, no such
  session, a path that doesn't exist, a ticket key two projects share in a
  chat of neither) renders as the plain text it was. One exception: `PR #12` in a
  project's chat is that repo's PR even when pulls doesn't hold it (`code-references.md` 1.1). A link-form mention of something
  gone renders muted with "not found" in its hover card.

## 3. The kinds in slice 1

| Kind | Owner | Text form | Hover card | Click |
| --- | --- | --- | --- | --- |
| `ticket` | tickets | a known key (`T-12`, `ENG-43`) | state, title, sessions' status (with Answer when one waits) | ticket page, right pane |
| `page` | pages | link only | title, revision, linked ticket | the page, right pane (live) |
| `session` | sessions | a known session id (a UUID) | live status, provider | its transcript, right pane |
| `request` | sessions | link only (`devhub:request/<session id>`) | what it asks | Answer: the Needs you deck opens on that card |
| `file` | projects | a relative path with a folder and an extension, lines optional (`:42`, `:L10-L24`, `:10-24`, `#L10-L24`), in the chat's project | path, project, size, the lines | read-only preview with the lines marked, right pane, with Show in Finder and Open in <editor>; or the editor itself, as Settings → Files says (`file-view.md` 2) |
| `path` | projects | an absolute path or `~/…` with two or more parts | the path, exists, file or folder | reveal in the file browser |
| `settings` | shell | `Settings → Page → …` (`→`, `->`, `›` or `>`) whose first part is a page's title | where it goes | Settings at that page; after Projects or Project settings, `<project> → <part>` opens that part on Project settings (T-18) |
| `pr` | pulls | `PR #123`, a bare `#123` pulls knows (`code-references.md` 1.1), or `devhub:pr/123` (#123's title and state; the PR page) or `devhub:pr/123/src/a.ts:L10-L24?commit=<sha>&side=head\|base&project=<name>` (path, lines, commit, side, state; the `pulls.lines` view) | the PR's title, state, file, lines, side and commit | the PR page, or the lines, right pane (T-64, `code-references.md`) |

"T-6 is waiting for you" is covered by the ticket chip: its status says
Needs you and its hover card holds the waiting session's request chip with
Answer. Matching the phrase itself would be fragile; agents can also write
`[T-6 is waiting](devhub:request/<session id>)`.

## 4. Verbs (projects feature)

All but `projects.editor` are the person's alone (`agents: false`): they show things on the
person's own screen, and agents have their own file tools. None sends
anything about a path anywhere; they run on the person's machine only.

- `projects.pathInfo { path }` (read, scope `beyond`): expands `~`, requires
  an absolute path, `stat`s it: `{ path, exists, kind: file | dir | other, size }`.
  Reads no content. Refuses a path that could reach another machine: Windows
  UNC and device paths (`\\host\share`, `\\?\`, `\\.\`) and the automount
  roots `/net`, `/Network`, `/afs`, `/smb`, `/nfs` (the browser doesn't ask for
  them either). A share the person mounted themselves (`/Volumes/…`, a mapped
  drive) is theirs and stays allowed.
- `projects.reveal { path }` (write, scope `beyond`): reveals an
  existing path in the native file browser and nothing else: macOS
  `open -R <path>`, Windows `explorer.exe /select,<path>`, Linux (and the
  other Unixes) the freedesktop file manager's `ShowItems` through
  `dbus-send`, and when that fails or is missing `xdg-open` on the folder
  (the path itself when it is a folder, else its parent). The action's label
  follows the platform: Show in Finder, Show in Explorer, Show in file
  manager (`revealLabel` in `core/client`).
  Spawned with `execFile`, the path as one argument, never a shell string. A
  missing path is a `VerbFailure`. It never opens, runs or reads the file.
- `projects.readFile { id, path }` (read, scope project): a file inside a
  project the person added, read-only. Rejects absolute paths, `..`, and any
  path whose real path (symlinks resolved) leaves the project's real folder.
  Returns `{ path, size, text, truncated, binary }`: at most 256 KB of text;
  a file with NUL bytes in its first 8 KB is binary and returns no text. Once
  the file is open its real path must still be the one checked, so a folder
  swapped for a symlink in between is refused.
- `projects.editor {}` and `projects.openInEditor { id, path?, line? }`: the
  person's external editor, theirs to set in Settings → Files
  (`file-view.md` 3 and 4); without one set, `$VISUAL` or `$EDITOR`. Opening has
  the same containment as `readFile`.

## 5. The file preview

`projects.file` view (`{ project, path, line? }` for one line, `{ project, path, from, to }` for a range), opened in the right pane:
a header with the path, project and size, Show in Finder (the reveal verb on
the file's absolute path) and Open in <the editor's name>, then the file in core's `CodeBlock` with highlighting, scrolled to and
marking the lines cited: a bar in the gutter and a tint on every line of the
range, with screen-reader text, and the range's start (or the range, when it
fits) centred. The header reads `path:10–24`, the chip `a.ts:10–24` and its card
"Lines 10–24". Each range is its own entry in the pane's history. A range past
the end of the file marks what exists and notes how many lines the file has.
Core's `splitLineRange` / `formatLineRange` (`core/mentions.ts`) read and write
the suffix: `:42` and `:42:7` (column ignored) are one line, a reversed range is
swapped, numbers under 1 or over a million give no range; `:L10-L24` is what
agents write (`MENTION_GUIDE`). Binary or too large files say so.

**Excerpt and marking lines (T-64, slice 2).** With a cited range the view shows
the range with 5 lines above and below (`CodeExcerpt`, in core's
`PatchView.tsx`, over the highlighted whole file) and a **Whole file** toggle that keeps
the range in view and makes no history entry. A real gutter of line numbers
chooses lines: a click selects one, shift-click extends; dragging over the code
chooses the whole lines it touches (read on mouseup and keyup from every range of
the browser's selection; the selection itself is never changed, so Cmd+C copies as
usual). The selection starts as the cited range. Below the code a fixed **Add
bar** (outside the view's one scroller) names the lines (`Cited lines 10–24`,
`Lines 12–18`) and offers **Add to <chat>**, **Copy link** (the ranged
`devhub:file/…` link, with `?project=` unless the chat is in that project) and
**Clear**; the label opens From and To number fields, the keyboard and screen-reader
way to choose lines. How a chat is chosen and what an add does:
`context-picker.md` 7. A chip's click now records the chat it was in, so the view
it opens can add back to that chat.

## 6. Safety

- Reveal and the request chip's Answer are the person's: the reveal verb is
  `agents: false` (core refuses agent callers; tested), Answer only opens the
  deck, where the person answers with the deck's own buttons.
- Paths are shown and revealed for the person's own machine; nothing about
  them is fetched from or sent to anywhere else, and no path that could reach
  another machine is looked at (section 4). A path chip asks again whether
  its path exists when its card opens (an answer that it exists is kept 20 s,
  one that it doesn't never), so a folder made after it was named shows.
- Markdown keeps its rules: no raw HTML, `devhub:` is the only extra link
  scheme, and a `devhub:` link never becomes an `<a href>`.

## 7. Tests

- `core/mentions.ts`: parse and format the link form, round trip, bad input.
- Recognition: each kind's `find`, overlaps, fenced code skipped, whole
  inline code only, unknown kinds as text.
- Verbs at the seam: pathInfo (exists, missing, `~`, relative refused);
  reveal (argv per platform through an injected runner, missing refused,
  agent caller refused); readFile (inside, `..`, absolute, symlink out,
  binary, truncation, agent refused); editor and openInEditor (argv, none).
- UI: a chip per kind renders and opens its view in the right pane (Alt:
  center); the menu's items, Copy link, a chip with no action, the
  ContextMenu key and Shift+F10; a composer's draft survives a remount, is
  separate per chat and cleared by a send; a ticket chip's state
  changes on an event; the request chip's Answer opens the deck at its card.
- `pr` chip and `pulls.lines` view: `features/pulls/ui/pr-link.test.ts`, `lines.test.tsx`
  (`code-references.md` 7).
- CodeExcerpt: the excerpt and Whole file, the gutter's click and shift-click, a
  native selection mapped to whole lines (several ranges, a line only reached at
  its start left out, a press elsewhere not read again). The Add bar:
  `features/projects/ui/add-bar.test.tsx`.
