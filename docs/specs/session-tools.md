# Project sessions' tool switches (spec)

T-47. Builds on tool switches (P4 as amended, tickets spec 9.2,
`core/agent-tools.ts`), bound verbs (`agent-teams.md`) and pages (`pages.md`).

## 1. The ask

A ticket session couldn't write a page for its plan: a project session's
dev-hub tools were a fixed set (the read verbs kept to a project, opening a
view, and its ticket's bound tools). The person wants to choose them in
Settings, as they do for the lead and the roles.

## 2. The words

- **Project session**: a top-level dev-hub session in a project that runs with
  no profile and no role: one the person starts, one the lead starts, a
  ticket's session. Its subagents share its tools.
- **Project sessions** (the agent): the one switchable dev-hub agent that
  stands for every project session. One set of switches for all of them; no
  per-project override (left for later, when it is missed).

## 3. Where its switches live

- The sessions feature's manifest offers the agent through `agents`: key
  `project-sessions` (no colon: a role's key always has one, `<plugin>:<agent>` or
  `<plugin>:<agent>@<projectId>` for a personal library's role, so no
  library agent file takes it; a role naming it anyway gets no switches), title
  "Project sessions", no make-up page (its prompt is Claude Code's own; the
  tools are listed by each session's own make-up).
- Settings → Agents lists it with the lead and the roles; the same per-feature
  Read and Write switches, the same "Reset to defaults". Off applies at once
  (`ctx.call` refuses), on from the session's next turn (its `devhub` server
  is rebuilt between turns, as for the lead); a stopped session gets the new
  set when it resumes. The page says so.

## 4. Defaults

`AgentRef` gains `writes`: the features whose write switch is on by default
for an agent whose defaults are "read". Project sessions: `defaults: "read"`,
`writes: ["pages", "settings"]`. So by default a project session gets:

- every read verb kept to a project (today's set), and `hub.openView`;
- pages write: `pages.create`, `pages.update`, `pages.link`, `pages.linkChat`
  (`pages.delete` is approve, never offered);
- settings write: `settings.propose`, `settings.reviseProposal`,
  `settings.withdrawProposal`, which change nothing until the person approves
  (T-58, `setting-proposals.md`);
- its ticket's bound tools when it is on a ticket (outside the switches).

Everything else is off until the person turns it on. Only differences from
the defaults are stored (`hub_agent_tools`), so a changed default reaches
everyone who hasn't switched it.

## 5. What no switch changes

- Approve and `agents: false` verbs are never offered (`offeredVerbs`, and
  `ctx.call` refuses them for an agent caller).
- Only verbs kept to projects are offered ("read" defaults), and every call is
  kept to the session's own project (`scopedCall`): a project must be its own,
  a session must be in it, lists are cut to it, `beyond` refuses `~/.claude`
  and the common library.
- Calls run as `caller: "agent"` with the session's id, so verb guards hold:
  `sessions.send` / `stop` refuse sessions in a looser mode (ADR 0002), agents
  can't widen agent fields, a page links only to the session's own chat.
- Bound verbs replace that verb's general tool and stay outside the switches:
  a ticket session's `tickets.get`, `setFields` and `comment` stay tied to its
  own ticket even when tickets write is switched on.
- Sessions with a profile (the lead) or a role keep their own switches.
- A profile's or role's `upFront` list (T-99) changes only when a tool loads
  (in full at the start, or through tool search): it never offers a verb the
  switches, a ceiling or the scope leave out.

## 6. Telling the session what is off

The `devhub` server's instructions for a project session end with the
switched-off groups (e.g. "Switched off for this session: tickets write,
sessions write.") and where they are turned on (Settings → Agents → Project
sessions), asking the session to tell the person rather than work around it.
A refused call says the same (`switchRefusal`).

## 7. A ticket session's page links to its ticket

`pages.create`'s `ticketId` becomes nullable: left out, a page written by a
session that is linked to exactly one ticket of the project links to that
ticket (looked up through `tickets.list`, best-effort); `null` links none. The
page links to the writing session (or its room) as before.

## 8. Tests

- core: defaults with `writes` (offered, on, refusal, item, set back to
  default deletes the row).
- sessions: a project session's tool set per setting: default set (reads,
  openView, pages write, nothing else), a write switched on, a read switched
  off, bound ticket verbs stay bound and outside the switches, never approve
  or `agents: false` verbs, scope kept to its own project; the instructions
  list what is off; the agent is listed by `hub.agents`.
- pages: `pages.create` links a ticket session's page to its ticket; `null`
  links none; two tickets link none.
- web: the Agents page shows the defaults line for an agent with `writes` and
  marks only differences.
