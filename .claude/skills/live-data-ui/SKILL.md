---
name: live-data-ui
description: How dev-hub's browser holds and renders live data (D13). Use when writing a client store, a WebSocket event handler, a streaming view, or a component that shows sessions, messages, logs or long lists.
---

# Live data in the UI

Reference. The goal (D13): a token for session X re-renders only X's
components, and the UI stays smooth with ~50 sessions streaming at once.

Built in `@dev-hub/core/client` (`core/client/`): `callVerb(name, input)`,
`connectEvents({ onEvent, onOpen })` (one reconnecting WebSocket), and
`createItemStore({ apply })` with `useItem(store, id, select?)` and
`useIds(store)`, plus pure `upsert`, `remove` and `fromItems` for writing
`apply`. Feature UI imports from there, never from `@dev-hub/core` (that
pulls in Node code).

## The data path

1. The UI reads and acts through verbs only (P4): initial loads and every
   action are verb calls.
2. The host pushes events over one WebSocket, each carrying the changed item
   (`backend-architecture`, Events).
3. The browser applies each event to a per-item store.
4. Each component subscribes to its own item.

On reconnect, reload through verbs the items on screen.

## One pure `apply` per store

All state changes go through one pure function:

```ts
function apply(state: ItemState<T>, event: HubEvent): ItemState<T>;
```

- Unchanged items keep their object identity; a changed item gets a new
  object. Selectors then compare by reference.
- This function is the test seam: feed it an event sequence and assert the
  state, with no React, DOM or socket. Write these tests first (`tdd`).

## The per-item store

- State is keyed by id (`Map<id, item>`), with lists held as arrays of ids.
- The store notifies subscribers per key, so an event for X wakes only X's
  listeners.
- Components read through `useSyncExternalStore` with a selector that returns
  the item itself or a primitive. A selector that builds a new object or array
  re-renders on every notify; memoize it or select smaller.
- A list component subscribes to the id array; each row subscribes to its own
  item.

## Streams are frame-batched

Token and log events land in a buffer; flush it through `apply` at most
once per `requestAnimationFrame`, then notify once for the keys that changed.

## Long lists are virtualized

Transcripts, session lists and logs render only the rows on screen. No
virtualizer is installed yet; adding one is a dependency choice to propose
with the first long list.

## The counterexample: guild's `useSnapshot`

guild's `web/api.ts` held one `Snapshot` at the app root, refetched it
(or a set of slices) on each stream notice, and passed the merged object
down. Every change re-rendered the tree. More in
`backend-architecture/guild-antipatterns.md`.

## Rendering rules

For memoization, re-render and rendering performance, use the
`vercel-react-best-practices` skill (`.claude/skills/react-best-practices`),
sections `rerender-` and `rendering-`.

## Not built yet: the stress test

The board plans a Vitest browser test that pushes 50 fake sessions and fails
when a token for one session re-renders another's components; frame-time
budgets run in CI only. Until it exists, check the rule by test: assert a
row's render count stays put while events for other ids arrive.
