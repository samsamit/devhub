# Pages: HTML pages agents write, shown live in dev-hub (spec)

T-6, asked for by the person on 2026-12-03 and approved with this spec the
same day. The sandbox is ADR 0003 (`docs/adr/0003-agent-pages-sandbox.md`).

## Goal

An agent (the lead, a room member) writes a page: a plan, an explanation, a
design, with headings, tables, diagrams and charts. It keeps the same page
current as the conversation goes on. The person watches it in a pane while
they plan, and finds it on the ticket it concerns afterwards.

## 1. The words

- **Page**: one HTML document an agent wrote, in one project, with a title and
  a revision that counts its saves. Optionally linked to one ticket.
- **Base**: dev-hub's stylesheet every page is shown with, so a page looks like
  dev-hub without styling of its own (section 5).

## 2. Where pages live

In SQLite, table `pages_pages`, dev-hub's own data (P1). Claude Code has no
piece for an HTML page: its plans folder holds plan mode's `.md` files, and a
file in the project would go into git and could be changed with Write or Edit
outside the verbs, with no event, no checks and no link.

Show in Finder (T-52) gives a page a file only when the person asks:
`pages.reveal` writes the current revision as a standalone document (dev-hub's
light tokens, a policy that runs no scripts) to
`$DEV_HUB_HOME/pages/<projectId>/<id>.html` and reveals it through
`projects.reveal`. From then on every save rewrites that file and deleting the
page (or its project) removes it, so the file never goes stale. It is a copy:
SQLite stays the source, and an edit to the file doesn't reach dev-hub. Writing
every page on every save was the other choice; a file per page nobody looked
for isn't worth it.

## 3. Verbs

All are `scope: { project: "projectId" }`, so a session's tools keep them to
its projects.

| Verb            | Risk    | Input → output                                                                     |
| --------------- | ------- | ---------------------------------------------------------------------------------- |
| `pages.create`  | write   | `{ projectId, title, html, ticketId? }` → `{ page }` (left out: the session's own ticket; `session-tools.md` 7) |
| `pages.update`  | write   | `{ projectId, id, title?, html? or edits?, revision? }` → `{ page }`               |
| `pages.get`     | read    | `{ projectId, id, section? or from?/to? or find? or outline?, text? }` → `{ page }`, or a part of it (3.1) |
| `pages.list`    | read    | `{ projectId, ticketId? }` → `{ pages }` (no HTML), the latest change first        |
| `pages.link`    | write   | `{ projectId, id, ticketId: string or null }` → `{ page }`                         |
| `pages.linkChat` | write  | `{ projectId, id, chat: { kind, id }, linked }` → `{ page }` (T-28, `page-context.md`) |
| `pages.delete`  | approve | `{ projectId, id }` → `{ id }`; the person's alone                                 |
| `pages.reveal`  | write   | `{ projectId, id }` → `{ path }`; writes the page's file and reveals it; the person's alone (`agents: false`) |
| `pages.guide`   | read    | `{ projectId }` → `{ guide }`: the base's reference, with an example               |
| `pages.attach`  | write   | `{ projectId, id, path, name? }` → `{ page, file }`: stores a video or image with the page (T-98, section 7) |
| `pages.detach`  | write   | `{ projectId, id, name }` → `{ page }`: removes one                                 |

- A page: `{ id, projectId, title, html, revision, ticket: { id, key } | null,
  chats: { kind: "session" | "room", id }[], files: { name, type, size, url, attachedAt, used }[], createdBy, updatedBy, createdAt, updatedAt }`. `createdBy` and `updatedBy`
  are the dev-hub session that made the call, or null (the person, the CLI).
- The title is one line of 1 to 200 characters; the HTML at most 500,000
  characters. The HTML is a body fragment and is stored as written (ADR 0003:
  the frame is the boundary, not a sanitiser).
- `pages.update` takes the whole new `html`, or `edits`: `{ find, replace }`
  pairs applied in order, each `find` found exactly once in the text as it is
  at that point; one that is missing or found twice refuses the whole call.
  `revision`, when given, must be the page's current one (two agents in a
  room). Each save adds one to the revision.
- `pages.link` resolves the ticket (its id or key) through `tickets.get`; it
  is refused while the tickets feature is off. `pages.create` takes the same
  `ticketId`.
- Events: `pages.saved` carries the whole page after each create, update or
  link; `pages.removed` carries `{ projectId, id }`.
- Heard events: `tickets.removed` unlinks that ticket's pages;
  `projects.removed` deletes the project's pages.

**Who writes.** The lead has every write switch on by default. A room member
writes once the person switches pages' write on for its role (roles start with
read only). An ordinary session gets the read verbs of its project, as core
gives every session, so it can read and show pages but not write them.

The feature requires `projects`, is off by default and is switched on in
Settings.

### 3.1 Reading a long page in parts (T-119)

An agent's tool output holds some 55,000 characters, and a page's HTML may run
to 500,000, so `pages.get` reads a long page in parts. Offsets are characters
of the HTML as stored, so a part's HTML is what `pages.update`'s edits find.

- **Whole**: `{ projectId, id }` gives `{ page }` as before. Agents (in-session
  tools, `devhub mcp`) get it whole only up to `READ_MAX` (40,000 characters
  of HTML); past that their reply (`agentReply`) is `{ page, outline, note }`:
  the page without its HTML (its `size`), the outline and how to read on. The
  UI, the CLI and `ctx.call` keep the whole page. A short page is unchanged
  for everyone.
