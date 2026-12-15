---
status: accepted 2026-12-03 (T-17), building agent
---

# A running feature may add records and default entries to another feature's customisation

`pulls` must show PR data as ticket fields the person can place and filter
(T-17), without importing `tickets` (D8). Where the parts and subjects of the
card, row, page and sidebar filter come from is core's customisation
resolution (P8): records of the `structure` document. So the seam is in core.

## Decision

1. A manifest may list `contributes`: for another feature's customisation,
   records added to its records fields and entries added to its default's
   conditions fields. Core applies them only while the contributor runs, never
   stores them in a document, and drops a record whose key doesn't start with
   `<contributor>.`. The target's item carries them as `added`.
2. A verb may know which feature called it: `ctx.from` is the feature whose own
   context (its `start` hook, its `on` handlers) made the call through
   `ctx.call`. Core sets it only there; no transport (HTTP, WebSocket, CLI, MCP,
   in-session tools) can, so a verb that requires it is a feature's alone.

## Why it is hard to reverse

Projects save cards and filters that name contributed parts
(`field.pulls.checks`); taking contributions away makes those entries stale.
Features written against `ctx.from` would lose their only proof of identity.

## Considered

- **A tickets verb that registers provided fields in tickets' own table.**
  Parts and subjects still come from core's records, so core changes anyway,
  and tickets would have to follow which providers run.
- **`tickets.enrich` with `feature: "pulls"`.** It trusts the `feature` input,
  which the person could fake from the CLI; and an enrichment is per project
  and recorded per ticket, where a provided field is everywhere and owned by
  its name.
