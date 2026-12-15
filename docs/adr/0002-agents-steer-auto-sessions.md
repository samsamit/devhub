---
status: proposed 2026-12-01 (T-2), for the owner to review
---

# Agents may start sessions in auto and steer the auto sessions they started

D17 kept agents to sessions in default or plan mode: an agent started sessions
only in those modes, and a session in any looser mode took messages and stops
from the user alone. The person wants delegated work to run in auto mode,
without approving each tool call, and still wants the lead to steer it. This
is hard to reverse because the lead, tickets and rooms come to rely on it, and
because it changes a safety promise D17 and CLAUDE.md (P4) make.

## Decision

1. New sessions start in a mode the person sets in dev-hub's Settings:
   default, plan or auto (`sessions.setStartMode`, an approve verb). Sessions
   that agents start follow it. An agent still can't name a mode looser than
   default or plan, and can't change the setting.
2. An agent may message and stop a session in **auto** when it started that
   session (`startedBy`), when it is a recorded successor of the session that
   did (a later lead chat, `sessions.setPredecessor`), or when it delivers for
   the room the session is a member of (a steer key the rooms feature holds on
   the server and never shows an agent).
3. acceptEdits, dontAsk and bypassPermissions stay the user's alone in every
   case, as before.

## Why auto only

Auto still runs every call past Claude Code's classifier and asks the person
when it is unsure. The other loose modes have no such check, so an agent
steering a session in one of them would act with the person's full power.

## Consequences

- A prompt injected into the lead can now drive the auto sessions the lead
  started. Claude Code's classifier is then the limit, not dev-hub, and the
  classifier is only as good as the person's `autoMode` notes.
- The setting starts at `default`, so nothing loosens until the person
  chooses auto.
- To reverse it, drop the exceptions in the sessions host's steering check;
  stored steer keys and successor links are then unused.