- **Outline** (`outline: true`, any size; with `from`/`to`, the sections
  that start between them): `{ page, outline: { sections, more?, next? } }`.
  Sections are the scanner's (`page-context.md` 4: `h2` sections up to the
  next `h1` or `h2`, figures, tables, charts, cards, callouts, each element
  to its end tag's end) with `{ anchor, kind, title, from, to, chars, in? }`,
  `in` the innermost section holding it whole. The list is kept to 20,000
  characters of JSON: past that the nested sections go first, then the last
  ones; `more` counts what was left out and `next` is where the first one
  left out at the end starts. The agent's reply never throws (core would
  then answer with the whole page): a failed outline leaves the reply
  without one.
- **A part**: `section` (an anchor) or `from`/`to` (clamped to the page; `to`
  left out runs to the end) gives `{ page, part: { section?, from, to, text,
  content, next?, end? } }`. A part longer than one read is cut at the last
  tag start in the read's second half; `next` is where the rest starts and
  `end` where the part asked for ends. An unknown anchor is refused, naming
  `outline: true`.
- **Text** (`text: true`, with a section, a range or alone): the part's text
  as a section's context gives it (no tags, styles, scripts or svg shapes; a
  table's rows as `a | b`, an svg's labels kept), cut by its own length at
  `READ_MAX`. Edits are copied from the HTML, never the text.
- **Find** (`find`): `{ page, find, matches: { at, section, context }[],
  total }`, the HTML searched ignoring case; the first 20 places, each with
  the innermost section holding it (or null) and 120 characters of HTML on
  each side.
- One of section, from/to, find and outline per call (outline takes
  from/to); `text` doesn't go with find or outline.
- `pages.update` is unchanged: an edit's `find` must be in the whole page
  once, so an agent that read a part copies enough of its HTML to be unique
  (`find` shows how often a text is) and gives the part's revision.

## 4. Showing a page

- **The view `pages.page`** (`{ projectId, id }`), opened by an agent with
  `hub.openView` (on the right) or from the sidebar or a ticket. Its title is
  the page's, live. A line above the page says who wrote it, when it last
  changed (the exact time on hover), its revision, and its ticket's key as a
  link to the ticket. Below it, the page in its frame, as tall as its content,
  so the pane scrolls it and keeps the reader's place when the page changes.
  Loading shows a skeleton; a deleted page says so; an error shows its message
  and a retry. Delete is in the view's menu, behind a confirmation.
- **Live**: the view applies `pages.saved` for its page and redraws the frame.
  A change of light or dark redraws it too.
- **In the sidebar**: the sidebar is one tree per project (T-8), so pages
  sit in it rather than in a section of their own. Each project with pages has
  a "Pages (n)" folder after its tickets, rooms and sessions, the latest change
  first; a page linked to a ticket the tree shows is listed under that ticket
  instead. A row opens the page (Alt-click: on the right), its full title on
  hover. A project without pages shows no folder. Delete is in the view's menu.
- **On a ticket**: through the ticket page's `tickets.ticket` outlet, a Pages
  section lists its pages; one opens on the right. Without pages it shows
  nothing.

Interactivity: a page is read only (ADR 0003). Absolute links open in a new
browser tab (never dev-hub's own address); relative links do nothing; an
in-page `#anchor` scrolls the pane.

## 5. The base

dev-hub draws every page with its base stylesheet first (`template.ts`). The
page fills its pane (T-91): its own HTML decides its width, and `narrow` gives a
part the app's centred column (60rem, `--container-content`, T-80). Tables are
as wide as their content and scroll sideways inside themselves; an svg with only
a `viewBox` grows to at most 60rem. The
colours are dev-hub's own tokens, read from the app when the page is drawn, so
light and dark follow the app. It styles headings, paragraphs, lists, links,
code, quotes, tables, figures, `details` and SVG, plus a few classes: callouts
(`note`, `ok`, `warn`, `danger`, `wait`), status badges, `grid` with `card`,
`cols`, `kv`, `steps` and `bars` (a bar chart in CSS). `pages.guide` gives
agents the reference and an example.

## 6. Not planned

Page scripts and chart libraries, answers on a page, a page's history, export
to a file, pages in the plan field, ordinary sessions writing pages (that is a
core change to propose).

## 7. Files on a page (T-98)

Videos and images stored with a page, in core's file store (`docs/specs/files.md`)
under the page's id, so the page keeps them when the worktree they were made in goes.

- `pages.attach` copies a file from an absolute path. After `realpath`, the path must
  be inside the project's folder, `os.tmpdir()` or `/tmp`. dev-hub reads it on the
  server, outside the session's own permission rules. That is on purpose: only
  images and videos are ever copied, and an agent could inline the same bytes as
  `data:` today. Accepted types: PNG, JPEG, GIF, WebP, MP4 and WebM, read from the
  bytes. At most 50 MB a file and 200 MB for a page's files together. The name is
  URL-safe (anything outside `[A-Za-z0-9._-]` becomes `-`), and the same name
  replaces the file. Like `pages.link`, it adds one to the revision.
- Pages keeps `pages_files` (page, name, file id, type, size, attached at); the
  bytes and the id are core's. A file is `used` while the HTML contains
  `files/<name>`. At each save, a file that isn't used and was attached more than
  24 hours ago is removed. Deleting the page, or removing its project, removes all
  its files.
- The view resolves `src` and `poster` = `files/<name>` to the file's
  `/api/files/<id>` (ADR 0003, decision 7).
