---
status: accepted for T-49, 2026-12-11 (decided by the building agent; for the person to confirm)
---

# The recruiter: one session dev-hub starts, with a tool ceiling

T-49 adds a built-in recruiter agent that drafts hiring candidates from a
brief and answers the person in a candidate's thread
(`docs/specs/hiring-discuss.md`).

## Decision

1. **One recruiter session that lives on.** dev-hub starts it when the
   hiring feature starts, in its own folder (`$DEV_HUB_HOME/recruiter`, a
   hidden project). The person can also start it, from Hirings or with their
   first comment. It is never started by an agent's call:
   `sessions.startWithProfile` stays the person's alone. An agent's brief
   (`hiring.request`) only stores a row and sends a message to the session
   that already runs.
2. **A tool ceiling on profile sessions.** `SessionProfile.tools` and
   `AgentRef.only` name the only verbs an agent's session can be offered.
   Core applies the ceiling when it offers tools, when `ctx.call` checks a
   switch, and in Settings → Agents. Switches can narrow it, never widen it.
   The recruiter's ceiling has no approve or user-only verbs, no file or
   library writes and no session verbs.
3. **A candidate's thread names its author from the call, never from the
   input.** The person's comment is an `agents: false` verb. A reply or a
   message is refused to any session but the recruiter's or the requester's.

## Why

- One recruiter per candidate would need an agent's call to start sessions
  with the person's authority, which no permission check should allow.
- A profile session's tools come from its agent's switches, and those
  default to on. A recruiter that only switches keep narrow would get every
  write verb the moment the person turned one on, or when a new feature
  ships. The ceiling keeps it narrow in code.

## Consequences

- One chat holds every candidate's discussion. Each message names its
  candidate. The SDK's compaction keeps it going; a new recruiter session
  (delete it, start again) starts clean.
- `hiring_requests`, `hiring_thread`, `hiring_revisions` and `hiring_state`
  are new tables, and the thread's authors are stored for good.
- Taking the ceiling away later would widen every profile that names one.
  Keep `tools` on any profile meant to stay narrow.
