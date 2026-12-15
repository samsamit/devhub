# Start mode from settings; agents keep steering their auto sessions (spec)

**Status:** decided 2026-12-01 (T-2): the person answered the five open
questions in chat (ticket T-2's notes). ADR:
`docs/adr/0002-agents-steer-auto-sessions.md`.

The person doesn't want to approve every tool call in sessions the lead
starts, so those sessions should run in auto mode. They still want the lead to
steer them: send follow-ups and corrections, go on to the next step, stop them.
Until now those two wants excluded each other: every session started in
`default` (or plan when asked), and an agent could message and stop only
sessions in default or plan.

## 1. Start mode (one global dev-hub setting)

- The sessions feature keeps one setting, **start mode**: `default` (the
  default), `plan` or `auto`, in its own SQLite table (`sessions_settings`).
  Other modes can't be chosen.
- Verbs:
  - `sessions.startMode` (read, scope free): `{ mode, claudeDefault }`.
    `claudeDefault` is `permissions.defaultMode` from the `settings.json` in
    the default provider's config folder, or null. Settings shows it; dev-hub
    **never applies it**.
  - `sessions.setStartMode({ mode })` (risk approve, as
    `sessions.setPermissionMode`): the user's alone, core refuses agents.
    Emits `sessions.startMode`.
- It applies to a new session started **without** a mode. Precedence: an
  explicit `permissionMode`, then `DEV_HUB_PERMISSION_MODE` (dev and trial
  runs), then the setting.
  - `sessions.start` from any caller, agents included, and so `tickets.start`
    and the lead's delegates. Its input still takes only `default` or `plan`:
    an agent can't ask for auto. It gets auto only when the person chose auto
    as the start mode.
  - `rooms.approve` no longer forces `default`: members start in the start
    mode.
  - Not: profile sessions (the lead's chat has no editing tools and stays
    `default`), adopted forks (stay `default`), schedules (each schedule
    carries its own mode, D19).
- The New session view's mode picker starts at the start mode. A pick there
  applies to that one session.
- Where auto mode is unavailable to the account, Claude Code starts in
  `default`. The mode the session reports is what dev-hub stores and shows, as
  before.

## 2. Who may steer a session in auto

An agent's `sessions.send` and `sessions.stop` keep the rule "default or plan
only", with two exceptions that also allow **auto**. In both, every session in
the chain (the subagent and its parents) must be in default, plan or auto.
acceptEdits, dontAsk and bypassPermissions stay the user's alone, always.

- **(a) The starter and its successors.** The calling session (`ctx.session`)
  is the top session's `startedBy`, or follows it in a chain of successor
  links. `sessions.setPredecessor({ id, predecessor })` (write,
  `agents: false`) records a link. The lead records one whenever it starts a
  new chat that continues an earlier one, so a new lead chat keeps steering
  the work earlier chats started. The sessions feature never names the lead.
- **(b) A room's deliveries.** `sessions.start` takes `steerKey` (user-only,
  like `boundVerbs`). The key is stored on the session and never shown in an
  output or an event. `sessions.send` and `sessions.stop` take an optional
  `steerKey`, and a matching key allows auto. Rooms makes one key per room,
  starts its members with it, and passes it when it delivers a message or
  stops a member. Agents never see the key: it stays in rooms' server code,
  like the member keys `rooms.post` is bound with. So messages posted in the
  room reach members in auto, the lead's included. A direct `sessions_send`
  from any other agent is refused as before.
- `sessions.interrupt` is unchanged: it has no mode check.
- A schedule's runs record the session that made the schedule as their
  `startedBy` (D19). A run the person put in auto, through the schedule's own
  mode, is then steerable by that session and its successors, like any
  session it started. The schedule itself still takes changes from the
  person only.

## 3. Settings

A **Permissions** page in Settings (General group, from the sessions feature)
holds one choice: default, plan or auto, each with a line on what it means.
Under it:

- "Claude Code's own default: X (dev-hub doesn't use it)", when one is set.
- With auto chosen: "Auto mode's classifier reads the `autoMode` notes in your
  Claude settings. Keep notes about one repo in that repo's
  `.claude/settings.local.json`."

The page follows the `sessions.startMode` event.

## 4. Outside dev-hub (for the person)

The `autoMode.environment` notes in `~/.claude/settings.json` describe the
acme repo, so auto mode anywhere else judges calls against acme's context.
Move them into acme's `.claude/settings.local.json`. dev-hub never writes
Claude's settings (P1).
