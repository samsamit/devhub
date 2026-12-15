# guild antipatterns

guild (the earlier project, read-only, D7) reached ~127k lines in 26 days. These
shapes drove the growth. Each has dev-hub's replacement.

## A central feature table

`guild/src/features/features.ts` (~600 lines) keeps one `Parts` record per
feature: settings sections, setting keys, pages, snapshot slices, routes,
tools, activity kinds, guide topics, commands, loops, views and folders. A
test holds the table to covering every route and tool. Every new piece of a
feature meant an edit there, so the table grew with the app and coupled every
feature to one file.

dev-hub: the feature's manifest describes itself and registers with core
(D8). Nothing outside the feature folder lists what it owns; deleting the
folder removes it.

## One snapshot, refetched on every change

`guild/web/api.ts` `useSnapshot` held one `Snapshot` at the app root. Each
stream notice triggered a GET of `/snapshot` (or a list of slices), and the
merged object was handed down, so every change re-rendered everything below
the root.

dev-hub: events carry the changed item, the browser stores per item, and each
component subscribes to its own item (D13, `live-data-ui`).

## An adapter per action per surface

The board lists separate adapters per verb among guild's antipatterns: an
action written again for each surface (HTTP route, assistant tool, CLI), so
the surfaces drift and the assistant can do less than the user.

dev-hub: one verb per action; transports are generic (P4).

## Generality before need

Four trackers, three runners, two-way sync and field mappings before a second
user existed. dev-hub supports Claude Code only and builds for one real setup
first (D6).

## The config became a language

Templates, checks and YAML card layouts, each needing a schema, docs,
migrations and UI. dev-hub reuses Claude Code's own file formats (P1).

## A hand-rolled control protocol

guild spoke Claude Code's undocumented control protocol by hand. dev-hub uses
the Agent SDK, the documented version of it (D3).

## Process as bloat

A plan doc, release note, migration and features-table entry for every
landing, and about 50 ADRs, many on small UI choices. dev-hub keeps one board
and writes ADRs only for decisions hard to reverse (P7).
