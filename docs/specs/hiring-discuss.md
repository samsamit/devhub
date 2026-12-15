# Hiring: chat with the recruiter about a candidate, and the recruiter (spec)

T-49, reworked by T-54. Builds on hiring (T-7, `hiring.md`), room leads
(T-44, `room-lead.md`), tool switches (T-47, `session-tools.md`) and pinned
context (T-28, ADR 0008). ADRs 0011 and 0013 hold the parts that are hard to
reverse.

## 1. The ask

Before T-49, the person could only hire a candidate or decline it. T-49 let
them discuss it first, in a comment thread on the candidate that a built-in
**recruiter** agent answered. That thread was asynchronous and form-like.
T-54 replaces it with a **live chat**: "Chat with recruiter" opens the
recruiter's own session in a pane, the same chat view the lead and sessions
use (streaming replies, the composer, questions with buttons), focused on one
candidate or on all of them. The recruiter revises candidates while it
talks, and the card under each revision lets the person hire it from there.

## 2. Decided

1. **One recruiter session that lives on, not one per candidate.** The
   recruiter is one session with a profile (like the lead), run in its own
   folder `$DEV_HUB_HOME/recruiter` (a hidden project). Starting a profile
   session is the person's call alone (`sessions.startWithProfile`,
   `agents: false`). One session per candidate would mean an agent's
   `hiring.request` starts sessions with the person's authority. So dev-hub
   starts the one recruiter itself: when hiring starts (start-up, or when the
   person switches it on). The person can also start it: "Chat with
   recruiter" does when it's gone (`hiring.startRecruiter`, which does
   nothing when it runs). An agent's request only stores a brief and messages
   the recruiter that already runs. Each message names its candidate or
   brief, so one chat holds them all, and the past declines it has seen stay
   in its context.
2. **The person's chat is that session itself** (T-54, ADR 0013), not a fork
   per candidate. The person's messages are ordinary user turns in it, sent
   with the session view's own composer (`sessions.send`, the person's). A
   fork per candidate would lose what the recruiter learnt elsewhere (past
   declines, the person's taste), and every fork would be a session started
   for the person that briefs and requesters' messages couldn't reach.
3. **The brief verb is `hiring.request`** (write, agents yes, scope project):
   `need` (required), `context`, `constraints`, `to` (a suggested
   destination). It stores a request row (`open`) with the caller's session
   as the **requester** and sends the brief to the recruiter. `hiring.propose`
   by others still works; the lead's brief points to `hiring.request` as the
   default path.
4. **A hard tool ceiling for the recruiter.** `SessionProfile` gains `tools`:
   the only verbs the session may ever be offered. Core's `AgentRef` gains
   `only`, the same list. `offeredVerbs`, `switchRefusal` and Settings →
   Agents all respect it: the person's switches narrow the set, never widen
   it. The recruiter's ceiling:
   - hiring: `propose`, `update`, `list`, `get`, `thread`, `changes`,
     `revisions`, `requests`, `message`, `guide`;
   - harness: `list`, `read`, `pluginFiles`; library: `personal`,
     `plugins`, `info` (reads);
   - `hub.openView`; its scope verb `hiring.recruiterScope` (exempt, like
     every profile's).

   It has no built-in tools (a profile session has none: no files, no
   shell), never an approve or `agents: false` verb (so no `hiring.hire` or
   `hiring.decline`), no sessions, harness or library writes.
5. **Its scope** (`hiring.recruiterScope`, read, scope `beyond`, answered by
   `ctx.session`): the projects that have an open request or a waiting
   candidate, and only for the recruiter's own session. A candidate decided
   and no brief open, and that project is out of reach.
6. **The hiring guide** lives in dev-hub's database (`hiring_state`, key
   `guide`), with a default in code (`features/hiring/guide.ts`). The person
   edits it in Settings → Agents → Hiring guide (`hiring.guide`, read;
   `hiring.setGuide`, write, `agents: false`; empty resets to the default). It
   goes into the recruiter's system prompt whole, so the recruiter always has
   it loaded; a change renews the recruiter's profile before its next turn.
   The default covers: least-privilege tools with a reason for each widening
   field; frontmatter that parses (quote a description with a colon); model
   and effort; never a `.claude` folder; checking both libraries for overlap
   first; reading past decline reasons; library vs personal.
7. **The chat's context is a pinned chip** (ADR 0008's mechanism). Hiring
   registers a context kind `candidate`: a server provider
   (`features/hiring/context.ts`) and a browser kind with `pinned`
   (`features/hiring/ui/chat.ts`). "Chat with recruiter" pins to the
   recruiter's chat what it was opened from: one candidate (the chip reads
   "Candidate <name> · revision N", the revision the person sees, and follows
   a new one), or from the Hirings header, **All candidates** (target `all`:
   the waiting candidates and the open briefs). The pins live in the browser
   (localStorage, per chat); the person drops or skips one like any pinned
   chip, and may attach a candidate to any chat from the picker. A pinned chip
   goes in **Changes** mode: the first message carries the candidate (who,
   revision, why, what it asks for, its file); later ones say "Unchanged since
   revision N" or "Revised since revision N" with each revision's note and the
   widening fields that changed. `hiring_context_sent` keeps the revision each
   chat last got, written only when the block goes with a message
   (`sending`), never when a chip is sized.
