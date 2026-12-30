# dev-hub

The one app a developer opens to work with Claude across all their projects.
These are the terms its decisions settled; the board (`docs/plan.html`) holds
the decisions themselves.

## Tickets

**Ticket**:
A piece of work in one project. It has sessions and possibly rooms.
_Avoid_: task (Claude Code's word), issue, card

**Number**:
A ticket's place in its project's counter; never reused.

**Key**:
A ticket's per-project handle: `T-` plus its number, such as `T-12`.
_Avoid_: id (the stored opaque id is a different thing)

**Structure**:
A project's ordered ticket states and fields; a project that sets none has the default (todo, doing, done; description and plan).
_Avoid_: schema, config, ticket type

**Field**:
A named, typed value a project adds to its tickets: text, markdown, choice, link, or a comment thread.
_Avoid_: property, attribute

**State**:
Where a ticket stands, named by its project; every state has a category.
_Avoid_: status (a session's live status), stage, column

**Category**:
`open` or `done`: how dev-hub reads a state whatever its name.

**Unknown state**:
A ticket's stored state that its project's structure no longer lists; the ticket counts as open until it is moved.

**Closing**:
Moving a ticket to a state whose category is `done`.

**Handoff**:
A ticket's field values as the next agent reads them.
_Avoid_: handover, notes, summary

**Document**:
A file a ticket's link field names, in the project or in Claude Code's plans folder. dev-hub never owns it.
_Avoid_: attachment

**Comment thread**:
An append-only list of comments that a project may add to its tickets as a field; every comment is posted on purpose, and dev-hub sets its author.
_Avoid_: activity, log, history

**Card**:
A ticket drawn as one compact item, in the Tickets section and on the board; what it shows is the project's to shape.

**Board**:
One project's tickets as cards, in one column per state.
_Avoid_: kanban, stages

**Ticket page**:
The view of one ticket: its header, its field sections, its sessions and rooms.

**Badge**:
A small mark one feature adds to another feature's items; tickets' badge is a ticket's key on each of its sessions.
_Avoid_: marker, tag

**Ticket's sessions**:
The sessions linked to a ticket directly, every level of their subsessions, and the members of its linked rooms other than the lead.

**Ticket block**:
The text about a ticket at the start of the first message of a session started on it.

**Brief**:
A ticket's block without the person's message, followed by a note for room members; a room's goal starts with it to work the ticket.

**Bound verbs**:
Tools a session has for one item alone, outside its tool switches: a ticket's sessions rewrite that ticket's fields and post to its thread (never its title or state); a session the person starts on a PR proposes actions on that PR.
_Avoid_: bound field write

**Proposed action**:
A GitHub write on a PR that an agent proposes and the person approves, edits or declines (a comment, a review with line comments, a reply, a resolve); only the person's approval sends it, as them.
_Avoid_: draft, suggestion

## Workspaces

**Workspace**:
The folder one ticket's work happens in, with its branch; its sessions run inside it.
_Avoid_: sandbox, environment

**Checkout** (`docs/specs/pr-session.md`):
A commit's files in a folder of their own, on no branch, for reading (a pull request under review). No session runs inside one.
_Avoid_: workspace, worktree (for the idea)

**Ask** (`docs/specs/workspace-cleanup-ask.md`):
A removal waiting for the person because uncommitted changes are the only thing in its way; one per workspace at most, shown in Needs you, answered with Remove anyway or Keep.
_Avoid_: prompt, confirmation

**Fingerprint**:
A hash of a workspace's uncommitted changes (`git status` and each path's size and times), so an ask is answered only for the changes the person saw.
_Avoid_: checksum, version

## Branch sync (`docs/specs/branch-sync.md`)

**Sync**:
One pass that brings a project's main branch up to date with its remote: fetch, compare, and move the local branch when nothing can be lost. It never pushes.
_Avoid_: pull, connectors' sync (tickets with their source)

**Local commits**:
Commits on the local branch its remote doesn't have; normal, since sessions merge tickets into local main without pushing.

**Blocker**:
What keeps a needed sync from moving the branch (uncommitted changes, a file in the way, commits on both sides).

**Sync setting**:
Whether and how dev-hub syncs a project's main branch; per project, off until the person switches it on.

**Problem**:
A project's one open item made from a blocker that stands: it asks the person once, or a session looks into it first. Skipped, it stays quiet until something else blocks.
_Avoid_: blocker (what one sync found)

**Connection**:
The repo's own git config that decides where git connects and what it runs; pinned when the person saves the sync setting.

## Ticket sources (connectors)

**Connector**:
Code inside the `connectors` feature that talks to one kind of system (`linear`, `custom`); also called a kind.
_Avoid_: adapter, integration

**Connection**:
The person's configured instance of a kind: a Linear workspace with its key, or one Custom command. Several projects may use one.
_Avoid_: workspace (for the general idea)

**Target**:
What inside a connection a project follows: a Linear team, or whatever a Custom command lists.

**Link**:
One project following one target of one connection, with its entry rule, agents switch and mapping. A project has at most one.

**Record**:
One item as a kind returns it; it becomes a ticket.

**Catalogue**:
The values of a link's records a mapping may read, by name, kept per link and refreshed only on Test.

**Enrichment** (`docs/specs/enrichment.md`):
A link that fills named fields on a project's tickets from a Custom command asked about one ticket at a time; it never makes, closes or moves a ticket. The link tickets come from is the **source link**, at most one per project.
_Avoid_: extra, probe, computed field, role (a role is an agent file)

**Provided field** (`docs/specs/provided-fields.md`, ADR 0004):
A read-only ticket field a running feature adds to every project's tickets, named `<feature>.<name>` (`pulls.checks`); only that feature writes it, and it leaves every view while the feature is off, its values kept.
_Avoid_: plugin field, virtual field, computed field

**Contribution** (core, ADR 0004):
What a running feature adds to another feature's customisation: records beside a document's own, entries in its default; never stored in the document.

**Enrichment rule** (proposed, not built):
The conditions saying which tickets an enrichment asks about, in the card's condition vocabulary.

## Sessions and agents

**Room**:
A team of agents on one goal in one project; one way to work a ticket.
_Avoid_: piece of work (that is a ticket), team

**Sidebar group**:
The user's own folder of sessions across projects. It carries no meaning for tickets.
_Avoid_: folder, project

**Role**:
An agent file in dev-hub's library or a project's personal library, run as a session.
_Avoid_: persona, agent type

**dev-hub agent**:
The lead or a role in dev-hub's library; only these have tool switches.

**Ordinary session**:
A session in a project that runs as no role: read verbs for its own project and opening a view, plus its ticket's bound verbs while it is one of a ticket's sessions.
_Avoid_: plain session, worker

**Tool switch**:
On or off for one dev-hub agent, one feature's verbs (dev-hub's own verbs are one more group), and read or write. It governs the agent's own tools, not work it delegates.
_Avoid_: permission, grant

