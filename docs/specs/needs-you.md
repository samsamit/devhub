# Needs you: answer in a modal card stack (spec)

**Status:** decided 2026-12-01 (T-3); sections 3–9 reworked 2026-12-03 (T-10). The person answered five questions in
chat. The lead's later defaults applied only to what was still open. All
decisions are in ticket T-3's notes.

Clicking Needs you used to open the `sessions.queue` page in the center pane.
That moved the user away from what they were looking at, and the page was one
long list. Now Needs you is a modal deck of cards over everything. The panes
stay as they were.

## 1. Opening it

- The sidebar's Needs you row (hidden while nothing waits, T-1), `g n` and the
  palette command ("Go to what needs you") open the deck. Nothing else opens
  it.
- With nothing waiting (`g n` or the palette), it shows "Nothing waits for
  you".
- A browser notification still opens its session.
- It opens at the card that was in front when it last closed, while that card
  still waits; otherwise at the first card.

## 2. The deck

The deck holds the sessions the page title counts (notifications.ts's
`attention`), as cards in this order (`deckCards` in `ui/queue.ts`):

1. One card per pending request (a permission or a question), from sessions,
   subagents and room members, across sessions by when it was asked, oldest
   first. A session with two requests has two cards.
2. A session that waits on a request not known in the browser yet is ordered
   by its last change, with "Open the session to answer it".
3. Then one **To review** card per failed session, or finished one when
   Notifications counts those, not looked at since. It shows the status, title
   and project, and Open; there's nothing to answer.

"2 of 5" counts cards. The sidebar's number counts sessions, as before.

## 3. Look (T-10)

**Status:** reworked 2026-12-03 (T-10) to the person's reference image: a
stack of cards with no container. Decisions are in ticket T-10's notes.

- No dialog frame, header or panel. The deck is still a modal (Radix
  `Dialog`: focus trap, Escape, `aria-modal`, an sr-only "Needs you" title),
  but its content is the whole window: a dimmed, blurred backdrop
  (`bg-background/75`, theme tokens only) with the stack centred on it.
  Clicking the backdrop closes the deck.
- The front card is upright and full size: `rounded-3xl`, `bg-card`, a soft
  large shadow, at most `min(42rem, 100vw - 2rem)` wide and 70% of the
  window high, its content scrolling inside. Up to two plain cards sit
  behind it, offset up and to the right, each a step smaller and darker
  (`brightness`), so the depth shows at the stack's top-right edge. They are
  decoration only (`aria-hidden`).
- The card holds what T-3's did: the heading (title, project, Subagent or
  role badge, "in <parent>", other features' badges (a room's session names its
  room; a badge that opens a view closes the deck), Open) and the chat's own
  `PermissionCard` or `QuestionCard`.
- **Floating controls below the stack**, on no panel of their own: Previous,
  "2 of 5", Next and Close as small round buttons and text, plus the Undo
  bar (section 5) and one-line hints. Previous and Next don't wrap.

## 4. Drag

The front card follows the pointer once a drag has gone 8px; it then locks
to the axis it moved most along.

- **Right = allow / submit, left = deny / skip.** The card follows the
  pointer, tilts (1° per 20px, at most 12°) and shows a growing cue in its
  top corner: "Allow" (success tone) or "Deny" (danger tone) on a permission,
  "Submit" or "Skip" on a question, "Dismiss" on a card answered elsewhere.
  The cue turns solid once a release would count. Past the line the card
  flies off that side; short of it, it springs back.
- **Up = next, down = previous**, without answering: up sends the front card
  behind the stack and brings the next forward; down brings the previous one
  forward. Past 80px it steps; at either end it springs back.
- **What starts a drag:** only the primary button of a mouse, or one touch or
  pen, with no modifier keys, on the card's own surface. The drag belongs to
  that pointer and that card from press to release: a second pointer, a lost
  pointer, a mouse let go out of the card's hearing or another card coming to
  the front ends it with no answer. Never on an
  interactive element or text you'd select: buttons, links, inputs,
  textareas, labels and choices, code and diff blocks, anything marked
  `data-deck-nodrag`. So typing in the Other box, choosing an option or
  selecting a command's text never moves the card. A second pointer cancels.

### Safety: what a horizontal release needs to count

All three, on every card kind (one rule, easy to learn):

1. **Far enough:** at least `max(120px, 40%)` of the card's width.
2. **Long enough:** at least 300ms from pointer down to release.
3. **Not a fling:** the pointer moved under 1.5px/ms over its last 100ms.

Short of any one, the card springs back; a fling or a hurried drag also says
"Drag past the line and let go to answer." under the stack.

### What each card does on a horizontal release

| Card | Right | Left |
| --- | --- | --- |
| Permission | Allow, **held 5s with Undo** | Deny, **held 5s with Undo** |
| Question | Submit the current selection; blocked (springs back, the card shows "Choose an option or type your own answer." on the unanswered question and the line under the stack "Choose an answer first.") until every question has one | Skip: goes behind the stack like up, sends nothing |
| Waiting, To review | nothing: no cue, springs back | nothing |
| Answered elsewhere / Withdrawn | Dismiss (moves on) | Dismiss |