8. **Revisions are kept with a note** (`hiring_revisions`: the content,
   reason, destination and **note** of every revision). `hiring.update` needs
   a `note`: what changed and why, in a line or two. It is the candidate's
   short record, so the reasons stay when the chat has moved on.
   `hiring.revisions` (read) lists them with the widening fields each
   changed. `hiring.changes` (read) gives the file at `since` and at `to`
   (default: the current revision and the one before it) and `widened`: each
   asked-for field added, changed or removed between them.
9. **Notes** (`hiring_thread`) keep what isn't the chat: messages between
   the recruiter and the requester (`hiring.message`, write: from the
   recruiter it goes to the candidate's requester, from the requester to the
   recruiter, refused to anyone else, and to anyone once the candidate is
   decided). In the chat, the recruiter's call shows as a note under it and
   the requester's reply arrives as a message from its session. T-49's
   comments and replies stay there, read-only: `hiring.comment` and
   `hiring.reply` are gone. `hiring.thread` (read) gives them all, oldest
   first, each with its author (`person`, `recruiter`, `requester`, taken
   from the call, never the input), the revision and the part it named.
10. **The requester** of a candidate is its request's requester when it came
    from a brief (`hiring.propose`'s `requestId`), otherwise the session that
    proposed it, unless that was the recruiter. The candidate gets
    `requestId`.
11. **Who hears what** (each a `sessions.send`, best effort; a message that
    can't be sent still leaves its note):
    - a brief goes to the recruiter;
    - a recruiter's proposal for a brief goes to the requester;
    - a message goes to the other side (9);
    - a hire or a decline goes to the proposer, the requester and the
      recruiter (each once), and closes the brief.
12. **Hire stays the person's alone, on the revision shown** (`hiring.hire`,
    approve, unchanged). The chat card under a `hiring.propose` or
    `hiring.update` call shows the revision that call made: its note, the
    widening fields it changed (marked) and its diff on demand, and "Hire
    revision N". Once a newer revision exists, that card's Hire is off and
    points to the newer card or Review; the hire dialog stops too when a
    revision arrives while it is open. The server refuses a hire of any
    revision but the current. Decline is unchanged. No new verb writes a
    file.

## 3. Verbs (new or changed)

| Verb | Risk | Agents | What it does |
| --- | --- | --- | --- |
| `hiring.request` | write | yes | Stores a brief and sends it to the recruiter. Returns the request and whether it reached the recruiter. |
| `hiring.requests` | read | yes | Briefs, newest first, by project or status. |
| `hiring.propose` | write | yes | Takes `requestId`: the brief it answers (marks it `proposed`, tells the requester). |
| `hiring.update` | write | yes | Needs `note`: what changed and why, kept with the revision. |
| `hiring.message` | write | recruiter, requester | A message between them about a candidate, kept as a note. |
| `hiring.thread` | read | yes | A candidate's notes (and T-49's thread, read-only). |
| `hiring.changes` | read | yes | A candidate's file at two revisions (`since`, `to`), with the widened fields. |
| `hiring.revisions` | read | yes | Its revisions with their notes and the widening fields each changed. |
| `hiring.guide` | read | yes | The hiring guide and whether it's the default. |
| `hiring.setGuide` | write | no | The person's edit of the guide. |
| `hiring.recruiter` | read | no | The recruiter's session, or null. |
| `hiring.startRecruiter` | write | no | Starts the recruiter if it isn't there; sends it the open briefs. |
| `hiring.recruiterScope` | read (`beyond`) | its scope verb | See 2.5. |