**Floor**:
The verbs no agent ever gets: approve verbs and the user's own (`agents: false`) verbs.

## Claude providers

**Provider**:
One way to run `claude` that dev-hub starts sessions on: a name, a colour, a binary, a config folder, launch arguments and environment values. It holds no credential; how it signs in is the person's own setup.
_Avoid_: account (what `claude` reports a provider is signed in as), profile, instance

**Default provider**:
The provider new sessions start on. Exactly one.
_Avoid_: active, current, main

**Claude's own folder**:
The config folder `claude` uses when dev-hub sets none: `CLAUDE_CONFIG_DIR` as dev-hub got it, else `~/.claude`. dev-hub never sets `CLAUDE_CONFIG_DIR` to it.

**Home folder** (of a session):
The config folder that holds its transcript, fixed when it first starts. A session switches only between providers on it.

**Shares sessions** (providers):
Two providers on the same config folder: their sessions can switch between them.

**Wrapper script**:
An executable the person names as a provider's binary, which sets what it needs (a token from the keychain, say) and ends with `exec claude "$@"`.

**Account**:
What `claude` reports a provider is signed in as: email, organization, plan, token source.

## Liquid UI

**Liquid UI**:
Principle P8: a feature's data and views shaped per project as data, conditions included, never as code.
_Avoid_: generated UI, theming

**Customisation**:
One validated document per feature, name and project, made of names picked from what the feature offers.
_Avoid_: config, settings, layout

**Default**:
A feature's built-in document, in force when a project sets no customisation.

**Part**:
A built-in piece a view can show, chosen by name, such as `key` or `field.plan`.
_Avoid_: widget, component

**Slot**:
A named place in a view where parts go: a condition list such as the page's `sections`, or one of a layout row's `left`, `center` and `right`.
_Avoid_: region

**Layout**:
A customisation kind (ADR 0005): rows in order, each with a left, a center and a right slot of items, such as the ticket card's.

**Item**:
One thing in a layout's slot: a part, the element drawing it and that element's options, when it shows, and its priority when space runs out.

**Element**:
What draws an item's part: text, badge, chip, dot, icon with text, or link; each supports its own options (size, weight, tone, …).
_Avoid_: widget, style

**Condition**:
A check that one of a feature's subjects is, is not, or is empty of a value; it decides only whether its entry shows.
_Avoid_: rule, expression, filter

**Subject**:
A named fact a feature declares for conditions, such as a ticket's state or one of its fields; its type decides which checks apply.

**Stale name**:
A name a customisation uses that its feature no longer offers, such as a removed field; an entry naming it shows nothing, and the document stays in force.

**Tone**:
A pick from core's fixed status tones for a part's entry; not per-project styling.
_Avoid_: colour, style
