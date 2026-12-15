---
status: accepted 2026-12-14 (T-55), approved by the person
---

# Triggers: conditions evaluated on the server and a pinned approval

Triggers (`docs/specs/triggers.md`) act on items by themselves: stop a done
ticket's sessions, archive them, comment, and later move a ticket, start a job
or remove a workspace. Two earlier rules don't fit that:

- P8 says conditions are "evaluated in the browser". A trigger has no browser;
  it must decide on the server whether an item matches.
- Feature hooks call verbs as caller `user` (`core/context.ts`), which passes
  `approve` risk and `agents: false`. A trigger therefore acts with the
  person's rights, while an agent can write the trigger's conditions and can
  change what they mean (`hub.customise` can rename states and move them
  between categories).

Both are hard to reverse: stored triggers take the condition shape and the
approval, and later features will build on them.

## Decision

1. **Conditions are also evaluated on the server.** `core/client/when.ts` is
   pure (it imports only `customisation.ts` and `layout.ts`), so it moves to
   `core/when.ts`, and the client re-exports it. One module, not a copy. The
   rule language is unchanged: `{ on, is | not | empty }` over a declared
   subject, all of a list must hold, no expressions and no time operators.
   Time is a trigger's separate `held for`. This amends P8's "evaluated in the
   browser" to "in the browser and by triggers on the server".
2. **A trigger runs only while it equals what the person approved.** The
   approval pins two hashes:
   - `definitionHash`: name, kind, scope, the all-projects opt-in, conditions, held
     for, every action with its options (a job's permission mode, removal's
     options) and each script's fingerprint.
   - `meaningHash`, per project: what the conditions mean there (each used
     subject's allowed values, the state-to-category map, the definitions of
     the fields named). `setOn` also takes `meaningsHash` over the whole map
     it was shown. Only `setOn` sets the baseline: a person's edit of the
     trigger keeps it, and if what the conditions mean now differs the trigger
     pauses ("what its conditions mean changed"), so a harmless edit never
     approves an agent's `hub.customise` change.
3. **Checked every time it fires,** and before every action, including a
   pending retry. If either hash differs, the run records `changed`, nothing
   acts, the trigger pauses and the person gets a notice. Switching off,
   pausing or deleting cancels pending work.
4. **Switching on takes the hash the UI showed** (`triggers.setOn {on: true,
hash}`) and refuses if the trigger changed since. Only the person may
   switch on. Agents create triggers (always off) and edit only triggers that
   are off, so there is no "on but edited by an agent" state. Agents may
   switch one off. An agent can't set a looser permission mode on a job; if
   it edits such an action, the mode goes back to `default`. The approved
   definition is stored as JSON, so switching on shows a diff and who made each
   change.
5. **Verbs check scope themselves.** Every triggers verb refuses `projectId:
null` to an agent, and every id-based verb checks the stored trigger's
   project. In-session scoping alone doesn't cover the `devhub` CLI or MCP.
6. **All-projects scope and "yours" actions are the person's.** An
   all-projects trigger holds `yours` actions only with an explicit opt-in the
   person ticks, pinned in the approval; a project added later is `changed`
   for any action that isn't `safe` (it pauses with a notice naming the
   project) until the person switches it on again; `safe` actions go on.

## Alternatives considered

- **Evaluate conditions in a second, server-only module.** Two copies of one
  rule language drift, and a trigger would not match what the board shows.
  Moving the pure module is smaller and keeps one test suite.
- **Pin only the definition.** Cheap, but an agent could change a project's
  states or categories and turn "done, then archive" against tickets still in
  progress, with no change to the approved trigger.
- **Let a trigger act with the agent's rights** (`ctx.as("agent")`). Safe, but
  it could do none of the actions worth having (stop, archive, move, remove),
  as those need the person's rights on some verbs.
- **Let agents edit an `on` trigger and approve again later.** It leaves a
  window where an unapproved definition runs. Editing only while `off` closes
  it.
- **Trip a trigger on a busy burst.** Pacing (20 runs an hour per trigger, 100
  actions in total) queues instead; pausing is only for loops and repeated
  failures.
- **Make triggers a customisation in core's generic form.** It bends P8: a
  customisation shapes a feature's data and views, it doesn't act.

## Consequences

- A trigger's comments are posted from the triggers feature's own context and
  signed "Trigger: <name>"; they are never posted as the person.
- Loop control uses a short-lived cause table (`triggers_causes`), not a field
  on the item, so an echo is recognised by the item's next settled evaluation.

- Triggers declare their subjects in core's `SubjectDeclaration` shape, so
  `checkWhen` validates them, and a gone name fails the condition as on the
  board.
- A person changing a project's states sees triggers pause until they OK them
  again. That is the intended cost.
- Anything that can write a trigger's text (titles, fields) can reach a
  comment, a notice or a looser-mode job's prompt. The editor warns on
  agent-writable placeholders in a looser-mode job; text never reaches a
  script's arguments.
- Not done: a script's imports are not pinned, only its executable and
  arguments (the editor says so).
