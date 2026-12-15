# Proposed GitHub actions on a pull request (spec)

T-82, asked for by the user on 2026-12-15: "The new pr review system should be
able to do actions to the pr like comment and do the review and other things
also. The agent can suggest action to the user and the user then approves or
changes the action." Builds on `pr-session.md` (T-79), `ticket-page.md` 6–8
(the PR page and the person's writes, ADR 0009) and the shape of
`setting-proposals.md` (T-58, ADR 0016).

**Status:** decided 2026-12-15 by the building agent (T-82), ADR 0019 (which
amends ADR 0009's consequences). For the person to confirm.

## Goal

A session reviewing a PR **proposes** what it would write to GitHub: a
comment, a review with line comments, a reply in a thread, a thread resolved
or unresolved. The person sees each action as GitHub will show it, edits or
drops any part, and **approves** (dev-hub sends it through their own `gh`,
as them) or **declines** with a reason the session reads. GitHub writes stay
the person's alone (ADR 0009): no agent sends one, and nothing is sent
without the person's click on the exact revision they saw.

## 1. Decided

1. **pulls owns its proposals; settings.propose is not used.** Setting
   proposals are for settings: their spec rules out GitHub writes and
   anything outward-facing, their card is a field diff (value now →
   proposed), and they supersede by setting key. A PR proposal is content
   (Markdown bodies, line comments anchored in a diff) that the person edits
   before it goes, and it is about one PR. So pulls keeps a store of its own
   (`pulls_proposals`) and verbs of its own, with the same safety shape:
   revision and hash pinned by the approval, an approve verb, `agents: false`
   decline, the proposer told the outcome, expiry. The pulls write verbs stay
   `agents: false` and are not made `proposable`; the architecture test's
   list of proposable verbs doesn't change. The code lives in pulls:
   `proposals.ts` (store, hash, the edit check as a pure function),
   `send.ts` (the sending shared with the person's verbs, 1.7),
   `verbs/proposals.ts` and `ui/proposal.tsx`.
2. **A proposal is one PR, one to ten actions, and a reason.** Actions, in
   the order they would be sent:
   - `comment { body }`: a comment on the PR's conversation.
   - `review { event, body, comments[] }`: one review; `event` is `comment`,
     `approve` or `requestChanges`; `comments` are 0–50 line comments
     `{ path, line, startLine?, side, body }` (`side` `right`, the new file,
     or `left`, the old). At most one review per proposal. A review sends
     everything in one GitHub call, so it lands whole or not at all.
   - `reply { threadId, body }`: a reply in a review thread of this PR.
   - `resolve { threadId, resolved }`: resolve (true) or unresolve (false).
   Bodies follow `pulls.comment`'s rules (not empty but for an approve
   review's body, 65,536 characters, 120,000 bytes, no NUL). The reason is
   plain text, up to 2,000 characters. **Merge is never proposed** (v1): it
   is the hardest to undo and has its own confirm step; a possible follow-up.
3. **A proposal is pinned to a commit.** `commit` is the PR's head when it is
   proposed (read fresh, not the poll's copy); an agent may pass the commit it
   read, and a different head refuses the proposal ("the PR is now at …; read
   it again"). Each line comment is checked against that commit's diff
   (`pulls.pullRequestFiles`' patch, read for the commit): every line of
   `startLine..line` must be in the patch on its side, as GitHub requires.
   Each keeps its lines of the diff (`context`: the commented ones, marked, at
   most 40, and up to 3 before) so the card shows it without another read and can
   tell later whether it moved. A review is sent with `commitOID` = `commit`,
   so its line comments land on the lines the agent read, even after new
   pushes (GitHub then shows them as outdated where the code changed).
4. **Threads are checked at propose time.** `reply` and `resolve` name a
   thread of this PR (`pulls.pullRequest`'s `threads[].id`); resolving a
   resolved thread, or unresolving an open one, is refused as a no-op. At
   approval the thread is checked again (`ownThread`).
5. **What the person approves is pinned by a hash.** `hash` is SHA-256 over
   the canonical JSON of `{ id, revision, repo, number, commit, actions,
   reason }`. `pulls.approveProposal` takes `revision`, `hash`, the `head` the
   card showed, and the actions as approved. It refuses, sending nothing, when
   the proposal isn't waiting, the revision moved (the session revised it), or
   the hash differs; when the project reads another repo now than the one it
   was proposed on (a remote changed); and when the PR's head, read fresh, isn't the `head` the
   card showed (then the card shows the new head and the next click sends).
6. **The person edits within the proposal.** The approved actions are the
   proposed ones, each named by its index (`of`), in order, with:
   - any action dropped;
   - a body's text changed (comment, reply, review body, a line comment);
   - a review's event changed; a line comment dropped (by its index);
   - a resolve's `resolved` flipped is **not** allowed (that is another
     action; decline instead).
   The `of` indices are unique and strictly increasing, for actions and for
   a review's line comments, so nothing is sent twice. Every approved text
   passes its body rules again (not empty, sizes, no NUL; a review that is no
   longer `approve` needs a body).
   Kind, thread, path, lines and side can't change, and nothing can be added:
   the anchors were checked against the commit, and an action the agent
   didn't propose is the person's own write on the PR page. At least one
   action is approved. The proposal stores what was sent apart from what was
   proposed, and `edited` says whether they differ.
7. **Approve sends as the person, in order, and stops at the first failure.**
   Each action's result is `sent` (with GitHub's link), `failed` (GitHub's
   words), `unknown` (GitHub didn't answer: it may or may not have happened)
   or `skipped`. No retry, ever. The proposal is `approved` with the results
   either way; the card says how many were sent. The sending code is the one
   the person's own write verbs use (`send.ts`: the PR, the thread check and
   one mutation, giving a typed outcome), so a proposal never writes what the
   PR page couldn't: `pulls.review` gains the same optional `commit` and
   `comments`, one document for both.
   **A restart can't send twice.** Before the first call the proposal is
   stored `sending` (revise, withdraw, decline and a second approve are
   refused), and each result is stored as it lands. When pulls starts, a
   proposal still `sending` becomes `approved`: an action tried without a
   stored result is `unknown`, one never tried `skipped`.
8. **States:** `waiting`, `sending` (an approval under way, 1.7), `approved` (with results), `declined` (with the
   person's reason), `withdrawn` (by its session), `expired` (7 days after it
   was proposed; a revision doesn't extend it). Only `waiting` changes; reads
   show one past its time as expired, and a sweep every 10 minutes and every
   write verb store it. The sweep's timer starts in pulls' `start` and is
   cleared in its `stop`, beside the poller.
9. **The proposing session revises or withdraws its own.** Revising replaces
   actions and/or reason, is checked as at propose (against the head then,
   so revising after new pushes re-pins the commit), and bumps `revision`.
   Only the session that proposed it may (an agent outside sessions: only a
   proposal made outside sessions). At most 10 waiting proposals per
   proposing session (agents outside sessions share one count).
10. **The proposer hears the outcome** as a message (`sessions.send` from
    "dev-hub pulls", best effort): approved (each result, and what the person
    changed: dropped actions or comments, a changed event, texts edited), or
    declined with the reason quoted as the person's. Both wake a stopped
    session. Expiry goes only to a live one.
11. **Who may propose.** The verbs are `write`, open to agents, scoped to the
    project. A PR session the person starts gets `pulls.propose`,
    `pulls.reviseProposal`, `pulls.withdrawProposal` and `pulls.proposals`
    **bound** to its PR (`{ projectId, number }`, outside the tool switches,
    as a ticket session's ticket verbs). `sessions.start` takes bound verbs
    only from the person (or a feature binding its own verb on the person's
    start, as `tickets.start` does with `asUser`). T-79 starts PR sessions
    as the caller on purpose (an agent's start stays an agent's), and this
    keeps it so: a PR session an agent starts (the lead's) has them only
    through its pulls write switch, as the lead itself does. That switch
    also brings `pulls.startSession` and `pulls.makeTicket`; the person turns
    it on knowing that. Sessions started before this have none bound; they
    propose through the switch, or the person starts a new one.
12. **Proposing writes nothing to GitHub.** It reads the PR (head, threads,
    the commit's files), stores the proposal and emits an event.

## 2. Verbs

All in `features/pulls`, scope `{ project: "projectId" }`, with `number`.

| Verb | Risk | Agents | What it does |
| --- | --- | --- | --- |
| `pulls.propose` | write | yes | Stores a waiting proposal (`actions`, `reason`, optional `commit`); returns it. |
| `pulls.reviseProposal` | write | yes | The proposer replaces `actions` and/or `reason`; bumps `revision`, re-pins `commit`. |
| `pulls.withdrawProposal` | write | yes | The proposer withdraws a waiting one. |
| `pulls.proposals` | read | yes | The PR's proposals, newest first, optionally by `status`; without `number` the project's. |
| `pulls.approveProposal` | approve | no | The person's: `proposalId`, `revision`, `hash`, `head`, `actions` as approved (1.5–1.7). |
| `pulls.declineProposal` | write, `agents: false` | no | The person's: declines with an optional reason, sent to the proposer. |

Every verb that names a `proposalId` refuses one whose stored project or
number isn't the call's `projectId` and `number` (so a bound session reaches
only its own PR's proposals, and an approval's scope is the proposal's).

Event: `pulls.proposalUpserted { proposal }`. The browser keeps proposals per
item (by id) and loads them with `pulls.proposals`.

The review mutation gains threads: `addPullRequestReview(input: {
pullRequestId, commitOID, event, body, threads })`, one document for the
person's `pulls.review` (now with optional `commit` and `comments`) and for
proposals. Its variables go as one JSON body on gh's standard input
(`gh api graphql -i --input -`, no `-f`): 50 comments of up to 120 KB each
overflow the argument limits `-f` fields hit, and stdin needs no particular
gh version's nested-field syntax. Still a fixed document from write.ts's
list, values only as variables; only `mutate` passes stdin (the Runner gains
an optional `{ stdin }`), and a review's whole body is at most 1 MB. The fake
GitHub reads stdin, checks the document the same way and refuses `--input`
anywhere else.

## 3. Storage

`pulls_proposals`: `id, project_id, repo, number, commit, actions (JSON),
reason, status (`sending` included), revision, hash, head (the head the
approval was made at), proposed_by, proposer_session,
proposer_title, decline_reason, sent (JSON), results (JSON), created_at,
updated_at, expires_at, decided_at`. A line comment's `context` lives in
`actions`.

## 4. The card

One card (`features/pulls/ui/proposal.tsx`), in three places: under the
session's `pulls.propose` / `pulls.reviseProposal` calls in its chat (a tool
view), in Needs you (every waiting proposal, kind `pr-proposal`), and on the
PR page (a "Proposed actions" section above the Conversation, waiting ones
first then the last decided; the Conversation tab's label counts the waiting
ones).

- Header: the PR (chip), the proposing session (chip), revision, when it
  expires. The reason, in the agent's words, as plain text.
- **Outdated:** "Proposed on `abc1234`; the PR has new commits (now
  `def5678`)." Line comments whose lines changed since (their context no
  longer matches the PR's diff now, or the file left the diff) say "The code
  here changed since" and are the first candidates to drop.
- Each action as GitHub will show it, with Include (a checkbox) to drop it:
  - comment, reply: the Markdown preview (the PR page's renderer: no raw
    HTML, GitHub's own media only); Edit swaps it for a text box holding the
    exact text. A reply shows the thread's place and its last comment.
  - review: the event (Comment, Approve, Request changes) as a choice; the
    body; each line comment as its diff lines (from `context`) with the
    comment under it, Include and Edit each.
  - resolve: "Resolve the thread on `path:line`" (or Unresolve), with the
    thread's last comment.
- Text with hidden characters (bidi controls, zero-width) says so and the
  text box shows them escaped.
- **What the preview can't show is said** above it (`text-flags.ts`, the same
  in the card and in what `pulls.propose` returns to the agent), read off the
  tree of the parser the preview uses, never off patterns over the text.
  With care, in the warning tone: raw HTML (GitHub renders it, the preview
  drops it), text GitHub hides but is sent (HTML comments, definitions
  nothing uses), images from outside GitHub, a link whose text reads as
  another address, invisible characters. As information: mentions of people,
  teams and other repos' issues, and links' targets. When the preview leaves
  text out, the exact text is shown under it.
- A reply or a resolve says what came on its thread after the proposal.
- The decision is at the card's foot, kept in view in Needs you and on the PR
  page: what it sends, in words ("a
  review that requests changes (1 of 2 line comments), a reply"), or why it
  can't be sent yet; **Approve and send**; **Decline** (a dialog with an
  optional reason). When the session revises it after the person opened it,
  or the PR gets commits while the card is open, Approve stays off until
  "I've looked", which counts for the revision it names. A refused approval
  reads the PR again.
- The edits, the reason and the revision looked at are kept while dev-hub is
  open, one set for every copy of the card; a revision sets edits aside.
- Decided: what went, not what was proposed, each item "Edited by you" or
  "Left out by you", its result with GitHub's link, the decline reason.
- In Needs you, a send that didn't go whole stays, with its results, until
  Done.
- On the PR page, one decided while the page shows it stays in place with its
  results; those decided earlier (the last 10) fold under "Decided earlier".
- **Files changed** marks the lines a waiting proposal comments on: a
  "Proposed" note under the line with the comment's text, whose Open shows the
  card. A comment whose code changed since goes to the file's top instead, as
  its line number may mean other code now.

Needs you · PRs (the sidebar's PR list) stays as it is: a proposal is the
deck's card, not a PR row.

## 5. The session's prompt

T-79's "only the person writes to GitHub … draft each finding here" becomes:
"Don't write to GitHub yourself, with gh or otherwise: propose what to write
with pulls_propose (comments, one review with line comments, replies,
resolves), and the person approves, edits or declines it. Group what belongs
together (a review and its line comments) in one proposal." A session
without the bound verbs is told to draft in chat as before. The brief after
compaction says the same. pulls' manifest description (what the lead reads)
says agents propose GitHub actions there, and CONTEXT.md gains "Proposed
action" and widens "Bound verbs".

## 6. Safety

- No agent sends: `pulls.approveProposal` is an approve verb and
  `pulls.declineProposal` is `agents: false`; core refuses both to every
  agent caller (`devhub` CLI and `devhub mcp` included). The existing write
  verbs stay `agents: false`. Nothing makes a call look like the person's.
- What is sent is the approved revision, at the head the person saw, with
  only the person's edits on it (1.6); a revise racing an approval fails, and
  an approval that has started blocks revise and withdraw until it ends.
- Text from GitHub stays data (the block, `visible()`); the agent's text is
  rendered as GitHub would render it, never as HTML, and shown verbatim when
  edited.
- The session still has a shell and the person's `gh` (T-79): its prompt says
  never to use gh to write, and its permission mode asks before commands.
- A proposal's texts hold at most 60,000 characters in all, and one tangled
  enough to hang or break the Markdown parser is refused before anything
  parses it (`tangled`: over 1,000 emphasis marks or brackets in one block,
  quotes or lists over 60 deep, over 5,000 table cells), as both the server
  and the card parse what an agent wrote. A preview that still can't be drawn
  gives way to the exact text.
- The preview parses the whole text at once, as GitHub does (core's Markdown in
  its external mode): split at blank lines, a footnote or a fence would read
  otherwise than it posts.
- A revision on another repo than the proposal's is refused.

## 7. Slices

1. **Server:** store, the six verbs, the review-with-threads mutation (gh on
   stdin), binding in `pulls.startSession`, the prompt and brief.
2. **The card:** the tool view in chat and Needs you, with editing.
3. **The PR page:** Proposed actions, the tab's count, Files changed marks.

## 8. Tests

- propose: each kind stored; a line outside the diff, a thread not on the
  PR, a head that moved, a resolve that changes nothing, two reviews, the
  caps: refused; an 11th waiting proposal refused.
- revise/withdraw: only the proposer; bumps revision; not after a decision.
- approve: refused to agents; wrong revision, hash, head, project or number
  sends nothing; edits within bounds sent, out of bounds (a changed path, an
  added or repeated action or comment, a flipped resolve, an emptied body)
  refused; a `sending` proposal found at start becomes approved with
  unknown/skipped results; the review with threads and `commitOID` sent in
  one call on stdin; stop at the first failure with the rest skipped; the
  proposer told.
- decline: agents refused; reason stored and told.
- startSession: the bound verbs and the new prompt.
- the preview check: raw HTML, comments, outside images, link targets,
  mentions.
- UI: the card's preview, editing and dropping, outdated and moved flags,
  approve sends the edits, revision reset; Needs you; the PR page's section
  and count; Files changed marks.

## 9. Not in this

Proposing a merge; a file-level review comment (no line); suggestion blocks
beyond what Markdown gives; approving from the CLI; approving part of a
proposal later (what isn't approved goes with the decision).
