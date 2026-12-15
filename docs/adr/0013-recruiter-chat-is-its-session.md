---
status: accepted for T-54, 2026-12-14 (decided by the building agent; for the person to confirm)
---

# The chat with the recruiter is its one session, focused by a pinned candidate

T-54 replaces T-49's comment thread on a candidate with a live chat with the
recruiter (`docs/specs/hiring-discuss.md`). Two choices are hard to reverse:
where that chat lives, and how it knows what it is about.

## Decision

1. **The chat is the recruiter's one long-lived session** (ADR 0011), opened
   in a pane with the ordinary session view. The person's messages are
   ordinary user turns in it. There is no fork per candidate.
2. **What it is about is a pinned context chip** of a new kind, `candidate`
   (ADR 0008's pins): the candidate it was opened from, named with its
   revision, or "All candidates". The pins live in the browser. The server's
   provider sends the candidate once, then only what moved since the revision
   that chat last got (`hiring_context_sent`).
3. **A revision carries a note** (`hiring.update`'s required `note`), the
   candidate's own short record of what changed and why. The comment and
   reply verbs go; their entries stay read-only.

## Why

- One session keeps everything the recruiter learnt (declines, the person's
  taste) in one context, keeps briefs and requesters' messages reaching the
  conversation the person reads, and starts nothing for an agent. A fork per
  candidate would split that, and each fork is a profile session the person
  would have to start.
- A pin reuses the composer every chat has: the person sees and can drop
  what goes, the transcript stays Claude Code's own (P1), and no message
  format or verb is added to sessions.
- The chat moves on and compacts; the note keeps why a revision happened
  with the candidate.

## Consequences

- One chat holds every candidate. The pin and the dev-hub block in each
  message tell the recruiter which one "it" is; a candidate pinned to a chat
  goes with every message until the person drops it.
- Pins are per browser: another browser opens the chat with none until the
  person picks Chat with recruiter there.
- Every `hiring.update` caller must give a note.
- Recruiter sessions started before T-54 learn the new brief at the next
  start-up (their profile is renewed then).
