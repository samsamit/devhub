# Hiring: spec (T-7)

Discussing a candidate, briefs and the recruiter came later: `hiring-discuss.md` (T-49).

The lead, or another dev-hub agent, writes an agent as a **candidate**. The person reviews
it and **hires** it. Only then does an agent file exist, in dev-hub's library (the default)
or in the project's personal library, and never in a `.claude` folder. This replaces agent
teams' planned slice 2 hiring (`rooms.proposeHire`, `rooms.hire`, `rooms.dropHire`;
`docs/specs/agent-teams.md` §5.1).

## Why

In-session tools may not write files every project loads (`harness.create` with scope
`library` or `user` is `beyond` for them), and `harness.create` refuses agents every field
that widens what agents may do. So the lead can't build the team it is meant to build
(D10). Hiring keeps one click of the person's between an agent's draft and every project,
as room proposals already do.

## Decided

The person (2026-12-03):

- The person chooses each hire's destination. The default is dev-hub's library, and the
  other choice is the project's personal library.
- No hire goes into any `.claude` folder.

This spec (2026-12-03, approved with the plan):

1. **Candidates are rows in SQLite** (`hiring_candidates`), each holding the whole agent
   file's text. No file exists before a hire, so no session, plugin or Claude Code scan can
   load a candidate.
2. **A candidate is the agent file's text** (`content`: YAML frontmatter, then the prompt),
   plus `reason` and a suggested destination `to` (`library` or `personal`, default
   `library`). It is the format `harness.create` takes and `harness.read` returns (P1). The
   lead proposes a draft by passing what `harness.read` gives it.
3. **Asked-for fields** are every frontmatter key other than `name`, `description`, `model`,
   `effort`, `systemPrompt` and `color`, so `tools`, `disallowedTools`, `permissionMode`,
   `hooks`, `mcpServers`, `skills` and any unknown key. Each is called out. The person may
   drop any of them at hire. `permissionMode`, `hooks` and `mcpServers` carry the note that
   Claude Code ignores them in plugin agents (the library is a plugin) and that rooms never
   pass them on (agent-teams §5.4). YAML merge keys (`<<`), anchors, aliases and non-text keys are
   refused, because they can hide fields (a dropped field could stay). A hire checks that
   every dropped field is gone. Content is capped at 50 KB, under the 60,000 characters a
   session's tool result keeps, so the chat's card can read it.
4. **Agents only.** Skills carry `!command` lines and whole folders, so they come later, once
   agents have been hired in real use.
5. **Changes to a hired agent.** A candidate whose name already exists at its destination
   is a change (`hiring.get`'s `current` holds that file). The page shows a diff of the current file against the
   candidate. Hiring it overwrites through `harness.write` with `previous` set to the text
   the person saw (`replacing`), so a file edited since then is refused, not clobbered.
6. **Revisions.** `hiring.update` bumps a candidate's `revision`. A hire names the revision
   the person saw and is refused when it differs, so no agent can swap in text the person
   hasn't seen. While a hire runs, `hiring.update` and `hiring.decline` are refused, and
   every change to a candidate applies only while it still waits at the revision read.
7. **One waiting candidate per name**, across projects. A second propose is refused and
   points to `hiring.update`.
8. **Every candidate belongs to a project**: the one it was proposed in, and the project of
   a personal hire. `projectId` is every verb's scope field, so a caller kept to projects
   sees only its own projects' candidates.
9. **A decline's reason goes back** to the session that proposed the candidate, as a
   message through `sessions.send` (best effort). It also stays on the candidate, which
   `hiring.list` shows.
10. **Sessions already running a role keep the version they started with.** Rooms passes a
    role inline and stores it on the session (§5.4), and a resume reuses it. A hired change
    applies to members started after the hire. Claude Code's own use of a library agent as
    a subagent reads the file when a session launches.
11. **The feature is off by default**, like `rooms` and `lead`. It requires `projects`,
    `sessions`, `harness` and `library`.

## Verbs

All of them are in `features/hiring`, with scope `{ project: "projectId" }`.

| Verb | Risk | Agents | What it does |
| --- | --- | --- | --- |
| `hiring.propose` | write | yes | Stores a waiting candidate (`content`, `reason`, `to`). It writes no file. Refused for a bad file (name, description, a `<<` key, anchors or aliases, over 50 KB) or a name that already has a waiting candidate. |
| `hiring.update` | write | yes | Revises a waiting candidate's `content`, `reason` or `to`, and bumps `revision`. The name can't change. |
| `hiring.list` | read | yes | Candidates, newest first, optionally by `status`, with `asks` and `hiresAs`. Without `projectId`, every project's (a session's tools must name a project they may see). |
| `hiring.get` | read | yes | One candidate with `current`: the agent file already at its destination (or at `to`), or null for a new agent. |
| `hiring.hire` | approve | no | The person's hire of a waiting candidate at `revision`, to `to` (default the candidate's), optionally with `content` (their edit, the same name), `drop` (fields left out) and `replacing` (the current file they saw, required for a change). Writes through `harness.create` or `harness.write` as the person, and sets `hired` and `hiredAs` (`dev-hub:<name>` or `personal:<name>`). |
| `hiring.decline` | write, `agents: false` | no | Declines a waiting candidate with an optional `reason`, and sends it to the proposer. |