A question's left is never a decline: declining sends Claude an answer, so it
stays on the card's own Decline button.

## 5. Undo for a permission answered by drag or key

A permission answered by a drag or by ←/→ is not sent at once. The card flies
off and the bar under the stack says "Allowing: Edit src/routes/invoices.ts"
(or "Denying: …") with **Undo** and a 5-second countdown. Then:

- **Undo** (the button, or `mod+z` while the deck is open) brings the card
  back in front, unanswered.
- **After 5s** the answer is sent with `sessions.answer`, as the person, from
  the browser. If the request went meanwhile (answered elsewhere, the
  session stopped) nothing is sent.
- **Another drag answer** during the hold sends the first one at once; only
  the latest can be undone.
- **Closing the deck** (Close, Escape, a click that both starts and ends on
  the backdrop) sends a held answer at once: the person saw it leave and
  passed on Undo. A reload or a switched-off feature drops it unsent,
  which grants nothing; the request still waits.
- **The send fails:** the card comes back in front and the bar shows the
  error. If the deck closed meanwhile, it opens again at that card to say so.

The card's own Allow and Deny buttons, Submit and Decline send at once, as in
the chat: they are labelled, deliberate clicks. A question submitted by a
drag also sends at once: it sends only answers the person chose in its form.

## 6. Keyboard and screen readers

When focus is on the front card itself, the backdrop or a floating control
(not inside the card's form, buttons or fields, where arrows keep their own
meaning):

- **→** allow (through Undo) or submit, **←** deny (through Undo) or skip,
  exactly like a drag;
- **↑** next card, **↓** previous card (scroll a long card with the wheel,
  Space or Page Up/Down);
- **Escape** closes, as in T-3 (a filled Other field keeps its text).

T-3's Alt+←/→ are gone. The card carries an `aria-description` naming these
keys, its buttons answer as before, and a polite status region reads "Card 2
of 5", the Undo bar and the hints. Nothing needs a pointer.

## 7. Motion

- **Step:** up/next: the front card lifts and fades as the next grows forward
  from the stack; down/previous runs it in reverse. 200ms, ease-out.
- **Answer:** the card flies off its side (translate past the window, rotate
  ±20°), 250ms. Answered by its own buttons, it flies the same way (allow and
  submit right, deny and decline left) once the answer is confirmed.
- **Reduced motion:** no flying or tilting. A drag moves the card at most
  12px while its cue still grows; every change is a 120ms cross-fade.
- The card leaving keeps its component and is inert and `aria-hidden`.

## 8. Opening a card's session

Open closes the deck and opens that session in the **right pane**, with focus
there. The center pane stays as it was.

## 9. Live changes

The deck follows `askingStore`, `sessionsStore` and attention as they change.
It re-renders only when the order changes, and each card only for its own
session and request (D13). The deck's state is a pure reducer
(`ui/deck-state.ts`) over card keys.

- **Answered here:** the card flies off and the next comes forward with focus.
- **Answered or withdrawn elsewhere** (another tab, the chat, the session
  stopped, a review session looked at): the card **stays in front**, its form
  disabled, with a note: "Answered elsewhere" while its session runs on (an
  idle session only finished its turn), "Withdrawn" once the session was
  stopped, failed or removed. The status region says so. It leaves
  only when the person moves on (a step, a drag, a key, Dismiss); then it's
  dropped. A card that wasn't in front just leaves the order.
- **Arrivals** join in order, normally at the back, and change only the count.
  The front card stays.
- **The deck empties** (the last card answered here and no Undo pending, or
  the person moved on from the last stale card): it closes. Focus goes back
  to what had it when the deck opened, or to the center pane when that's
  gone.
- **Between an answer and the session's status:** as T-3 (`heldBack`).

## 10. Changes elsewhere

- The `sessions.queue` view is gone. A layout saved with it shows the shell's
  "This view isn't available" until it's closed. The command and the sidebar
  row keep the id `sessions.queue`.
- No verbs changed: `sessions.pending`, `sessions.answer` and the existing
  events cover it.
- The "Other" answer: the ticket reported "an option needs to be selected".
  It didn't reproduce on main (2026-12-01): 10 cases in Chrome on a demo
  instance, and the earlier diagnosis session found the same. The deck's test
  sends a typed Other answer for single and multi-select questions as a
  regression guard.
- T-35, the same report again: still fine in Chrome and with the real Claude
  Code (free text reaches Claude), but the person's browser is Firefox. The
  questionnaire adds the Other box to the form only once it is typed in (it
  drops `form=""` and adds `name`), and the card read its answer from the
  form's data, so the answer rested on the browser re-associating the box.
  That is the likely cause, not a seen one: Firefox couldn't be driven here,
  and by the HTML spec it should re-associate. The card now reads each
  question's checked options and its Other box directly, and
  `sessions.answer` trims answers and refuses a blank one. If Other still
  fails in Firefox, the cause lies elsewhere (e.g. the questionnaire's
  selection state).
