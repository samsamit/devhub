# Pages in a chat's context, and a page's sections as context (spec)

T-28. Builds on pages (T-6, `pages.md`, ADR 0003), the context picker (T-26,
`context-picker.md`, ADR 0007) and pick mode (T-27). The seam changes are
ADR 0008.

## 1. The words

- **Chat**: a session or a room, the two places with a composer.
- **Linked page**: a page linked to a chat (beside its one ticket). A chat
  may have several pages and a page several chats.
- **Pinned chip**: a linked page's chip in that chat's composer. It is there
  without picking and goes with every message sent there.
- **Section**: a part of a page the person can point at: an `h2` and what
  follows it up to the next `h1` or `h2`, a `figure`, a `table`, an `svg`, a
  `bars` chart, a `card` or a callout (`note`, `ok`, `warn`, `danger`,
  `wait`; not a `badge`).

## 2. Linking a page to a chat (pages feature)

- `Page.chats`: `{ kind: "session" | "room", id }[]`, in the order linked.
  Stored in `pages_chats` (page, chat kind and id, and what the chat last got:
  its revision and text).
- `pages.create` links the page to the session that wrote it, or to that
  session's room when it is a room member (looked up through `rooms.list`,
  best-effort: rooms off or a failure links the session).
- **`pages.linkChat`** (write, project scope): `{ projectId, id, chat: { kind,
  id }, linked: boolean }` → `{ page }`. The person links any session or room
  of the page's project (through `sessions.list` and `rooms.list`). An agent
  links only its own chat: its own session (the lead's may work in another
  project) or a room it is a member of, so it can't put a page into the context
  of a session it doesn't drive (ADR 0002). Unlinking takes any chat. Linking or unlinking adds one to the
  revision and emits `pages.saved`, as a ticket link does.
- Heard events: `sessions.removed` and `rooms.removed` drop their links.
- **The page view** shows the linked chats on its line ("In: Build T-24 ×,
  T-24 room ×") and a "Link to a chat…" action listing the project's
  sessions and rooms.
- **The composer**: an attached page's chip offers "Keep in this chat",
  which links it; a pinned chip offers "Unpin from this chat", which unlinks
  it. This is how a session's own screen links and unlinks (the session
  header stays the sessions feature's own; the composer is where the
  person handles a chat's context).

## 3. Pinned chips (core context layer)

- A context kind may offer `pinned` (ADR 0008): its items linked to a chat,
  live, with `pin` and `unpin`. The composer of a session or a room passes its
  chat to `useContextDraft({ chat })`, which shows those items first, with a
  pin mark. Core never names pages.
- A pinned chip's modes: **Changes** (default), Brief, Full. A mode other than
  Changes holds for the next message; after a send it is Changes again.
  **Skip this message** leaves it out once; **Unpin from this chat** unlinks.
- **Changes** (new mode `changes`): the provider writes what changed since
  this chat last got the page. The first time it is the page's brief; then a
  line diff of the page's text since the revision the chat last got (at most
  80 changed lines, then a note to read it with `pages.get`); "unchanged"
  when nothing changed. Every pinned item says the page's id, project and
  revision, that it stays linked to this chat, and to read it with
  `pages.get` and change it with `pages.update`.
