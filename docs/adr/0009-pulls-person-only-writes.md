---
status: accepted by the person for T-29, 2026-12-04
---

# pulls writes to GitHub, for the person only

pulls was read-only by design (pr-state.md, D23): dev-hub never changed
anything on GitHub. T-29's Pull request tab makes GitHub's PR page
unnecessary, which needs its actions too. Letting dev-hub write to GitHub is
hard to reverse: once the person relies on it, taking it away breaks their
flow, and a write can't be undone by dev-hub.

## Decision

- pulls gains five write verbs: comment, reply in a review thread, resolve or
  unresolve a thread, submit a review (approve, request changes, comment) and
  merge. Each is `risk: "write"` with `agents: false`: core refuses every
  agent caller (in-session tools, `devhub mcp`, every `devhub` CLI call, any
  unpaired HTTP or WebSocket call; ADR 0006), so only the person, from a
  paired browser, can write.
- Writes go through the person's own signed-in `gh`, as reads do. dev-hub
  holds no GitHub credential (D6) and sends only GraphQL mutations from a
  fixed list in one module (`features/pulls/write.ts`); the read path keeps
  refusing any mutation.
- Merge asks the person to confirm (the PR's number, title, base and method)
  and the verb requires `confirm: true`.
- Agents stay read-only on GitHub through dev-hub.

## Consequences

- What a write says comes from the person's own typing in the browser; an
  agent can't make dev-hub post, approve or merge, even in auto mode.
- Tests and the demo use the fake GitHub, which records mutations; nothing
  under test reaches the real GitHub.
- Turning writes off again means removing these verbs; the read side doesn't
  depend on them.