Event: `hiring.upserted { candidate }`.

## Storage

`hiring_candidates`: `id, project_id, name, content, reason, destination (library |
personal), status (waiting | hired | declined), revision, proposed_by (user | agent),
proposer_session, decline_reason, hired_as, created_at, updated_at, decided_at`.

## Rooms

- A `rooms.propose` member names either `role` (a roster name) or `candidate` (a waiting
  candidate's id in the room's project). A candidate that would change an agent already
  hired is refused there: its diff belongs in Hirings. The room stores the candidate and its revision on
  the member (`rooms_members.candidate_id`, `candidate_revision`).
- `rooms.approve` (the person's) hires each candidate member first: `hiring.hire` as the
  person, at the stored revision, to the candidate's destination. It then starts the member
  as the hired role. A candidate that changed, was declined or was hired elsewhere is
  handled at that point: a change or a decline refuses the OK, and an earlier hire uses the
  hired role. Hires stay if a member then fails to start, since each was the person's OK.
- `rooms.roster` lists the agents of the library and of the project's personal library
  (`harness.list`, scopes `library` and `personal`), plus the project's waiting candidates.
- The room's proposal view shows a candidate member as "Candidate, hired when you OK", with
  its asked-for fields, destination and a Review link. The room's log gets no widget,
  because an open room gains no members until slice 2's `rooms.addMember`.

## Views

- **The Hirings page** is a center view, `hiring`. It opens from Settings → Agents →
  Hirings (an entry with `view`), from a widget's Review, and from the sidebar's top row
  "Hirings · N waiting", which renders nothing when none wait. It lists candidates grouped
  waiting, hired, declined. The selected one shows:
  - the reason, the proposer and the destination (a select: dev-hub's library, or the
    project's personal library);
  - the asked-for fields, each with a keep toggle;
  - the file, editable, or for a change a diff against the current file;
  - Hire and Decline (with an optional reason).
- **The chat widget.** Core's client gains `FeatureUi.toolViews: [{ verb, View }]`, published
  like `badges`. `sessions`' tool call renders the registered view under a
  `mcp__devhub__<verb>` line. Hiring registers one for `hiring.propose` and `hiring.update`,
  a card with the candidate's live status. It shows the name, description, model and
  effort, the asked-for fields, the reason and the destination, with Hire, Review and
  Decline. Hire from the card hires the version shown, as proposed.

## Safety

- A candidate is inert: only `hiring.hire` writes a file, and only into a library plugin
  folder.
- No agent hires or declines: `hiring.hire` is approve and `hiring.decline` is
  `agents: false`. `rooms.approve` is approve.
- No agent grants widening fields. They reach a file only through the person's hire, which
  runs as the user.
- `to` is `library | personal`, so a `.claude` folder can't be named. The hire also refuses
  a resolved path with a `.claude` segment.
- `revision` and `replacing` keep a hire to exactly what the person saw.

## Not planned

Skills as candidates; hiring into a project's or the user's `.claude`; members other than
dev-hub agents proposing; notifications on hire.
