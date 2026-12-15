# Navigation history per pane (spec, T-76)

The center and the right pane each have their own history. Back and Forward,
however they are asked for, act on the pane that has focus; a pane's own
buttons act on that pane. It replaces T-60's model, where the browser's back
stepped one timeline of both panes.

## 1. What was wrong (T-60)

1. The browser's timeline held both panes: Back undid the last change in
   either one. Working in the center, Back changed or closed the right pane,
   also when an agent had opened that view.
2. A pane's own Back was a new entry in that timeline, so the browser's Back
   after it went forward again.
3. A step could take a view out of the other pane (a view never shows twice),
   so Back in one pane closed the other.
4. ⌘[ and ], the mouse's side buttons and the swipe are the browser's Back, so
   no input but the two small buttons stepped one pane.
5. The active pane followed DOM focus only. Firefox on macOS doesn't focus a
   button that is clicked, nor does a click on a header focus anything: the
   active pane was often not the one last clicked. Nothing on screen said
   which it was.
6. A link opened in a new tab got a first entry from another tab's saved
   layout, so Back led to a view this tab never showed.

## 2. The words

- **Stack:** one pane's history: the views it showed and where it stands
  (`core/client/pane-history.ts`). Its **depth** is how many entries are
  behind it.
- **Focused pane:** the pane last clicked or focused; the one Back acts on.
- **Timeline:** the browser's own history entries for this tab.

## 3. The stacks

- Opening a view in a pane pushes it and drops what was ahead; opening the view
  it shows does nothing. A `replace` open (a form handing over to what it made)
  takes the entry's place. 50 entries per pane.
- Back and Forward move within one stack and never change the other pane. A
  view never shows twice, so an entry the other pane shows now is skipped
  while it does (also in the list of recent views). With nothing else left the
  button is at its end.
- Moving a view (or opening one the other pane shows) changes both panes, so
  it is an entry in both.
- A chip clicked in a chat in the right pane replaces the chat (T-64): an
  ordinary entry of the right stack, and Back returns to the chat.
- A view an agent opens is an ordinary entry of its pane.
- **Closing keeps the stack.** In the center, which stays on screen, closing is
  an entry: Back shows the view again. A closed right pane can't be focused, so
  Back acts on the center; "Reopen right pane" (a button in the center's
  header, `p r`, the palette) brings its last view back, and when something else opens there, Back leads to what
  it showed before. Closing is often an accident or a way to make room; a
  dropped history could not be got back.
- A pane that closes because what it showed is gone (a deleted session, ticket
  or file) closes with `replace`, so Back doesn't lead to it.

## 4. The focused pane

- A press (any button but the side ones) or focus anywhere in a pane, its
  header too, makes it the focused one.
- Opening a view from the sidebar, or a menu or dialog it opened, focuses the
  pane it opens in: Back then undoes what was just done. Opening one from a pane into the other (a chip in a chat)
  leaves focus where the person works. An agent's never moves it. A chip's own
  menu ("Open on the right") puts focus in the pane it opens, as before.
- The right pane closing focuses the center, not its message box, where the
  keys of `p r` would be typed. Moving a view takes focus along.
- A page in a frame keeps its presses to itself: the window losing focus to the
  frame stands for one.
- On a phone the pane on screen is the focused one; a covered center can't be
  reached, and focusing it uncovers it. So does Back at the right pane's start.
- A reload starts in the center.
- Shown only while both panes are on screen: the focused pane's header has a
  2px line at its foot, and the other's title is muted. The Back and Forward
  tooltips (and `aria-keyshortcuts`) name the keys on the focused pane only.

## 5. Inputs

| Input                                         | Acts on     | How                          |
| --------------------------------------------- | ----------- | ---------------------------- |
| A pane's Back and Forward, its recent views   | its pane    | the stack steps directly     |
| ⌘[ ⌘] (Ctrl elsewhere), also while typing     | the focused | shell commands               |
| Alt+[ Alt+], outside text fields              | the focused | shell commands               |
| The browser's buttons, ⌘← / Alt+←, the swipe  | the focused | `popstate` (section 6)       |
| The mouse's side buttons                      | the focused | the browser's Back, the same |

