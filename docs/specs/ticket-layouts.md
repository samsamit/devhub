# Fluid ticket layouts (T-19)

The board's ticket card (`tickets/card`) and the sidebar's ticket row
(`tickets/row`) share one layout model: rows of three aligned slots, each
holding items that pick a part, the element drawing it and that element's
options. The plan page "Fluid ticket layouts: plan" (on T-19) has the design;
this spec fixes the details it leaves open. ADR 0005 records the new core
kind and the reshape step.

## 1. The model (core, `layout` kind)

A schema field of kind `layout` holds a list of rows (1 to 6):

```ts
type LayoutRow = { left: LayoutItem[]; center: LayoutItem[]; right: LayoutItem[]; when?: Condition[] };
type LayoutItem = {
  part: string;                 // one of the registration's parts
  element: Element;             // text | badge | chip | dot | icon | link
  size?: "xs" | "sm" | "base";  // xs; the title sm
  weight?: "normal" | "medium" | "semibold";
  tone?: LayoutTone;            // auto | neutral info success warning danger waiting | muted
  style?: "soft" | "outline";   // badge only; soft
  mono?: boolean;               // text, badge and link
  label?: boolean;              // show the field's name ("Size: large")
  lines?: 1 | 2;                // the title's text only
  when?: Condition[];
  priority?: "keep" | "high" | "normal" | "low"; // normal
};
```

An option left out reads as its default, so stored documents stay short.

The kind declares, as data:

- `title`: the part every layout holds exactly once (tickets: `title`). Its
  item has no `when` and no `priority` (it always shows), and its row no
  `when`.
- `elements`: the elements a part may use, by a fixed part's name or by the
  type of a part read from records (a field's type). The first is the one a
  newly placed part gets. A part with no entry may use `text` only.

Which options an element supports is fixed in core (`ELEMENT_OPTIONS`), as
the plan's table says; `lines` only on the title part. Writing refuses an
element the part doesn't allow and an option the element doesn't support.
Reading keeps a document whose part changed type (a field made a choice): the
renderer draws such an item with the part's first element and ignores the
options that one doesn't support. A slot is like a conditions list: a part
copied more than once in one slot needs a `when` on every copy and shows
once, as its first copy that holds; in another slot it shows again (an old
card could name a part in start and in below). A part that is gone is stale
and shows nothing.

`Offered` gains `partTypes` (part → its record's type), so the form and the
check know a field part's type.

## 2. Reshape: stored documents in the old shape

T-13's `upgrade` map reads one field's old value (a name) as a new value. The
card's old document has other fields (`start`, `end`, `below`), so a map per
field can't say it. A registration may declare `reshape`: a pure function
from a stored document to the current shape, run before `upgrade` when a
stored document is read (the row in the table stays as written until the next
save). It must return a current-shape document unchanged; the registration
check runs it on the default. This is the smallest change keeping the plan's
intent ("upgraded … so every project looks exactly as before"): core still
only reads the registration, and the function is as pure as `offers`.

Tickets reshape `{ start, end, below }` (the card's and the row's old shape)
to:

- row 1: `left` = start's entries then the title (2 lines), `right` = end's;
- row 2: `left` = below's entries (left out when below is empty).

Each entry becomes an item in its part's natural element with the options
that draw it as before: key `text` mono muted; state, text and choice fields
`text`; sessions `icon` medium; link fields `link`; all size xs. An entry
with a tone becomes a `badge` (soft) in that tone, the old toned look. Its
`when` stays; priority is normal, so a slot's order stays its priority.

The unset row follows the card as before (`rowFromCard`): the card's layout
with the title row's right items moved to the end of the row under it (made
when there is none).

## 3. Rendering (one renderer for both)

`TicketLayout` (`features/tickets/ui/layout.tsx`) draws both, with `Part` for
each item's content and `fit` for narrow widths.

- **Frame.** The title's row sets three places, as Item's do: the
  lead (that row's left items before the title; all of them when the title
  isn't on the left), the main column (the title and the row's other items),
  and the trail (that row's right items after the title; all of them when the
  title isn't on the right). The trail ends the title's first line rather
  than standing as a column beside every row (T-113), so the rows above and
  below keep the whole width for their own right items. Every other row sits
  in the main column, under or above the title, as the old meta line did. The
  lead column is there only while it holds something.
- **The card's box (T-73).** A solid `bg-card` in a border with a small shadow,
  on a column of the page's `bg-background` in a border: a dark theme derives
  `card` and `sidebar` alike, so cards never sit on `bg-sidebar`. Its padding
  and the space between its rows follow the board's density.
- **Rows.** A row other than the title's draws its slots on one line: left at
  the start, center in the middle, right at the end; it never wraps. The
  title's row is in the foreground; other rows are muted. A row whose `when`
  doesn't hold, or with nothing that shows, takes no space.
- **Tone.** `auto` is the part's own meaning (a session's status colour) and
  otherwise the row's colour; `muted` is the muted foreground; the others are
  core's status tokens (the text's colour for text and icon; the dot's for
  chip and dot, a chip's words keeping the row's colour; text on the soft
  fill, or an outline, for a badge). Never a free colour.
