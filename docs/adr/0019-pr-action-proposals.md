---
status: accepted for T-82, 2026-12-15 (decided by the building agent on the person's ask; for the person to confirm)
---

# PR actions an agent proposes and the person approves

ADR 0009 made GitHub writes the person's alone and said "what a write says
comes from the person's own typing in the browser". T-82 asks for the
opposite of the second half: "The agent can suggest action to the user and
the user then approves or changes the action." A session reviewing a PR now
drafts a comment, a review with line comments, a reply or a resolve, and the
person's click sends it as them. A posted comment or review can't be taken
back by dev-hub, so this is hard to reverse.

## Decision

1. **This amends ADR 0009's consequences, not its decision.** Every GitHub
   write is still the person's: the write verbs stay `agents: false`, the new
   approve verb is `risk: "approve"`, and no agent sends anything. What
   changes is where the text comes from: an agent may propose it, including
   a review with the `approve` event, and the person's click on the exact
   revision shown (pinned by a hash, at the PR head the card showed) sends
   it, with any edits the person made.
2. **pulls owns its proposals** (`pulls_proposals`, `pulls.propose` and its
   siblings, `docs/specs/pr-proposals.md`), apart from ADR 0016's setting
   proposals. Those are for settings only: `Verb.proposable` refuses
   outward-facing verbs, its card is a field diff, and it supersedes by
   setting key. The GitHub write verbs are not made proposable; the pinned
   list of proposable verbs doesn't change.
3. **One sending path.** Approval sends through the same code as the
   person's own write verbs. The review mutation gains line comments
   (`threads`) and `commitOID`, for the person's `pulls.review` and for
   proposals alike, so a proposal never writes what the person couldn't.
4. **Mutations may travel on gh's standard input.** A review's variables go
   as one JSON body (`gh api graphql -i --input -`): up to 50 comments of up
   to 120 KB each overflow the argument limits that `-f` fields hit. The
   document is still one of write.ts's fixed list, values only as
   variables; only write.ts's `mutate` passes stdin.
5. **A send survives a restart once.** An approval is stored as `sending`
   before the first call and each result as it lands; a restart turns a
   `sending` proposal into `approved` with its unknown results, so nothing is
   posted twice.

## Alternatives considered

- **Making the write verbs proposable under ADR 0016.** It breaks that
  ADR's rule against outward-facing proposals and gives a field-diff card to
  what is Markdown and diff anchors the person edits.
- **The agent drafts in chat and the person copies** (T-79's way). The
  person asked for less typing; copying line comments by hand loses their
  anchors.
- **Letting agents send directly in a looser mode.** Never: a GitHub write
  speaks for the person to other people.

## Consequences

- The card must show what GitHub will show, and say what its preview can't
  (raw HTML, images from outside GitHub, a link whose target differs from its
  text, mentions): the person approves the effect, not only the words.
- Turning this off means removing the proposal verbs and the card; the
  person's own writes don't depend on them.
- Merge stays out of proposals.
