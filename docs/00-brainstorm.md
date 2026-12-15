# dev-hub: brainstorm (draft 1, 2026-11-18)

> **Superseded.** This first draft was ticket-first. The current plan is the
> board in `docs/plan.html` (decisions D1–D11). Kept only as history.

A rewrite of guild, the earlier project. This document is for thinking, not a spec. Once
the open questions at the bottom are answered it turns into `plan.md`.

## 1. What guild is

guild is a local app for working tickets with coding agents. You pull a ticket
in from a tracker, guild creates a worktree for it, and it sends the ticket
through a workflow of agent steps. The work ends in a PR.

```mermaid
flowchart LR
  T[Tracker<br/>Linear / Jira / GitHub / files] -->|sync| B[Board]
  B -->|create| W[Workspace<br/>worktree + scripts + port]
  W -->|workflow| R[Runs<br/>claude / codex / shell]
  R --> PR[Pull request]
  PR -->|checks, review, merge| D[Done]
```

That loop is the product. Everything else was added around it.

## 2. Where guild's size went (measured 2026-11-18)

| | Lines (non-test) | What's there |
| --- | ---: | --- |
| **The core loop** | ~21k | engine 5.8k, store 3.9k, connections 3.3k, config 2.9k, sync 1.9k, runner 1.2k, workspace 0.8k, jobs 0.8k, mapping 0.6k |
| **Built around the loop** | ~13k | assistant chat 6.9k (the largest module), memory, skills page, Claude settings page, metrics, extras, health, inbox, file viewer, theme editor, cleanup |
| **Code about the code** | ~3k | features table and coverage tests, the design linter, release notes and settings migrations, self-update, packaging |
| **Service, server and glue** | ~9k | the service layer (6k), HTTP server, repo helpers, project registry |
| **Web** | 46k | 16 pages; Settings is a UI for the whole config DSL |
| **Tests** | ~35k | |
| **Docs** | 45 ADRs, ~80 plan docs, a 744-line CONTEXT.md, an 814-line next.md, and a UX audit with 91 findings | |

## 3. Why it got bloated (my diagnosis; please challenge it)

1. **Generality came before need.** guild supports 4 tracker kinds, 3 runners,
   two-way sync with an outbox and conflict handling, and per-repo field
   mappings, all before a second real user existed. Each axis of generality
   multiplies the work on everything else.
2. **The config grew into a programming language.** It has templates with 14
   filters, a closed list of checks, `then`/`hold`/`asks`/`resync`/`onFail`,
   and card layouts written in YAML. Every key then needs a zod schema, a
   `.describe()`, the skill docs, a settings migration and a Settings UI. The
   DSL is the multiplier on all the rest.
3. **It rebuilt what Claude Code already does.** An in-app chat, a memory
   system, a skills editor and a Claude settings viewer together come to about
   10k lines. That duplicates the tool it drives.
4. **Each feature carried a fixed process cost.** Every landing needed a plan
   doc, a release note, a settings migration, a features-table entry, an import
   allowlist entry and a design-lint rule. That process was meant to contain
   the bloat, and it became bloat itself.
5. **Agents produced work faster than it was validated.** At 32 commits a day,
   features got built faster than anyone could find out whether they were
   needed. Every one of them is now permanent surface area to maintain.
6. **The web UI never stopped needing polish.** Every config knob needed UI,
   every UI needed consistency work, and that produced the UX audit, which
   produced more plans.

## 4. Principles for dev-hub (proposals)

- **P1. Opinionated first, general later.** Support only your actual stack
  (my guess: Linear + GitHub + Claude Code), hard-coded. Generalize an axis
  only when a second real use shows up.
- **P2. Code over config.** Workflows are small TypeScript (or shell) files,
  not a YAML DSL. Config keeps only the values that really differ: repo path,
  base branch, setup command, tokens.
- **P3. Don't rebuild Claude Code.** dev-hub launches and observes `claude`
  sessions. Chat, memory, skills and settings all stay in Claude Code itself.
- **P4. The tracker is the source of truth.** Read from it first. Write back
  only through explicit, narrow verbs (move state, comment), with no outbox and
  no conflict merging.
- **P5. A hard size budget.** For example: core ≤ 8k lines, web ≤ 8k lines,
  checked in CI. Going over the budget means something gets deleted or the
  budget gets a written raise.
- **P6. A non-goals list that is as visible as the goals.** A feature gets in
  only after you've felt its absence three times in real use.
- **P7. Lightweight process.** One `plan.md`, one short glossary, and ADRs only
  for decisions that are truly hard to reverse. No per-feature plan docs, no
  release-note or migration machinery until there are users other than you.

## 5. Candidate scope

**v0: the loop, nothing else**
- Sync assigned tickets from Linear (read-only) and show them on a board.
- One click on a ticket creates a worktree, runs the setup script and assigns a
  port.
- Start a Claude Code run in the worktree as a detached process that survives a
  server restart, with its log tailed.
- Link the PR by branch name and show its CI, review and merge state from `gh`.
- A ticket is done when its PR merges. The worktree is then cleaned up, safely.

**v1: candidates, pick only the ones you actually missed**
- Multi-step workflows (plan → build → review), written as code
- Unattended or overnight queue with an allowance or usage-limit pause
- Answering a held run's questions from the UI
- Several repos at once
- Fix-on-red-CI follow-up
- Notifications

**Not planned (each needs a strong argument to get in)**
- In-app assistant chat, memory, skills editor, Claude settings page
- A theme editor, design-system linter, or features on/off system
- Jira, GitLab or files connections; Codex runner
- Two-way field sync with conflicts
- npm self-update, release notes and settings migrations
- A Settings UI. Config is a file you edit.

## 6. Architecture sketch (to discuss)

```mermaid
flowchart TB
  subgraph core [dev-hub core]
    store[(SQLite)]
    sync[Linear pull + gh PR poll]
    ws[Workspaces: git worktree + setup]
    runs[Runs: detached claude processes + logs]
    flows[Workflows as code]
  end
  cli[CLI] --> core
  web[Web board: small, read-mostly] --> core
  skill[Claude skill: lets an agent drive dev-hub] --> cli
```

Things to keep from guild:
- Node 24 with type stripping, `node:sqlite`, no native dependencies
- Detached runs that outlive the server
- `runBackground`-style process control: timeouts, process groups, a
  concurrency cap
- "done means the checks say so, not that the process exited 0"

Open question: should the UI be web, TUI, or CLI plus a skill?

## 7. Open questions (yours to answer)

1. **Who is this for?** Just you, your team (a team's review flow?), or
   something to distribute? This decides how much generality is justified.
2. **What do you actually use in guild today, every week?** Which pages,
   actions and workflows? That is the real v0.
3. **Stack:** Linear + GitHub + Claude Code only?
4. **Unattended runs:** core, or later?
5. **UI:** a web board like guild's, or something leaner?
6. **Approach:** a clean rewrite with a fresh repo, or extract and trim guild's
   core (engine, runner, workspace, jobs) and leave the rest behind?
7. **How to keep the agent from regrowing the bloat:** size budget, non-goals
   in CLAUDE.md, review before each feature? Which of these do you want
   enforced?
