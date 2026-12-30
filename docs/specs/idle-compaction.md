# Idle compaction (T-100)

Sessions run on Claude Code's one-hour prompt cache. A session that sits idle
past the hour pays to write its whole context again on its next turn, and a
long one often auto-compacts right after and writes the result as well.
Compacting it while the cache is still warm avoids both.

## Why not Claude Code's own

Claude Code's `idleCompaction` only runs in the interactive terminal, the VS
Code chat panel and the desktop app's Code tab. Agent SDK sessions (all of
dev-hub's) don't qualify. Its idle time is also fixed (about an hour) and its
threshold has a floor of 100k (`CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS`). So the
host sends `/compact` itself.

## Which sessions, and when

- **A dev-hub agent's session only**: a top-level session with a profile (the
  lead, a room lead, the recruiter) or a role (a room member). Ordinary
  sessions are left alone. Removed members and closed rooms have no live
  process, so they are skipped already. If a person-facing "start as a role"
  is ever added, those sessions compact too.
- **Due**: live, `idle` after a turn that worked, idle for `idleMinutes`
  (default 50, 5–55), with at least `minTokens` in context after its last turn
  (default 120k, 50k–1M), and not yet idle for an hour.
- **Never**: mid-turn; while it waits for the person (a permission or a
  question); while a subagent or a relay runs; twice in one idle stretch.

## How

The host's compactor (`features/sessions/idle-compaction.ts`) arms a timer when
a session's turn ends, and clears it when the next turn begins or the process
ends. When it fires, the host sends `/compact` ahead of anything queued and
holds later messages until the compaction ends. The compaction's turn is
recognised by Claude Code's own `compacting` status (or its `compact_result`),
in the process it was sent to; a turn Claude Code starts by itself first is
shown as usual. Interrupting a message held behind it drops that message and
lets the compaction finish; one running over 10 minutes is interrupted; a
restart waits for it to end. Its turn is no turn of the
session's: the status stays `idle`, so no wake, trigger, unread mark or room
delivery fires, and its result item is dropped. Claude Code's compact notice
in the chat is reworded to "Compacted after 50 minutes idle, before the prompt
cache expired: 182k tokens became a 14k summary." A failure is noted in the chat, and the
session goes on with its whole context.

## Setting

Settings → Compaction (`sessions.idleCompaction`, `sessions.setIdleCompaction`,
the user's alone): on (the default), idle minutes and minimum tokens. A change
applies at once to sessions idle now.