- **Unread (T-113).** Sessions as `icon` draw an unread ticket by the dot
  alone, as a session's row marks it, named "Unread" (or "2 unread") on
  hover and in the row's text for screen readers; `text`, `chip` and `badge` keep the words.
- **Links (T-23).** A link field with an http(s) value opens it in a new tab
  as `link` (its name and ↗), `badge`, or `icon`: the external-link icon
  alone, named by the field for screen readers and the URL on hover (`label`
  adds the name after it). The key as `link` opens `ticket.source.url` in the
  key's own look (its size, weight, tone and mono, underlined on hover); a
  local ticket's key, or one whose source has no web page, draws as text. A
  link's `tone` other than `auto` replaces the link colour. A click on any of
  them opens the link and stops there: the card or row doesn't open the ticket.
- **Parts another feature draws (T-24).** A running feature may add parts to
  the card and the row (core's `Contribution.parts`: `<feature>.<part>`, a
  label and a type), offered beside tickets' own while it runs. Tickets
  allows a part of type `drawn` the `chip` element and draws it through the
  badge outlet `tickets.part:<part>`, passing the ticket's id, the form
  (`full` or `compact`), the item's size and its tone (`auto`: the part's own
  colour). The feature's UI decides the content; a project only places it,
  hides it by conditions and gives it a priority. pulls' `pulls.pr` is the
  PR chip: `#2499 open +1 ●`, coloured by the PR's state (draft a neutral
  outline, open info, merged success, closed muted), the dot by its checks
  while it is open or a draft (passing success, failing danger, running
  warning; none without checks), compact as `#2499 ●`. A click opens the PR
  and stops there; hover shows its whole line.
- **Narrow widths (both layouts, by their own width).** Items beside the
  title take at most 40% of the row and leave the title 6rem. While a row's
  items don't fit, they shrink to their compact form, lowest priority first
  (low, normal, high; a later item before an earlier one of the same
  priority): sessions to a dot, the state to a short label, a choice to a
  one-letter chip, other text cut short. Then they hide in the same order.
  `keep` never shrinks or hides. Every item that shows is in the tooltip and
  in the screen readers' text.

## 4. The editor (core's generic form)

A `layout` field gets the layout editor (`web/src/shell/LayoutEditor.tsx`)
beside the feature's preview:

- Rows in order, each with Left, Center and Right boxes, its rule ("Always" /
  "Only when …") and a menu: move up, move down, remove (not the title's row).
  "Add row" adds an empty row at the end.
- An item shows its part, element and tone; dragging moves it to another slot
  or row (the menu does the same from the keyboard: move up, down, to another
  slot or row). Opening it shows only what fits: the elements its part
  allows, the options its element supports, the priority, and its rule. The
  title can't be removed.
- Not shown lists the parts no row names; drag one in, or add it from its
  menu or a box's Add menu.

The previews draw the draft on the project's own tickets: the card at the
board's card width, the row at the sidebar's width with a width slider.

## 5. Tests

- core: the `layout` kind's checks (title once, elements by part and type,
  options by element, copies need `when`, stale parts in read mode, write
  refusals), `partTypes`, `reshape` applied on read and checked at
  registration.
- tickets: `reshape` of every shape the old documents could take (the
  defaults, the demo's, tones, conditions, empty slots) to the expected
  layout; `rowFromCard` of an upgraded card equals the upgraded old
  `rowFromCard`; the renderer draws an upgraded card and row as before (the
  same parts, places, classes and tooltip); fit by priority.
- shell: the layout editor's pure moves and its rendering (elements and
  options offered per part, the title can't be removed).
