# Questions with context (T-114)

An agent asks the person through Claude Code's `AskUserQuestion`: each
question has a `question` text, a short `header`, `options` (a `label` and a
`description`) and `multiSelect`. The tool has no field for context, so the
context travels inside the question text.

## The shape

- The **first line** of `question` is its heading: the decision, in one line.
- What follows it (after a blank line, by convention) is the **body**: Markdown
  of 2–4 sentences on what was found, why it matters and the trade-off, with
  mention links (`devhub:pr/…`, `devhub:ticket/…`, `devhub:session/…`,
  `devhub:file/…`) and plain links to what it concerns.
- Each option's `description` is Markdown too: what choosing it leads to.
- A one-line question is all heading, as before.

`features/sessions/question.ts` (`splitQuestion`) splits a question; the
answer stays keyed by the whole text, as the SDK asked it.

Example:

```
Merge the acme fix before the release?

[PR #12](devhub:pr/12) changes how `billing.ts` rounds totals; its tests
pass, but [T-40](devhub:ticket/T-40) asks for the old rounding until March.
Merging now ships the fix a week earlier.
```

## Where it shows

- **The question card** (a session's chat, a room's chat, Needs you): the
  header chip and the heading as the title, the body rendered as Markdown
  under it (the item's description), option descriptions as Markdown with
  their links clickable above the option's choice input. Once answered, the
  card shows the heading and the answer.
- **One-line places** give the heading only: a request mention chip, the
  browser notification ("Asks: …"), the lead's wake report ("asks the
  person …") and the room log's "In answer to: …". `sessions.pending` and
  `sessions.transcript` keep the whole text.

## Writing them

A session that may ask the person (every session but one whose contact is
`permissions`; a profile session with `askUser`, the lead and room leads)
gets `QUESTION_GUIDE` in its `devhub` server's instructions, beside the
mention guide; a change of contact reaches the instructions at the session's next launch, as AskUserQuestion itself does. The lead's brief repeats it under "Asking the user", and the
room contract asks members to give their lead the same: the decision, what
they found and links, so the lead can ask without looking it up.

Open: half-made picks live in the card's state, so a chip that replaces the
view (the card in the right pane) loses them; Back shows the card afresh.