Gone (T-54): `hiring.comment`, `hiring.reply`.

Context kind `candidate` (`hub.context`): a candidate's id with its
`project`, or `all`.

Events: `hiring.upserted { candidate }`, `hiring.threadAdded { entry }`,
`hiring.requestUpserted { request }`, `hiring.recruiterChanged { sessionId }`.

## 4. Storage

- `hiring_requests`: `id, project_id, requester_session, requester_title,
  need, context, constraints, destination, status (open | proposed |
  closed), candidate_id, created_at, updated_at`.
- `hiring_thread`: `id, candidate_id, revision, author, session_id, part,
  quote, text, created_at`.
- `hiring_revisions`: `candidate_id, revision, content, reason, destination,
  created_at, note`.
- `hiring_context_sent`: `candidate_id, chat (kind:id), revision`.
- `hiring_state`: `key, value` (`guide`, `recruiter_session`,
  `recruiter_project`).
- `hiring_candidates` gains `request_id`.

## 5. UI

- **Chat with recruiter** sits beside Hire, Review and Decline on the chat
  card and the Needs you card, in a waiting candidate's header on the
  Hirings page, and (as a link) on a room's candidate member. In hiring's
  own UI it is the person's click, so it starts the recruiter when it is
  gone; it pins the candidate and opens the recruiter's session in the right
  pane (the center when clicked in the right pane). A room opens hiring's
  `recruiter` view (`params: { candidate, project }`), which pins the
  candidate and puts the chat in its place, or offers Start the recruiter
  when it is gone: an agent's `hub.openView` of it starts nothing.
- **The Hirings page** has a header with Chat with recruiter, about every
  candidate and brief. For the selected candidate it shows the brief it
  answers, the review (unchanged), its **Revisions** (newest first: each
  note, and the widening fields it changed, marked) and its **Notes**
  (read-only).
- **The chat card** under `hiring.propose` and `hiring.update` calls, see
  2.12. A `hiring.message` call shows as a short note.
- **Settings → Agents → Hiring guide**: the guide in a textarea, Save and
  Reset to default, with `useUnsavedSettings`.
- **Settings → Agents** lists the recruiter (its switches, within its
  ceiling, and its make-up).
- The recruiter is not a top-level lead. Its folder is a hidden project, so
  its session stays out of the sidebar and opens from Hirings and the
  candidates.

## 6. Tests

- The chat: a person's message is an ordinary turn in the recruiter's one
  session; `hiring.comment` and `hiring.reply` are gone.
- Context: a candidate pinned to the recruiter's chat names it and its
  revision; sent once, then "unchanged"; after a revision, the note and the
  widened fields; sizing records nothing. `all` lists the waiting candidates
  and open briefs.
- Revisions: `hiring.update` needs a note; `hiring.revisions` keeps them
  with the widened fields; `hiring.changes` between any two revisions.
- Messages: the recruiter's reach the requester and the requester's reach
  the recruiter, kept as notes; a third session and the person are refused;
  nothing after a decline.
- The recruiter's tools are exactly its ceiling, whatever the switches. A
  switch narrows them. `ctx.call` refuses a verb outside the ceiling. No
  hire, decline, harness or library write, or session verb is offered.
- Only the person hires: the recruiter's tools have no hire, its call is
  refused, and a hire names the revision shown (a stale one is refused).
- Core: `only` in `offeredVerbs`, `switchRefusal` and `agentTools`.
- UI: Chat with recruiter from the card (right pane, the candidate pinned,
  the chip following a new revision) and from the Hirings header (all
  candidates); unpinning; the `recruiter` view (start when gone, nothing
  started when running); an update's card (note, widened fields, diff, Hire
  revision N, off once a newer one exists); the message note; the page's
  revisions and read-only notes; the guide page.

## 7. Not planned

A recruiter per project, a fork of the recruiter per candidate, a candidate
card pinned beside the chat (the card under each call is it), skills as
candidates, notifications beyond the chat and Needs you.
