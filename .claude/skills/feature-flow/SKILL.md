---
name: feature-flow
description: The delivery flow for any dev-hub change, from scope check to landed. Use when starting a feature, a fix or any change meant to be merged.
---

# Feature flow

One session carries a change from plan to land. It plans in warm context,
builds test-first, and fixes its own findings. A second agent joins only for a
large or core review. This replaces guild's ten-session workflow (board,
"Agentic development", item 5).

## 1. Scope check

Find the change on the board's v0 or Next list (`docs/plan.html`, section
Scope), or confirm it fixes something already built.

When it is on neither: write the user a three-line proposal (what, why, which
list it would join) and stop. P2 and P6: a feature earns its place after it has
been missed in real use; work outside the lists waits for the user's yes.

Done when the change maps to a listed item or a built behaviour, or the
proposal is sent and you have stopped.

## 2. Plan

Plan in this session, in chat: the verbs added or changed, each verb
behaviour to test, the files touched, and whether `core/`, `web/` or
`features/*/ui` change. Route the work:

- New feature or verb: follow `add-feature`.
- Server code (storage, events, the Agent SDK host): `backend-architecture`.
- Any UI: `dev-hub-ui`; live data in the browser: `live-data-ui`.
- A bug with no obvious cause: `diagnosing-bugs` first.

Large work (a new feature, or an expected diff over ~300 lines) gets a short
written spec the user approves before you build. Everything else goes
straight to step 3.

Done when the plan lists every verb behaviour you will test.

## 3. Build test-first

Work in the ticket's workspace. A ticket session started by dev-hub already
runs in it (its first message names the folder and branch, and the ticket's
Workspace and Branch fields show it); the project's workspace setting made it
(Settings, Project settings, Workspaces). Make no worktree of your own. A
session without one (the project's setting is none) works where it started.

Use `tdd`: one red test per verb behaviour, at the verb seam (call
`verb.run(input, ctx)`), then make it green. The verb is the only entry point,
so a test there covers the UI, CLI and MCP paths at once. `vitest` has the
test API.

The validation gate runs on its own: a hook reports lint and format problems
after each edit batch, and the Stop gate runs `pnpm exec vp check` and
`pnpm exec vp test run`, blocking your finish while either is red. Fix what it
reports in this session.

Done when every planned behaviour has a passing test and both gate commands
are green.

## 4. Review (large or core changes only)

Measure the diff: `git diff --stat <base>`. Review when it exceeds ~300
changed lines or touches `core/`; otherwise go to step 5.

Spawn one fresh-context reviewer subagent. Brief it with the base commit, the
board item, and `CLAUDE.md`; ask for findings only (correctness, the D8 import
rule, P4 verbs-only, missing behaviour tests), each with file and line. Give it
the code, not your conclusions. The reviewer edits nothing.

Fix each finding in this session, or answer it with a one-line reason.

Done when every finding is fixed or answered, and the gate is green again.

## 5. UI check (UI changes only)

When `web/` or any `features/*/ui` changed, run `ui-check`.

Done when `ui-check` reports its single pass finished.

## 6. Land

1. Rebase the workspace's branch once onto the main branch.
2. Run the full suite once on the rebased tree:
   `pnpm exec vp check && pnpm exec vp test run`.
3. Commit with a short message, then merge or push, when the user asks.
   Leave the workspace: removing it is the person's call (Project settings,
   Workspaces, or the ticket's page once it is done and merged).

Done when the full suite is green on the rebased branch.

## Keep the process light (P7)

The tests and the Stop gate are the verification. Records stay at the board
and, for decisions hard to reverse, an ADR in `docs/adr/` (`domain-modeling`).
