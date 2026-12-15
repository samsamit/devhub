---
status: accepted for T-58, 2026-12-14 (decided by the building agent; for the person to confirm)
---

# Setting proposals: proposable verbs and a hash-pinned approval

T-58 lets an agent propose a change to a setting only the person may make
(`docs/specs/setting-proposals.md`). Two choices are hard to reverse: where
the list of proposable settings lives, and what an approval pins.

## Decision

1. **A verb declares itself proposable** (`Verb.proposable` in core), with a
   `setting` key and a read-only `describe` that gives the current and
   proposed value per field. The `settings` feature applies a proposal by
   calling the stored verbs, as the person, from its approve verb. No list
   of settings lives in the settings feature, and no feature names another.
   An architecture test pins the full list of proposable verbs.
2. **The approval pins a hash of what was shown**: the proposal's id,
   revision, exact calls, and every described field with its current value
   and, for a command, its file's fingerprint. Approve re-describes and
   refuses on any difference. The same shape as triggers' `setOn {hash}`
   (ADR 0014): the person approves a hash the UI showed, and core's
   `canonicalJson` and `sha256` make it.
3. **Approve applies in order and stops at the first failure,** with a
   result per call and no retry.

## Alternatives considered

- **A central allowlist in the settings feature.** It would name other
  features' verbs (against D8) and keep `describe` away from the code that
  knows the setting.
- **Proposals as a generic "approve this verb call" without describe.** The
  person would read raw JSON and no current value; "changed since" couldn't
  be told from "revised".
- **Pin only the revision.** A current value or a command's file changed
  after the proposal would pass unseen.
- **Run every call, then report.** Later calls may build on earlier ones; a
  failure halfway would leave more changed than the person can reason about.

## Consequences

- Adding a proposable verb means writing its `describe` and updating the
  architecture test.
- `describe` runs at propose, revise and approve; it must only read.
- `settings` write is on by default for project sessions, so any project
  session can put a card in front of the person; the 5-waiting limit per
  session keeps that bounded.
