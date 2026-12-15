# Product

<!-- impeccable:product-schema 1 -->

Drafted from `docs/plan.html` and `CLAUDE.md` without an interview; the person reads and corrects it afterwards. The board stays the
plan; this file is the product summary design work reads.

## Platform

web

## Users

A developer who works with Claude Code across several projects at once, on
their own machine and their own signed-in `claude`. They keep dev-hub open all
day beside their editor: they start sessions, answer the permission prompts
and questions those sessions raise, follow what runs, and come back to
sessions that are done or need them. dev-hub is for any developer (D6), built
first for one real setup (macOS, the author's stack).

## Product Purpose

dev-hub is the one app a developer opens to work with Claude across all their
projects. It started as a better home for Claude Code sessions, then made the
harness visible (skills, agents, rules, settings), then added the lead: an
optional Claude session that is the user's main contact point and hands work to
sessions in the projects the user lets it see. Success: the developer replaces
the terminal and the Claude app with dev-hub for daily work, and nothing
waiting on them goes unseen.

## Positioning

What the Claude app and Claude Code's terminal don't do (P3): many projects in
one place, the whole harness visible with which layer wins, and a lead that
runs the work but never does project work itself. It doesn't aim for parity
with the Claude app.

## Operating Context

- Jobs: connect repo folders as projects; start, stream, stop and resume
  sessions; answer permission prompts and questions; scan many sessions for
  the ones that need you, are running or failed; read tool calls compactly
  with detail on demand; open a subsession beside its parent; see and edit
  skills, agents, CLAUDE.md and merged settings; keep a library of skills and
  agents for every session; talk to the lead.
- Up to ~50 sessions streaming at once must stay smooth (D13).
- A local web app (D5) on the user's machine: daily instance on port 5280,
  data in `~/.dev-hub`; also reached by the `devhub` CLI and MCP tools, so
  every action the UI offers is a verb the lead can call too (P4).

## Capabilities and Constraints

- P1, Claude Code's pieces only: projects are folders, sessions are Agent SDK
  sessions with their `~/.claude` transcripts, skills and agents are their
  `.md` files, the library is a plugin folder. dev-hub never keeps its own
  copy of them.
- A small core plus features (D8): each feature is one folder that plugs in;
  users switch features on and off in Settings.
- Sign-in belongs to the user's own `claude` (D6): no login screen, no stored
  credentials; dev-hub shows the account the SDK reports.
- Agents never approve: permission prompts and approve verbs stay with the
  user.
- Not planned: parity with the Claude app, a memory store of its own, a theme
  editor or design linter, runners other than Claude Code, self-update.

## Brand Commitments

Name: dev-hub ("DevHub" in the sidebar header). Voice: plain, short, factual
sentences that say what happened and what to do next; no marketing tone, no
exclamation marks. A calm, dense working tool, used in impeccable's Operate
mode: scanability and consistency come before expression.

## Evidence on Hand

No users, testimonials or metrics beyond the author's daily use. `pnpm demo`
seeds realistic but invented projects and sessions for screenshots; don't
present them as real usage.

## Product Principles

1. Claude Code's files stay the truth; dev-hub reads and writes them (P1).
2. The lead can do what the user can: every action is a verb (P4).
3. What needs the user is never missed: waiting sessions, errors and decisions
   show directly, never only in a tooltip.
4. A feature earns its place after it has been missed in real use (P2, P6).
5. Stay small: guild grew to 127k lines in 26 days, partly through endless UI
   polish and audit cycles; dev-hub doesn't repeat that.

## Accessibility & Inclusion

WCAG AA: text contrast 4.5:1 (status tones checked by a test), visible focus,
labelled controls, every action reachable by keyboard, and every screen usable
at ~420px wide. Status never relies on colour alone.
