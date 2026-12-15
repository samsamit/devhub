# Setting proposals: spec (T-58)

**Status:** decided 2026-12-14 by the building agent (T-58), ADR 0016. For the
person to confirm.

Some settings are refused to agents on purpose: a project's workspace setting
(its custom command), the start mode, a schedule's looser mode, harness
settings, which projects the lead sees, an agent's tool switches. An agent
that sees one should change can still **propose** it. The person sees a card
with every value it would change and clicks **Approve**; dev-hub then makes
exactly those calls as the person. The agent suggests; only the person's click
applies. Hiring (`hiring.md`) and room proposals (`agent-teams.md`) already
work this way for their own items; this is the same shape for settings.

## 1. Decided

1. **A feature, `settings`, on by default.** Its verbs are `settings.*`. It
   names no other feature: it finds what may be proposed through the verbs it
   is given (`ctx.verbs()`), and applies a proposal with `ctx.call`. It needs
   no other feature; with `sessions` running, outcomes reach the proposer as a
   message.
2. **Core holds the allowlist, on each verb.** A verb is proposable when it
   declares `proposable` (`core/verbs.ts`):
   - `setting(input)`: a key naming the one setting the call changes
     (`workspaces:<projectId>`). Proposals for the same setting supersede each
     other.
   - `describe(input, ctx)`: the call as the person reads it, without changing
     anything: a title, and per field a label, the value now, the value
     proposed, its kind (`text`, `command` or `path`), whether it widens what
     agents may do, and for a command the fingerprint of its file (`pin`).

   - `withPins(input, fields)` (optional): the input an approval calls with,
     carrying the pins the person saw, so the verb refuses a command file
     changed in between rather than pinning it.

   A field may also carry a `note` for the person (what the approval doesn't
   cover) and be `private`: its value now is the person's to see (the
   projects the lead sees, another agent's switches), so an agent reading the
   proposal gets it as "(hidden from agents)" and no hash, which could give
   it away. Proposing refuses two calls to the same setting in one proposal,
   and inputs a verb marks `internal` (dev-hub's own pins).

   `describe` runs in the proposing agent's context and the agent reads what
   it gives: it shows only what that caller may read. The registry refuses
   `proposable` on a verb that takes a secret, has no object input, is scoped
   by a session or reaches `beyond` its project.
   `tests/architecture.test.ts` pins the exact list of proposable verbs, so
   adding one is a visible change. Never proposable: deleting, hiring (its own
   flow), pushes and other GitHub writes, anything outward-facing.
3. **A proposal is one to five calls,** in order, each a verb name and its
   exact input, plus the agent's reason (up to 2,000 characters) and the
   project it belongs to. At propose time each input is parsed with the
   verb's own schema and described; a broken input, a call `describe`
   refuses (an unknown schedule), or a proposal that changes nothing fails
   then, not at approve. A call to a verb whose scope names a project must
   name the proposal's project.
4. **What the person approves is pinned by a hash.** `hash` is SHA-256 over
   the canonical JSON of the proposal's id, revision, calls and what was
   shown (every title and field, pins included). `settings.approve` takes
   `revision` and `hash`. It describes every call again; if the revision
   moved, or anything shown differs, it refuses and applies nothing. When
   only current values moved, the shown fields and hash are refreshed (an
   event), so the card shows the new diff and the next click approves that.
   Any other difference (a command's file changed, a value reads otherwise)
   marks the proposal `stale`: it can't be approved until its agent revises
   it, so a second click never approves what the person didn't see. When
   every value is already as proposed, the approval closes it as `obsolete`.
   Every write that moves a proposal checks the revision (and the approval
   the hash) it started from, so a revise racing an approval fails.
5. **Approve calls each verb as the person, in order,** through `ctx.call`
   from the person's own `settings.approve` (an approve verb). It stops at
   the first failure: each call's result is `applied`, `failed` (with its
   error) or `skipped`. No retry, ever. The proposal is `approved` with the
   results either way; the card says how many applied.
6. **A pinned command is pinned as approved by that click.** The command
   line is shown verbatim and its file's fingerprint is in the hash, so a
   file changed after the proposal refuses the approve. The verb gets the
   approved pins (`withPins`) and refuses a file that reads otherwise when it
   sets it, so the pin it stores is the one the person saw.
7. **States:** `waiting`, `approved` (with results), `declined` (with the
   person's reason), `withdrawn` (by its agent), `expired` (7 days after it
   was made; a revision doesn't extend it), `superseded` (a newer proposal
   touches one of its settings; it names that one) and `obsolete` (every
   value was already as proposed at approval). Only `waiting` changes. Reads
   show a proposal past its time as expired; a sweep every 10 minutes, and
   every write verb, store it.
8. **The proposing agent revises or withdraws.** `settings.reviseProposal`
   replaces calls and reason and bumps `revision`, checked as at propose.
   Only the session that proposed it may (an agent outside sessions, the CLI
   or `devhub mcp`, only a proposal made outside sessions). A revise onto a
   setting another waiting proposal changes is refused.
9. **At most 5 waiting proposals per proposing session** (agents outside
   sessions share one count; the person's own proposals have theirs).
   Revising doesn't count again.
10. **The proposer hears the outcome** as a message (`sessions.send`, from
    "dev-hub settings", best effort). The outcome of the person's click
    (approved with each result, declined with their reason quoted as theirs)
    goes even to a stopped session, which resumes it. Expired, superseded
    (by another session's proposal), stale and obsolete go only to a session
    that runs or waits loaded: dev-hub resumes no session by itself, and the
    agent finds the state in `settings.proposals`.
11. **Who did it is recorded.** A proposal keeps `proposedBy` (agent or
    user), the proposing session and its title at the time; the card shows
    the session, so a room lead's or a project session's proposal reads as
    theirs.
12. **Project sessions may propose by default.** Their tool switches turn
    `settings` write on by default (with `pages`). Proposing changes nothing
    by itself; a role's stays off, as every role's writes do.

## 2. Verbs

All in `features/settings`, scope `{ project: "projectId" }` unless said.

| Verb | Risk | Agents | What it does |
| --- | --- | --- | --- |
| `settings.proposable` | read | yes | The verbs that may be proposed: name, description, input JSON schema. Scope `free`. |
| `settings.propose` | write | yes | Stores a waiting proposal (`calls`, `reason`); supersedes waiting ones on the same settings. |
| `settings.reviseProposal` | write | yes | The proposer replaces `calls` and/or `reason`; bumps `revision`. |
| `settings.withdrawProposal` | write | yes | The proposer withdraws a waiting proposal. |
| `settings.proposals` | read | yes | Proposals, newest first, by `status`; without `projectId` every project's (a scoped session must name one). |
| `settings.proposal` | read | yes | One proposal. |
| `settings.approve` | approve | no | The person's: `proposalId`, `revision`, `hash`; applies the calls (1.4, 1.5). |
| `settings.decline` | write, `agents: false` | no | The person's: declines with an optional reason, sent to the proposer. |

Event: `settings.proposalUpserted { proposal }`.

## 3. Storage

`settings_proposals`: `id, project_id, calls (JSON), reason, status, revision,
hash, shown (JSON), settings (JSON: keys), proposed_by, proposer_session,
proposer_title, decline_reason, superseded_by, results (JSON), stale, created_at,
updated_at, expires_at, decided_at`.

## 4. The card

One card, shown in three places: under the agent's `settings.propose` and
`settings.reviseProposal` calls in its chat (a tool view), in Needs you (every
waiting proposal), and on the project's page in Project settings (its
proposals, waiting first, then history).

- **What changes:** per call its title, then per field the label, the value
  now and the proposed value. Unchanged fields are dimmed.
- **Commands and paths verbatim** in monospace, never cut or summarised, with
  "Runs on your machine" on a command.
- **Widening fields** (a looser mode, a tool switch turned on) are marked
  "Widens what agents may do".
- The reason, in the agent's words, as plain text; the proposing session; the
  revision; when it expires.
- **Actions** while waiting: **Approve** (sends the revision and hash shown),
  **Edit** (opens the setting's own editor prefilled with the proposed values,
  when the verb's feature registers one with `proposalEditors`; saving there is
  the person's own change and leaves the proposal waiting) and **Decline**
  with an optional reason.
- Decided: the state, the results per call, the decline reason.
- Agent text is data: rendered as text by React, never as HTML or markdown.

## 5. First uses

- `workspaces.setSetting`: a project's workspace setting (kind, worktree
  values, custom and setup command lines with their files' pins); e.g.
  a custom setting built on a project's own command. Every command set widens (it
  runs as the person without asking), and its note says the pin covers the
  program and files named by full path only. The values the kind uses show
  unchanged too; templates are checked when proposed.
- `schedules.update`: e.g. switching the two cleanup schedules to `auto`
  (two calls in one proposal). A looser mode widens (plan, default, then the
  looser ones). In a looser mode the card always shows the prompt and the
  rule, changed or not, so a prompt the agent edits after proposing makes the
  proposal stale.
- `hub.setAgentTool`: e.g. Project sessions' `tickets` write switch; turning
  one on widens. Its value now is private; a default reads "(default)".
- `sessions.setStartMode`: plan, default, auto in widening order.
- `harness.setSetting`: project and local files only (the user file reaches
  every project), never an `env` key (it may hold secrets). Setting or
  removing a key that decides what agents may do widens (permissions, hooks,
  MCP servers, plugins, sandbox, helpers); approval writes only over the
  value shown.
- `lead.setVisible`: the projects now are private; names that collide read
  with their paths.

## 6. Safety

- No agent approves or declines: `settings.approve` is an approve verb and
  `settings.decline` is `agents: false`; core refuses both to agent callers,
  the `devhub` CLI and `devhub mcp` included.
- A proposal can't change after approval: only a waiting one is revised, and
  an approve applies the calls stored at the revision and hash it names.
- Proposing runs no setting verb; `describe` only reads.
- No secret ever goes through a proposal: a verb that takes one can't be
  proposable, and harness refuses `env` keys.
- The card shows every value in full: no diff folds, and control and format
  characters (a bidi override, a zero-width space) show escaped.

## 7. Not planned

Proposals for items other than settings (tickets, pages: agents write those);
partial approval of a proposal's calls; approving from the CLI.