- `hub.context` takes `chat` and `sending`. Only a read with `sending: true`
  for a chat records what that chat got (the revision, and the text as far as
  it went: a Brief's first 6,000 characters), so sizing a chip records
  nothing. A send that asks first (a large budget) reads without recording,
  and records only once the person sends it. A room post to one member
  records nothing, so the others still get the changes. A send that fails
  after the read keeps the record: the next message's Changes may miss that
  diff (it still names the revision; the agent can read the page).
- A chat's own save is what it has (T-101): when a session saves a page
  (create or update), the record of its own session chat, or of a room chat
  it is the lead of, moves to the new revision, so the person's next message
  doesn't send the chat its own edits back. Only a record that was current
  before the save moves: an edit someone else made in between still shows.
- Pinned and picked chips together are at most 10 per message: pins go
  first, a pin past the tenth shows as skipped, and nothing is added or
  included past the cap.

## 4. Sections as context (`page-section`)

- **Anchors**: `sections.ts` in pages is one pure tag scanner, shared by the
  server and the browser. It finds the sections in document order and gives
  each a stable anchor: the element's own `id` when it is a plain one,
  else a slug of its title (`failures-by-cause`), else `<kind>-<n>`; a repeat
  gets `-2`, `-3`. Titles: an `h2`'s text; a figure's `figcaption`; a
  table's `caption`, else the heading before it; an svg's `<title>` or
  `aria-label`; a card's or callout's first heading or `strong`.
- **Drawing**: the view stamps `data-dh-section="<anchor>"` on each section's
  start tag (the same scanner, before the frame's own clean-up) and the
  stored HTML stays as written (agents' edits still find their text).
- **Measuring**: dev-hub's own nonced frame script, which already reports the
  height, also reports each stamped element's box (the attribute is named
  afresh per view, `data-dh-section-<random>`, so markup can't add one) (an `h2`'s box
  runs to the next `h1` or `h2`) on load and on resize. Page markup runs no
  code, so only dev-hub's script measures. The view takes boxes only from
  this render's frame and token, for anchors its scanner found, and clips
  them to the frame.
- **Picking** (T-27's pick mode): while a composer picks and accepts
  `page-section`, the view draws a box per section over the frame, in its own
  DOM, each `pickable` as `page-section` with target `<page id>/<anchor>` and
  title "Page › Section". Bigger boxes lie under smaller ones, so the chart
  inside a section is the one clicked. Outside pick mode nothing is drawn.
- **The provider** (`page-section`): reads the page, finds the anchor with the
  same scanner and gives "Section "Failures by cause" (table) of page "Retry
  plan", revision 5, anchor failures-by-cause", the page's id and project, and
  the section's text: a table's rows as `a | b`, an svg's `<title>`, `<desc>`
  and `<text>` labels, other sections' text without markup. Full is the same,
  cut later. A missing anchor (the page changed) is not found.

## 5. Safety

- The sandbox, the CSP and "no scripts in pages" are unchanged (ADR 0003).
  The one new thing in the frame is more measuring in dev-hub's own script;
  its messages are trusted as the others are (source, token, shape, clamp).
- Page and section text go through core's block like every item: data, not
  instructions, and unable to close or open the wrapper. Titles are one
  line. The scanner only reads; it adds a fixed attribute with a slug value
  (`[a-z0-9-]`, or an id matching `[A-Za-z][\w-]{0,63}`).
- Picking stays the person's (`hub.context` is `agents: false`); linking is a
  write verb any session with pages' write switch has, as `pages.link` is.

## 6. What it doesn't cover

- A page's CSS can lay elements over others, so a box can sit over something
  drawn by another element; the chip's title says which section went.
- Sections are the kinds listed in 1: an `h3`, a list or a paragraph can't
  be picked on its own (pick the section around it).
- An anchor from a slug changes when its title changes; a picked chip whose
  section is gone is sent as not found. A fallback anchor (`table-2`) counts
  sections, so after an edit adds a table before it, it names the next one;
  the item's title says which section went.
- Page markup can break the measuring (it can't forge a box): the script takes
  its DOM methods from the prototypes and stops quietly on an error, which
  only turns picking off for that page.
- No history of a page: Changes diffs against the text the chat last got,
  kept beside the link, not against older revisions.
- The session header gets no page control of its own (section 2).

## 7. Tests

- `sections.ts`: kinds, titles, anchors (id, slug, repeats, fallback),
  nesting, svg labels, table cells, raw text and comments skipped, stamping.
- `pages.linkChat`: links and unlinks, refuses a chat outside the project,
  allows the calling session, emits; `pages.create` links its session or
  room; removed sessions and rooms drop links.
- Provider: Changes first time, after a change (diff), unchanged, records only
  when sending; `page-section` brief of a table and an svg, missing anchor.
- `hub.context`: passes chat and sending; `changes` mode in the block.
- Client: pinned chips appear, reset after a send, skip and unpin; frame
  boxes accepted only from the frame and for known anchors.