- T-41: Other is a choice like the options: the same radio (single-select,
  in the options' radio group) or checkbox (multi-select), with its box
  beside the word Other; its name is "Other" plus the typed text. Focusing
  or typing in the box chooses Other (on single-select it unchecks the
  option); a click on its radio or checkbox goes on to the box. Picking an
  option on single-select unchooses Other but keeps its text, and an
  unchosen Other's text is never sent. The card controls the options; the
  questionnaire counts an Other chosen with an empty box (and, on
  multi-select, an unchosen Other whose box holds text) as an answer, so the
  card refuses those itself on every way on (Next, Enter, Meta/Ctrl+Enter,
  ArrowRight, Submit, a swipe) with "Choose an option or type your own
  answer.", going back to a refused question that isn't on screen. Focus the
  questionnaire moves itself (arrow keys, going to another question) doesn't
  choose Other; the person's own (a click, Tab) does.

## 11. What other features add (T-37)

**Status:** decided 2026-12-07 (T-37). A room proposal the lead made in acme
never reached the person: its ticket was outside acme's sidebar filter, and
the proposal showed only under that ticket's row. They hired its candidates
from the chat's cards, saw "proposed" remain and had to ask where to OK it;
the lead closed it and proposed again. `rooms.approve` itself was fine (a
candidate hired meanwhile joins as its hired role; `app/rooms.test.ts` pins
it). The way in was missing.

- **The seam.** A feature adds a kind of item that waits only for the person
  through `defineFeatureUi({ needsYou })` (`core/client/needs-you.ts`): its
  items (`id`, `since`), a subscription that keeps them loaded, how one that
  left went (`answered` or `withdrawn`) and its own card. The deck never
  imports the features; core never names one.
- **The kinds today.** Rooms: every proposal (status proposed), in every
  project, by when it was proposed. Hiring: every waiting candidate.
  Workspaces: every workspace a trigger would remove but for its uncommitted
  changes (`workspace-cleanup-ask.md` 2.6). Sync: each project's branch sync that is
  blocked and waits for the person (`branch-sync.md` 6). A permission or a question stays the sessions' own, as before.
- **The deck.** Items join the requests by `since` (keys `@<kind>/<id>`); the
  To review cards stay last. Their card is the kind's: a proposal shows its
  title, project, linked ticket (the tickets feature's `room` badge, plain
  text in the deck), members with roles and candidates, the goal folded, and
  OK, start the room and Decline (confirmed); Open shows the room view in the
  right pane. A candidate shows the chat's hiring card: Hire, Review, Decline.
  No drag or arrow key answers an item: starting a crew or hiring takes a
  click. Acted on here, the card flies off once its item goes; decided
  elsewhere it stays in front with "Decided elsewhere" (OKed, declined,
  hired) or "Withdrawn" (the lead closed the proposal) until the person moves
  on.
- **The count.** The sidebar's Needs you row counts the items too ("3 things
  need you"; only sessions: "2 sessions need you"). The page title still
  counts sessions.
- **Where the person reads about it.** The lead's chat shows the same proposal
  card under its `rooms.propose` call (a tool view), then one line with how
  it stands. `rooms.propose` and `rooms.list` tell the lead that hiring the
  candidates separately leaves the proposal waiting for the OK.
- **The sidebar filter.** A ticket with a linked proposal reads as `needsYou`
  (the `sessions` subject, the ticket's status "Needs you") and its row opens.
  A rule on `needsYou` lists it; a rule that leaves a state out (acme's
  `todo`) still does, and Needs you holds the proposal then.

## Who answers

An item's card calls its own feature's verbs from the person's browser:
`rooms.approve` (approve) and `rooms.decline`, `hiring.hire` and
`hiring.decline` (the person's alone), as their own views do.

Answering stays the person's alone: `sessions.answer` is an `approve` verb,
which core refuses to agents. The drag, the keys and Undo are browser-only
ways to call it; no verb changed, and the held answer is sent by the
person's own browser.

## Tests

- `ui/queue.test.ts`: `deckCards` and `frontAfter`, as in T-3.
- `ui/swipe.test.ts`: the gesture rules. What may start a drag (never a
  field, choice, button, link, code or a non-primary pointer), the axis
  lock, and every release: too short, too quick, a fling, far enough and
  slow enough, up and down past 80px; the cue's progress and the reduced
  motion transform.
- `ui/deck-state.test.ts`: the reducer. Order changes (front stays, joins at
  the back), a card answered elsewhere staying in front with its note
  (answered vs withdrawn) until the person moves on, steps, park and Undo,
  a held answer whose request went, a failed send coming back, emptying.
- `ui/needs-you.render.test.tsx`: 50 sessions through the real host and fake
  SDK, as in T-3, plus: a drag right on a permission that is too short or too
  quick sends nothing; a slow full drag holds the answer and Undo brings the
  card back with nothing sent; the hold sends after 5s; closing sends at
  once; a drag that starts in the Other box or on a choice never moves the
  card; a drag right on an unanswered question sends nothing, and with a
  choice made submits it; a drag left on a question sends nothing; ←/→ and
  ↑/↓ on the card, and not inside its fields; a card answered elsewhere stays
  with its note and disabled form; Open puts the session in the right pane
  and leaves the center.