- The brackets go by character, or by the key's place (right of P) where the
  layout puts a letter or a dead key there: Å and ¨ on a Nordic keyboard.
  Where it types another symbol (`+` on a German one, zoom) it stays the
  browser's.
- The shell always takes these keys, also at a stack's end and on key repeat:
  left alone, the browser would step as well.
- The page never acts on the side buttons itself. Firefox (macOS included) and
  Chrome turn them into their own Back, some versions without telling the page,
  so acting on them too would step twice. It only keeps their press from moving
  focus.

## 6. The browser's timeline follows the stacks

The stacks are the truth. Each entry of the timeline holds its position
(`history.state.at`), the stacks, and a URL with both panes' views (`?c=…&r=…`,
unchanged). The rule: **the tab's position is the number of steps back the
panes on screen have**, both together. A closed right pane has none, nor a
covered one on a phone: it can't be focused, so its steps would leave a Back
that does nothing.

- After every change the timeline moves by the difference. More steps back:
  entries are pushed (after an open, dropping what was ahead) or, after a step
  forward, moved to where they still exist. Fewer: `history.go`. The same: the
  entry is rewritten. A first view in an empty pane and a view over a closed
  one therefore add none.
- The browser's Back or Forward arrives as `popstate` with another position.
  Its direction is all it says: the focused pane steps once that way, and the
  timeline is then put where the stacks say. So a jump over several entries is
  one step too: browsers skip entries the person did nothing on, such as one
  an agent's view made. The browser's own long-press list therefore steps once;
  the pane's list of recent views is the one to jump with.
- When the focused pane is at its end, Back does nothing: the timeline moves
  back where it was. It never falls through to the other pane. Only when no
  pane on screen has a step back does Back leave dev-hub.
- A traversal takes a moment, and only one is asked for at a time; changes
  made meanwhile wait for it. A press in between can make the browser drop it,
  so it is asked for again shortly after. One never reported within two seconds
  had no entry to go to.
- A frame's own navigations are entries of the tab too, and Back would step the
  frame. So a page is drawn in a new frame each time (`PageFrame.tsx`), never by
  giving a loaded one new content.
- Browsers keep about 50 entries per tab, the two stacks up to 100. Past that
  the browser's Back ends before the panes' own buttons do.

## 7. Reload, links and tabs

- The URL says what both panes show; a reload or a shared link opens it. A
  reload with both closed opens neither (the lead, where it is on, then fills
  the empty center as on any start).
- The stacks are in the browser's entry, so they survive a reload and never
  belong to another tab. An entry dev-hub didn't write (a new tab, a typed
  address) starts with empty stacks: none of their steps lie behind it.
- After a reload, how many entries lie ahead isn't known: the browser's
  Forward still works, a pane's own Forward pushes.

## 8. Where it lives

- `core/client/pane-history.ts`: the stack, pure. `layout.ts`: both stacks,
  opens, steps. `view-url.ts`: the URL and the entry's position.
- `core/client/browser-history.ts`: section 6. It takes the focused pane as a
  function, so it knows no DOM but `history`.
- `core/client/shell.ts`: which pane is focused (read by the browser's history,
  the commands and the headers).
- `core/client/keys.ts`, `commands.ts`, `feature-ui.ts`: the brackets by place,
  a command's further shortcuts (`also`) and `keepsKeys`, keys the browser acts
  on too.
- `web/src/shell/pane-focus.ts`: section 4's rules, from the page's events.
- `web/src/shell/shell-commands.ts`, `CommandLayer.tsx`, `Pane.tsx`,
  `PaneHistory.tsx`: the keys, the mark, the buttons.

Not included: the Settings page in the history (with it open, Back still steps
the pane behind it, as the browser's Back did before), and a tab chosen inside
a view.
