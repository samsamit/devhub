# Agent teams (D10): spec

**Status:** decided 2026-11-24. The person answered the eight open questions
(section 11), the spike settled the four left open (section 8, "Spike
results"). Slice 1 is built (2026-11-24, `features/rooms`); its deviations
from this text are listed under "Slice 1 as built" in section 8. D10 on the
board carries the decided wording. Board item:
layer 4, "agent teams" (`docs/plan.html`, D10). Grounded in
`@anthropic-ai/claude-agent-sdk` 0.3.325 (`sdk.d.ts`), Claude Code 2.1.325,
the Claude Code docs read on 2026-11-24 (agent-teams, sub-agents,
agent-sdk/subagents, cross-session-messaging, permission-modes), and dev-hub's
`main`.

## In short

A team is a set of **roles** hired into the library. Each role is an agent
`.md` file. A **room** is a team of agents on one goal in one project: it is
opened with **members** from the roster, and dev-hub starts one Agent SDK
session per member. The lead proposes rooms, and the person's OK starts them. The lead
joins each room it proposes as a member. Members aren't sent the whole log;
each gets only what is addressed to it. Every message is addressed (`to: <member>`, `to: all` or `to: user`), and dev-hub
delivers it as a new turn in each recipient's session. The full log is stored
in SQLite and pushed to the UI one message at a time.

Each role chooses how its prompt is used (`systemPrompt: replace | append` in
its file). dev-hub sets no budgets or spending limits. A room follows only
Claude's own usage limit, and the loop guard pauses a room that runs too long
without the person.

Where the code goes:

- **`features/rooms`**, a new folder, holds the rooms themselves.
- **`features/sessions`** gains two generic inputs that name no feature (a
  role to start a session as, and verbs bound into a session's own tools) and
  `sessions.bind` for a running session (5.4, 5.5).
- **`features/lead`** and **`core/`** don't change.

Claude Code's own agent teams aren't used, because they don't spawn in SDK
sessions (section 4).

## 1. The problem and scenarios

A crew of narrower agents (a planner, a builder, a reviewer, each with its own
prompt, tools, model and context) does work one session does badly: a single
reviewer "gravitates toward one type of issue". Today the person hand-starts
sessions and copies results between them. That is the copy-paste dev-hub
exists to remove.

1. **Parallel review.** The person asks the lead for a review of the diff
   against main. The lead proposes a room with a security reviewer, a test
   reviewer and a spec reviewer, and the person OKs it. The lead posts the
   task `to: all`. Each reviewer posts its findings `to: lead`, and the lead
   reports `to: user`. The person reads one log.
2. **Plan, build, review.** The planner posts its plan `to: builder`. The
   builder posts its work `to: reviewer`. The reviewer sends findings back `to:
   builder` until it is satisfied, then reports `to: user`. The person can step
   into any member's session, for example to answer a permission prompt.
3. **A missing role** (slice 2). The lead sees that no role writes migrations
   and proposes `migration-writer`. The person reads the draft and hires it,
   and the lead adds it to the room.

## 2. The domain

| Term | Meaning | Where it lives |
| --- | --- | --- |
| **Role** | A kind of member: a prompt, how that prompt is used (`systemPrompt: replace \| append`), tools, a model and an effort. | An agent `.md` file in the library (`$DEV_HUB_HOME/library/agents/`) |
| **Roster** | Every role that can join a room. | The library's agents (`harness.pluginFiles`), plus open hire proposals |
| **Hire** | Putting a role on the roster. The person writes the file directly, or approves the lead's hire proposal. | A library file written through `harness.create` |
| **Hire proposal** | A role the lead drafted that the person hasn't decided on (slice 2). | `rooms_hires`; no file until hired |
| **Room proposal** | A room the lead drafted (project, goal, members) that the person hasn't decided on. No session runs until the person's OK. | `rooms_rooms` with status `proposed` |
| **Room** | A team of agents on one goal in one project: the goal, members and a log. | `rooms_rooms` |
| **Member** | One role working in one room under a name unique in it (`builder`, `reviewer-2`), or the lead under the name `lead`. | `rooms_members` plus one dev-hub session (the lead's own session for `lead`) |
| **Message** | Text from a member or the person, addressed to one member, to all or to the user. Never the person's consent. | `rooms_messages`; reaches each recipient as a turn (`sessions.send`) |
| **Loop guard** | A room pauses after N messages delivered with no message from the person. | The rooms setting `pauseAfter` (default 40, 0 = never) |

"The lead" is D11's cross-project agent. In a room it is a member like any
other, with the fixed name `lead`.

## 3. Why addressed delivery

- **Sessions work in turns.** A session acts only when it gets a message, and
  between turns it uses nothing. A delivered turn is the natural way to wake a
  member. A member polling the room would spend a turn on every check, even
  when nothing is new, and re-read what it had already seen.
- **Reading everything grows quadratically.** With N members each reading
  every message, one message costs N turns, and each turn's context grows with
  the log. Usage and cross-talk (members answering messages not meant for them)
  rise with N² as the room gets busy. Addressed delivery costs one turn per
  recipient, and a member's context holds only what was sent to it.
- **`to: all` is for the few messages everyone needs.** Each one costs a turn
  per member, and member prompts say so. A member that needs something it
  wasn't sent can look it up with `rooms.messages`.

## 4. Claude Code's own agent teams, compared

What Claude Code offers today (agent-teams docs; experimental, switched on with
`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`):

- a team lead, which is the main session;
- teammates, each a separate Claude Code instance;
- a mailbox (`~/.claude/teams/<team>/inboxes/`);
- a shared task list (`~/.claude/tasks/<team>/`);
- the hooks `TeammateIdle`, `TaskCreated` and `TaskCompleted`.

Three limits decide against using them:

- **No SDK.** "In non-interactive mode with the `-p` flag, including Agent SDK
  sessions, Claude doesn't spawn teammates." `sdk.d.ts` has no team or mailbox
  option.
- **No resume, no team file.** In-process teammates can't be resumed, a team
  can't be defined ahead of time ("`.claude/teams/teams.json` … is not
  recognized"), and the config is removed when the session ends.
- **Permissions.** "A new teammate starts with the lead's mode, including
  `bypassPermissions`." A teammate's mode can't be set at spawn.

The SDK's nearest built-in is **cross-session messaging**, under which an idle
`-p` session takes another session's message as a turn. It needs
`crossSessionInbound: accept`, decides whether to hold a message by the two
sessions' permission modes, drops a held message after 5 minutes, and lets any
local session message any other.

| | R: dev-hub runs rooms | T: show Claude Code's teams | M: rooms over cross-session messaging |
| --- | --- | --- | --- |
| Runs under the SDK | yes | no | yes |
| P1 | roles are agent files and members are SDK sessions with their own transcripts; the room log is dev-hub's data | Claude Code's own, if it ran | as R; delivery is Claude Code's |
| Core size | none | none | none |
| Live updates | one event per message | nothing to show | only as messages land in sessions |
| Risk rules (D17) | every post is a scoped verb, and delivery is `sessions.send` with the poster as caller | the lead's mode, bypass included | Claude Code's, outside dev-hub's verbs |
| Runaway rooms | the loop guard and Claude's usage limit | Claude's usage limit | Claude's usage limit |

**Recommendation: R, with Claude Code's parts inside each member.** A member
loads the library like any session, so it can still run subagents and its own
`SendMessage`. A builder may spin up a reviewer subagent for a quick check, and
dev-hub already shows that as a subsession. Revisit T if teammates ever spawn
under the SDK. M is a possible transport later; adopting it wouldn't change
the room's verbs.

## 5. The design

### 5.1 Hiring

> **Superseded for slice 2 (2026-12-03, T-7).** Hiring is the `hiring` feature of its own:
> `docs/specs/hiring.md`. Candidates replace `rooms.proposeHire`, `rooms.hire`,
> `rooms.dropHire` and `rooms_hires` below. A candidate may ask for hooks, MCP servers
> and a permission mode (only the person grants them; Claude Code ignores them in library
> agents and rooms never pass them on). `rooms.roster` lists the agents of the library and
> of the project's personal library, plus waiting candidates, and a proposal's member may
> name a candidate, hired on the person's OK.

- **The roster.** `rooms.roster` reads the library's agents with
  `harness.pluginFiles` and `harness.read`, and lists open hire proposals
  beside them.
- **The person hires directly** by writing or copying a file into the library,
  as today (the harness view). No new verb is needed.
- **The lead proposes a hire** (slice 2). `rooms.proposeHire` (write) stores a
  draft: name, description, prompt, `systemPrompt` (replace or append), tools,
  model, effort, and why the role is missing. It writes no file. `rooms.hire`
  is an approve verb, so only the person can call it. It writes the file
  through `harness.create` as the person, then drops the proposal.
  `rooms.dropHire` (write) discards a draft.
- **Where `systemPrompt` shows**, defaulting to `replace` (5.4): in slice 1,
  `rooms.roster` and the members of a room proposal; in slice 2, the hire
  proposal view. The person sets it in a file by hand; the harness editor
  doesn't change.
- **Checks run at hire and again at join.** The join check is the one that
  counts, because files change and files the person writes never pass a
  proposal. A member is never looser than whoever added it:
  - **Mode.** A member's permission mode is never read from its file (5.4).
    Members start in default or plan, the only modes `sessions.start` takes
    from anyone. (Amended 2026-12-01, T-2: members start in the person's start
    mode, which may be auto, and the room's deliveries reach a member in auto;
    `docs/specs/start-mode.md`.) The person loosens a member live with
    `sessions.setPermissionMode` (approve), as for any session.
  - **Tools.** A hire proposal may list only Claude Code's built-in tools, from
    a fixed list in `rooms` (Read, Grep, Glob, Edit, Write, Bash, WebFetch,
    WebSearch, NotebookEdit, TodoWrite, Skill, Agent), and `mcp__devhub__*`.
    That is no more than any session the lead starts already has, and in
    default mode each of these tools still asks (in auto, when the person
    chose it as the start mode, Claude Code's classifier decides instead;
    `docs/specs/start-mode.md`). Hooks and MCP servers run
    without asking, so a proposal can't carry them and a room never passes a
    file's own.
  - **Model and effort.** Any value the person's `claude` offers
    (`sessions.commands`). Models are not ranked; the person approves each
    hire (decided, answer 4).
- **Agents writing library files.** Through the `devhub` CLI an agent can
  write library content today, so it can put a role on the roster without
  `rooms.hire`. This stays as it is (decided, answer 3); the join checks above
  keep such a role safe (section 10).

### 5.2 Rooms: proposal, OK and the lead

> Superseded by `room-members.md` (T-67): a room starts at once with its own
> lead (`rooms.create`), and its lead adds and removes members. Proposals
> from before wait for the person's Start or Decline.

- **Proposing.** `rooms.propose` (write, agents may call it) takes a project,
  a title, the goal (every member's brief) and the members (a role and a name
  each). It stores the room with status `proposed` and starts nothing. When
  the caller is an agent, the lead is added as member `lead`, and the call is
  refused while the lead has no session (a `devhub mcp` client is an agent
  too, so without the lead there is no one to add). The rooms
  sidebar section shows the proposal, and it opens in the room view as a
  proposal.
- **The person's OK.** `rooms.approve` is an approve verb, so agents can't
  approve their own proposals. It runs the join checks, starts each member
  with `sessions.start` in the room's project, binds the lead (below), sets
  the room `open` and sends the join briefs. `rooms.decline` (write,
  `agents: false`) drops a proposal.
- **The person's own rooms.** The room view's New room form (project, title,
  goal, members) calls `rooms.propose` and then `rooms.approve` in one click.
  The form remembers the last members per project (in the browser's
  localStorage), which stands in for a saved crew (decided, answer 7). The
  person may add `lead` as a member when the lead has a session. The person
  can't edit a proposal: they decline it and open their own.
- **One project per room** (decided, answer 6). Every member except the lead
  runs in the room's project. Work across projects goes through the lead,
  with one room per project.
- **The lead as a member** (decided, answer 5; superseded by
  `room-lead.md`: each room now gets a lead session of its own, and the main
  lead posts as `main-lead`). The lead's session lives in
  its own folder (D11), not in the room's project, and one lead session can
  sit in many rooms:
  - Rooms finds the lead's session with the existing `lead.visible` (its
    `lead.sessionId`), called as itself. With the lead off or not started,
    no room can name `lead`. Rooms declares `requires: ["projects",
    "sessions"]`; `lead` is optional.
  - Rooms keeps one key for the lead, not one per room. On `rooms.approve`,
    and before each delivery to `lead`, it reads the lead's session and, when
    that session isn't the one bound, binds `rooms.post` into it with `bind: {
    from: <lead key> }` through `sessions.bind` (5.5). So a new lead session
    is picked up on the next message to it. The lead's model supplies `projectId`,
    `roomId`, `to` and `text`. Rooms checks that the key belongs to a member of
    that room, and the lead's scope verb (`lead.visible`) still limits it to
    the projects the person lets it see.
  - Messages `to: lead` arrive as turns in the lead's session, like any
    member's.
- **Joining.** A member's first prompt is a join brief that dev-hub writes
  itself, with no model call. It holds:
  - the room's title and goal;
  - each member's name and one-line role;
  - how to post, and that `to: all` costs a turn per member;
  - the last 5 messages, each cut to 300 characters.

  A member added later (slice 2) gets the same brief. The lead gets a short
  brief too, as a message in its session.

### 5.3 Delivery, the loop guard and Claude's usage limit

- **Posting.** `rooms.post` takes `to` (a member, `all` or `user`) and `text`.
  In a member's session it appears as a tool whose room and sender are filled
  in by dev-hub and hidden from the model (5.5), so a member posts only into
  its own room, as itself. The person posts from the room view as `user`. An
  agent that names no sender is refused, so no agent can post as the person.
- **Delivering.** For each recipient (the named member, or every member except
  the sender), `rooms.post` calls `sessions.send` with the poster as the
  caller. The text gets a one-line header, `[room "<title>" · from <sender> ·
  to <to>]`, and a closing reminder to answer with `rooms_post`. A message
  `to: user` starts no turn. Existing behaviour covers two cases:
  - **A busy member** reads the message within its running turn.
  - **A member the person loosened** refuses an agent's message, as
    `sessions.send` already does. Rooms marks that recipient **not
    delivered** on the message, and the room view shows it. In slice 1 the
    person passes it on by posting it themselves. A Release button comes with
    slice 2.
- **The loop guard** (decided, answer 8). A room pauses after `pauseAfter`
  messages delivered with no message from the person. Each delivered message
  counts once, however many members it reaches. `to: user` messages don't
  count, because they start no turn. Any message from the person resets the
  count.
  - **The setting.** `pauseAfter` is a setting of the rooms feature: default
    40, and 0 means never pause. dev-hub has no feature settings yet (the
    shell's Settings holds only the feature switches), and the guard doesn't
    need any. Rooms keeps the value in its own one-row table
    (`rooms_settings`, as `lead` keeps `lead_state`), reads it with
    `rooms.settings` (read) and sets it with `rooms.setPauseAfter` (write,
    `agents: false`). The room view's menu shows it. Core gains nothing.
  - **Paused.** New messages are stored and wait. The room view shows "Paused
    after N messages without you" with **Resume**. `rooms.resume` (write,
    `agents: false`) and any post from the person reset the count and deliver
    the waiting messages in order.
- **Claude's usage limit** (decided, answer 2). It is the only limit rooms
  follows; dev-hub sets no budget or spending limit of its own.
  - `sessions` already folds each `rate_limit_event` into the plan's limits
    (`sessions.account`: five-hour and weekly windows with their status and
    reset time) and shows a notice in the session that hit the limit.
  - Before each delivery, rooms reads `sessions.account`. When a window is
    `rejected` with a reset time ahead, the delivery **waits** instead of
    starting a turn that would fail. The message is stored with its recipients
    marked waiting, and the room view shows "Waiting for Claude's usage limit,
    resets at <time>".
  - At the reset time, rooms delivers the waiting messages in order, from a
    timer its `start` hook sets. On start-up it delivers any that are overdue.
    The loop guard's count is unchanged by the wait.
  - A turn already running when the limit is hit ends as the session shows
    today. The member resumes when the next message reaches it after the
    reset.
  - The wait is best effort (spike f). A message delivered while the limit
    holds ends at once as an error turn, but its text stays in the member's
    conversation, and the member's next turn after the reset answers it too.
    So a delivery that slips past the check (the limit hit just after it)
    loses nothing, and rooms doesn't track it.
  - With an API key or a cloud provider, `sessions.account` reports no plan
    limits. Rooms then never waits, and an API error shows in the member's
    session as it does today.
- **Closing.** `rooms.close` stops the members' and the room's own lead's
  sessions (never the main lead's) and archives them (T-96, `room-members.md` 2).
  Their transcripts and the room's log stay. Rooms unbinds nothing in the
  lead's session: a post to a closed room is refused.

### 5.4 Starting a member: the role, `systemPrompt`, model and effort

dev-hub reads the role's file and passes the role **inline** with
`sessions.start`'s new `role` input. It doesn't ask Claude Code to find the
role by name in the library (whether `agent: "dev-hub:<name>"` finds plugin
agents is unverified, and the design doesn't depend on it):

```ts
role: {
  name: "builder",                   // shown on the session
  prompt: "<the file's body>",
  systemPrompt: "replace" | "append", // from the file; default "replace"
  tools?: ["Read", "Edit", ...],
  disallowedTools?: [...],
}
```

The file's `model` and `effort` go in `sessions.start`'s existing `model` and
`effort` inputs. The role is stored on the session, so a resume launches it
the same way.

**`systemPrompt` in the role's file** (decided, answer 1) is a new frontmatter
field. Claude Code ignores unknown frontmatter fields, so the file still works
there as a subagent.

- **`replace` (the default)** is how Claude Code itself runs a subagent: the
  file's body is the whole system prompt. The host passes `agent: "room-<name>"`
  and `agents: { "room-<name>": { description, prompt, tools,
  disallowedTools, model, effort } }`. `sdk.d.ts`: "the agent's system prompt,
  tool restrictions, and model will be applied to the main conversation". The
  host passes no `systemPrompt` option. Three things follow:
  - When the role lists `tools`, the host adds `mcp__devhub__*`, so the member
    keeps its bound `rooms_post` and its project reads.
  - The `room-` prefix keeps the name apart from the library's own
    `dev-hub:<name>`.
  - The definition is also offered to the member's own Agent tool, which adds
    nothing the library doesn't already offer.
- **`append`** adds the role's prompt to Claude Code's own (`systemPrompt: {
  type: "preset", preset: "claude_code", append }`), the way profiles already
  append theirs (`host.ts`). The member keeps Claude Code's coding prompt. The
  role's `tools` and `disallowedTools` map onto the SDK's `tools` and
  `disallowedTools`, which narrow only the built-in tools.

(Amended 2026-12-17, T-99: a role that lists `tools` gets Claude Code's
`ToolSearch` with them on both paths, unless it disallows it, so dev-hub's
verbs load only when the member looks one up; those in the role's `upFront`
load in full, which `memberStart` sets to `rooms.post`, `rooms.messages` and
`pages.get`, and a role stored without it gets its bound verbs. Under
`append`, such a role runs on dev-hub's server alone (`strictMcpConfig`), as
replace's definition already filtered the project's, the user's and plugins'
MCP servers. One whose list names an outside server's tools keeps every
server, deferred: the tool name doesn't reliably give the server's registered
name. A role without `tools` is unchanged on both paths.)

On both paths a role is never mapped onto `allowedTools`, which would
pre-approve tools.

**A file's own permission mode, hooks and MCP servers.** The definition dev-hub
builds has no `permissionMode`, `hooks` or `mcpServers`, though
`AgentDefinition` takes the first and last. dev-hub always passes
`permissionMode` itself, and has to: the SDK's default without it varies
(`sdk.d.ts` says "'auto' where that is the default", the permission-modes page
says Manual). This matches Claude Code, which ignores the same three fields in
plugin agents (sub-agents docs: "These fields are ignored when loading agents
from a plugin"). The library is a plugin. `rooms.roster` shows them as
"ignored in rooms".

**Model and effort, on both paths.** The file's settings apply at start: rooms
passes the file's `model` and `effort` as the session's start values, and the
person's defaults apply where the file names none. Under `replace` the host
puts the same values in the definition too, so neither a configured default
subagent model nor `Options.model` can disagree with it. The definition's
`effort` alone does nothing on the main thread (spike b): the start value
(`Options.effort`) is the one that applies, so the host must always pass it.
`rooms.propose` takes no model override.

`sessions.configure` changes them live, as for any session: it calls
`setModel` and `applyFlagSettings({ effortLevel })`. Whether that holds under
`agent`, per `sdk.d.ts`:

- `setModel` is documented as "change the model used for subsequent
  responses", with no exception for a main-thread agent.
- `applyFlagSettings` lists `agent` as a flag setting of its own, apart from
  `model` and `effortLevel`.
- Nothing says whether the agent definition's `model` wins over a later
  `setModel`.

The spike confirmed it (check g): both reach the next request of a `replace`
member, and the role's prompt stays. `sessions.configure` needs no change for
role sessions, and no relaunch.

### 5.5 Bound verbs: how a member posts as itself

A normal session's in-session tools are its project's reads plus
`hub.openView` (`features/sessions/hub-tools.ts`). A member needs one write
tool that can't post into another room or as another member. `sessions` gains
a generic **bound verb**: a verb added to one session's `devhub` server with
some of its fields filled in by the host and removed from the tool's schema.

```ts
boundVerbs?: [{ verb: "rooms.post", bind: { projectId, roomId, from: "<member key>" } }]
```

- **At start**, as a `sessions.start` input, for members. `sessions.start`
  refuses `role` and `boundVerbs` from agent callers (as `sessions.send`
  refuses agents a loosened session), so an agent can't start a role session
  without the person's OK or give a session a write tool; rooms passes them
  from `rooms.approve`, the person's call.
- **On a running session**, with `sessions.bind { id, verb, bind }` (write,
  `agents: false`), for the lead. It replaces an earlier binding of the same
  verb and takes effect from the session's next turn. The host swaps the
  session's in-process `devhub` server live with `setMcpServers` (spike d):
  - at launch it adds `devhub` with `setMcpServers`, not with the
    `mcpServers` option, and hands the query its first message only after
    that call answers. A server passed in the option can't be replaced later.
  - a rebind removes the server and then adds the rebuilt one (two calls,
    between turns), because re-sending the same name is a no-op too.
  - if a later SDK breaks this, the fallback is to bind at the session's next
    launch. Check (d) joins the smoke test on each SDK bump.

How the host uses them:

- **The tool.** A bound verb replaces that verb's general tool in the
  session (the lead, a profile session, otherwise has `rooms_post` unbound
  too), and like every `devhub` tool it is pre-allowed (`allowedTools`), so a
  post asks nothing.
- **What can be bound.** Approve verbs and `agents: false` verbs never qualify.
  The verb's own scope still applies, so binding only narrows what it can do.
- **The member key** is a random value rooms makes per member, and once for
  the lead. It appears in no verb output and no event (`SessionSummary`,
  `sessions.*` and `rooms.*` events leave it out, and a test checks them), so
  no other session can post as a member.
- **Resume.** Bound verbs are stored with the session, so a resume keeps them.
  `sessions.setProfile` (which `lead.start` calls on every start) leaves them
  alone.

This is dev-hub's guarantee about its own tools, not a sandbox (D17): a session
that runs shell commands without asking could read the database.

## 6. Verbs

All verbs are in `features/rooms` unless marked otherwise. Verbs that take a
`roomId` also take `projectId` as their scope field, and rooms checks that the
two match, so no new kind of scope is needed in core.

| Verb | Risk | Scope | Agents | Slice | What it does |
| --- | --- | --- | --- | --- | --- |
| `rooms.roster` | read | `{ project: "projectId" }` | yes | 1 | The library's roles (name, description, `systemPrompt`, tools, model, effort, fields ignored in rooms) and open hire proposals. |
| `rooms.propose` | write | `{ project: "projectId" }` | yes | 1 | Stores a room proposal (title, goal, members); starts nothing. An agent's proposal adds the lead as `lead`. |
| `rooms.approve` | approve | `{ project: "projectId" }` | no (approve) | 1 | The person's OK: runs the join checks, starts the members, binds the lead and opens the room. |
| `rooms.decline` | write | `{ project: "projectId" }` | no (`agents: false`) | 1 | Drops a room proposal. |
| `rooms.list` | read | `{ project: "projectId" }` | yes | 1 | Rooms and proposals with their members and status (proposed, open, paused, closed). |
| `rooms.messages` | read | `{ project: "projectId" }` | yes | 1 | A room's log, paged (`after`, `limit`), with recipients not delivered or waiting. |
| `rooms.post` | write | `{ project: "projectId" }` | as a member only (bound) | 1 | Stores a message and delivers it, or holds it while the room is paused or the usage limit is hit. |
| `rooms.resume` | write | `{ project: "projectId" }` | no (`agents: false`) | 1 | Resets the loop guard's count and delivers the waiting messages. |
| `rooms.settings` | read | `"free"` | yes | 1 | The rooms settings: `pauseAfter`. |
| `rooms.setPauseAfter` | write | `"free"` | no (`agents: false`) | 1 | Sets `pauseAfter` (0 = never pause). |
| `rooms.close` | write, `whileClosing` | `{ project: "projectId" }` | yes | 1 | Stops and archives the members and the room's own lead (not the main lead) and closes the room. |
| `rooms.addMember` | write | `{ project: "projectId" }` | yes | 2 | Proposes one member for an open room (a member status `proposed \| joined`, added in slice 2). |
| `rooms.approveMember` | approve | `{ project: "projectId" }` | no (approve) | 2 | The person's OK: starts the proposed member with the join brief. |
| `rooms.release` | write | `{ project: "projectId" }` | no (`agents: false`) | 2 | Redelivers a not-delivered message as the person. |
| `rooms.proposeHire` | write | `"free"` | yes | 2 | Stores a drafted role after the hire checks; refuses a name already taken. |
| `rooms.hire` | approve | `"free"` | no (approve) | 2 | Writes the hire proposal as a library file (`harness.create`) and drops it. |
| `rooms.dropHire` | write | `"free"` | yes | 2 | Discards a hire proposal. |
| `sessions.start` (+`role`, `boundVerbs`) | write | unchanged | as today; `role` and `boundVerbs` refused to agents | 1 | Starts a session as a role, with bound verbs. |
| `sessions.bind` | write | `{ session: "id" }` | no (`agents: false`) | 1 | Binds a verb into a running session's tools. |

Every session in a project gets `rooms.list` and `rooms.messages` for its own
project, because `sessionToolVerbs` hands out project-scoped reads. The lead, a
profile session, gets every verb an agent may call. From slice 1 it can
propose rooms and post as `lead` in its rooms, and from slice 2 it can propose
hires and members. The manifest's description tells the lead what rooms are
for, that a room starts only on the person's OK, that hires need the person,
and why messages are addressed.

## 7. Events, storage, views

**Events** (each carries the changed item, D13):

- `rooms.upserted { room }`: the room's members and status, including
  proposals and the loop guard's count. Waiting for the usage limit isn't
  stored: the view derives it from messages with `waiting` recipients and the
  reset time `sessions.account` gives.
- `rooms.message { roomId, message }`: one message, sent again when its
  recipients' delivery changes (delivered, waiting, not delivered).
- `rooms.hireUpserted { hire }` and `rooms.hireRemoved { id }` (slice 2).

Member transcripts arrive through the existing `sessions.*` events.

**Storage**, owned by `rooms`:

- `rooms_rooms`: `id, project_id, title, goal, status (proposed | open | paused | closed), proposed_by (user | agent), since_person, created_at`
- `rooms_members`: `room_id, name, role, session_id, key, joined_at`
- `rooms_messages`: `id, room_id, seq, from_name, to_name, text, recipients (JSON: name → delivered | waiting | not delivered), created_at`
- `rooms_settings`: one row, `pause_after` (default 40)
- `rooms_lead`: one row, the lead's key and the session it is bound to
- `rooms_hires` (slice 2)

`sessions` gains one migration with `role` and `bound_verbs` columns.

**Views** (`features/rooms/ui`, shadcn only):

- **Rooms sidebar section.** Proposals and open rooms per project, with paused
  and waiting rooms marked, and New room.
- **Room view** (center):
  - a header with the title, goal and member chips that show live status from
    the session store and open the member's session on the right (the lead's
    chip opens the lead);
  - for a proposal: the goal and members (each role's description,
    `systemPrompt`, tools and model) with **OK** and **Decline**;
  - the log as a virtualised list, each message its own subscribed item, with
    recipients not delivered or waiting marked;
  - a banner when paused ("Paused after N messages without you", **Resume**)
    or waiting ("Waiting for Claude's usage limit, resets at <time>");
  - a composer with a To select;
  - a menu with "Pause after N messages without you" and Close.
- **New room form**: project, title, goal and members, filled in with the
  last members.
- **Hire proposal view** (slice 2): the drafted file, rendered as the harness
  shows agent files, with its `systemPrompt`, and Hire and Drop.

## 8. Slices

**Spike first**, on the real `claude`, with the results recorded below. It
checks:

- (a) `append`: a role appended to the `claude_code` prompt, with `tools` set,
  narrows the built-in tools and keeps CLAUDE.md;
- (b) `replace`: `agent` plus the definition in `agents` makes the file's body
  the whole system prompt, applies the definition's tools, model and effort,
  keeps `mcp__devhub__*` when listed, and shows whether CLAUDE.md still loads;
- (c) an explicit `permissionMode` holds on both paths;
- (d) a bound verb with hidden fields works through `createSdkMcpServer`, and
  `setMcpServers` changes it on a running session;
- (e) `sessions.send` reaches a busy member within its turn, and starts a turn
  in an idle one;
- (f) the usage limit: what a `rejected` `rate_limit_event` looks like on
  `sessions.account`, what `sessions.send` does while it holds, and that
  messages delivered after the reset start turns again;
- (g) `sessions.configure` under `agent`: `setModel` and
  `applyFlagSettings({ effortLevel })` change a `replace` member's next turn;
- (h) whether the host should stamp delivered text with `origin: { kind:
  "peer" }` (`SDKMessageOrigin`); until then the header line marks it.

### Spike results (2026-11-24)

**How it ran.** Throwaway scripts in `/tmp/agent-teams-spike/` (deleted
afterwards) drove the installed `claude` 2.1.331 through the Agent SDK
0.3.325 (`pathToClaudeCodeExecutable`, streaming input, `settingSources` as
the host sets them), in a scratch project whose `CLAUDE.md` held a codeword.
`ANTHROPIC_BASE_URL` pointed at a local logging proxy that forwarded to the
API, so every request's system prompt, tools, model and effort could be read
directly instead of asking the model. For (f) the proxy answered with a fake
429 instead. Most checks ran on `haiku`. No dev-hub instance was needed.

| Check | Result |
| --- | --- |
| (a) `append` | **Pass** |
| (b) `replace` | **Pass, one correction**: the definition's `effort` is ignored |
| (c) explicit `permissionMode` | **Pass** on both paths |
| (d) bound verb, `setMcpServers` | **Pass, with conditions** (remove, then re-add; never the `mcpServers` option) |
| (e) `sessions.send` busy and idle | **Pass** |
| (f) the usage limit | **Pass, simulated**: a failed turn is harmless |
| (g) `setModel`, `applyFlagSettings` under `agent` | **Pass** |
| (h) `origin: { kind: "peer" }` | **No effect**: don't stamp it |

- **(a) `append`.** `systemPrompt: { type: "preset", preset: "claude_code",
  append }` with `tools: ["Read", "Grep"]`. The request carried Claude Code's
  prompt with the role's text at the end, the built-in tools narrowed to Read
  and Grep (plus the SDK's `DeferredToolPlaceholder`), and CLAUDE.md in the
  first user message; the answer gave the codeword. The user's own MCP
  servers still loaded: `tools` narrows only built-in tools, as 5.4 says.
- **(b) `replace`.** `agent: "room-builder"` with the definition in `agents`
  (`tools: ["Read", "mcp__devhub__*"]`, `model`, `effort`). The system prompt
  was only the SDK's one-line identity ("You are a Claude agent, built on
  Anthropic's Claude Agent SDK.") plus the role's body: Claude Code's prompt
  is gone. The tools were Read and the `devhub` tools; the user's own MCP
  servers were dropped, since the definition's `tools` lists MCP tools too.
  The definition's `model` applied (`sonnet` over the default), and the
  member called its `devhub` tool. **CLAUDE.md still loads** (the codeword
  came back), so roles need no advice about it. **The definition's `effort`
  did not apply**: the request went out at the default `medium` until
  `Options.effort` was set as well. 5.4 now says the host always passes it.
- **(c) Permission mode.** `permissionMode: "default"` and a `canUseTool`
  that denies. A Write asked (and was denied) on both paths, and init reported
  `default`. It still asked when the definition itself said
  `bypassPermissions` or `acceptEdits`: the explicit option wins. dev-hub
  still never passes a file's mode (5.4); this only shows a leak couldn't
  loosen a member.
- **(d) Bound verb.** A `createSdkMcpServer` tool with only `to` and `text` in
  its schema, the handler filling in room and sender, pre-allowed through
  `allowedTools` (the SDK warns that this shadows `canUseTool`, as intended).
  The model called it with the two fields. Rebinding a running session with
  `setMcpServers` (`McpSetServersResult`):
  - On a server passed in the **`mcpServers` option**, a call naming it was
    a no-op (`added: []`, `removed: []`); the old handler kept answering.
    `sdk.d.ts` says why: an option server is replaced only "if an earlier call
    to this method named that server".
  - **Re-sending the same name** with a new instance was also a no-op.
  - **Removing then re-adding** it (two calls, between turns) worked: the
    next turn called the new handler, and a tool added in the rebuild showed up.
  - **A new name** worked for the handler, but the old server's tool name
    stayed in the model's tool list for the next requests.
  - The reported `added` and `removed` lists didn't always match the next
    request's tools.

  `setMcpServers` answers before the first user message too, so the host can
  add `devhub` that way, wait for the answer, and only then hand the query
  its first message. A rebind then removes the server and re-adds it (5.5).
- **(e) Busy and idle.** A message pushed while the member ran `sleep 8` was
  read in the same turn: one result, answering both. A message pushed after
  the result started a new turn. Delivery needs nothing beyond today's
  `sessions.send`.
- **(f) Usage limit.** Not tested on the real limit: the allowance wasn't
  burned. The proxy returned 429 with the same `anthropic-ratelimit-unified-*`
  headers the API sends (status `rejected`, a five-hour reset). Then:
  - `rate_limit_event` came with `rate_limit_info: { status: "rejected",
    rateLimitType: "five_hour", resetsAt, unifiedWindows: { five_hour: {
    utilization: 1, status: "rejected" } } }`. `applyRateLimit` folds that
    into `sessions.account` as `fiveHour.status: "rejected"` with the reset
    time, so rooms' check in 5.3 reads what it expects.
  - The turn ended at once with an assistant message `error: "rate_limit"`
    (`SDKAssistantMessageError`) whose text is "You've hit your 5-hour limit ·
    resets <time>", then a result with `subtype: "success"` and `is_error:
    true`. Claude Code didn't retry.
  - **A send while the limit held** did the same: the CLI called the API
    again, got the 429, and ended the turn as an error. No second
    `rate_limit_event`, since nothing changed.
  - **After the reset** (the proxy back to forwarding), the next send started
    a normal turn, which answered all three messages, the two that failed
    included: their text had stayed in the conversation, and a new
    `rate_limit_event` reported `allowed`.

  So a delivery during the limit costs an error turn and loses nothing, and
  rooms' wait needn't be exact. The wait stays, because it avoids error turns
  and starts the member's turn once the limit resets. The `claude-code-guide`
  agent wasn't available in this session, so this rests on the types and the
  simulation.
- **(g) Live model and effort.** On a `replace` member (definition `haiku`,
  `low`), `setModel("sonnet")` and `applyFlagSettings({ effortLevel: "high"
  })` between turns: the next request went out as `sonnet` at `high`, with
  the role's prompt. No relaunch is needed.
- **(h) `origin`.** A user message stamped `origin: { kind: "peer", from,
  name }`, with `fromMode` absent, `prompting` or `bypass`, in default and
  bypass recipients. In every case it was delivered at once: nothing was held.
  The model didn't see the sender (it named "the user"), and the transcript
  didn't keep the origin. The stamp adds nothing to the header line. The
  host doesn't stamp it in slice 1.

**What changes in slice 1:**

- The host always passes the role's effort as `Options.effort` (5.4).
- The host adds `devhub` with `setMcpServers` instead of the `mcpServers`
  option, so `sessions.bind` can swap it live by removing it and re-adding it
  (5.5). Slice 1's host tests cover the swap through the fake SDK.
- `sessions.configure` needs no change and no relaunch for role sessions.
- No CLAUDE.md advice for `replace` roles, and no `origin` stamp.
- The usage-limit wait stays as designed, best effort (5.3).

**Slice 1: rooms the lead proposes and the person OKs.**

- In `sessions`: the `role` input with both `systemPrompt` paths (the role's
  effort always as `Options.effort`), `boundVerbs` and `sessions.bind`, which
  swaps the session's `devhub` server live (5.5).
- In `rooms`: the slice-1 verbs (propose, approve, decline, post, resume,
  close, the reads and the setting), the lead as member `lead`, the loop
  guard, waiting for the usage limit, the sidebar section, the room view with
  proposals, and the New room form.
- Hiring stays the person's: they write library files as today, with
  `systemPrompt` as a field they may set.

To keep slice 1 thin, these move out of it:

- adding a member to an open room (`rooms.addMember`, slice 2);
- releasing a message a loosened member refused (`rooms.release`, slice 2):
  the person passes it on by posting;
- editing a proposal before the OK: the person declines and opens their own;
- hire proposals and their view (slice 2).

Waiting for the usage limit (one timer to the reset time) is the least answer
2 needs, so it stays.

**Slice 1 as built (2026-11-24).** Where the code differs from the text above:

- `rooms.roster` takes a `projectId` (scope project): it reads each agent file
  with `harness.read`, which reads files as a project loads them. Hire
  proposals aren't listed (slice 2).
- Rooms `requires` `harness` as well, since roles are read through it.
- A role's agent name is `role-<member>` (spec: `room-<name>`): `sessions`
  stays free of rooms' words, and the member name is unique in the session.
- `rooms.propose` takes `withLead` for the person's own rooms with the lead.
- One event more: `rooms.removed` (a declined proposal), and
  `rooms.settings` when `pauseAfter` changes.
- `rooms.approve` opens the room as soon as every member started, then sends
  the lead's brief; a failed brief leaves the room open. A start that fails
  stops the members already started and the room stays a proposal. A second
  OK while one runs is refused.
- A new lead session gets a fresh lead key, so an older lead session can't
  post as `lead`.
- A rebind waits while a turn is open (also one waiting for the user), and
  messages queued meanwhile are held until `devhub` is back.
- The join check doesn't check the model against `sessions.commands` (a probe
  per approve); an unknown model fails in the member's session. Effort is
  checked against the SDK's levels.
- A failed delivery is final (`not delivered`), as for a loosened member; the
  person passes it on by posting.
- Rooms is off by default (like the lead); switch it on in Settings.
- The sidebar marks proposed and paused rooms, not ones waiting for the usage
  limit (the room view's banner shows that).

**Slice 2: the lead hires and adds members.** The hire verbs and view,
`rooms.addMember` with `rooms.approveMember`, `rooms.release`, and the manifest text for hiring. It
starts only after slice 1 has been used for a week (P6).

Tests at the verb seam:

- **Slice 1:**
  - `rooms.propose` starts no session, and an agent's proposal names the lead
    as a member;
  - `rooms.approve` is refused to agents; on the person's call it starts the
    members with the inline role, the file's `systemPrompt` (`replace` when
    absent), model and effort (or the person's defaults), and the bound
    `rooms.post`, and it binds the lead's session;
  - `rooms.decline`, `rooms.resume` and `rooms.setPauseAfter` are refused to
    agents;
  - members start only in the person's start mode (default, plan or auto
    since T-2), and a file's
    `permissionMode`, `hooks` and `mcpServers` never reach `sessions.start`,
    on either path;
  - `sessions.start` refuses `role` and `boundVerbs` from agents;
  - an agent's `rooms.propose` is refused while the lead has no session;
  - a message to `lead` rebinds a lead session that changed;
  - under `replace` with `tools` listed, the definition keeps
    `mcp__devhub__*`;
  - a post reaches one member, all members but the sender, the lead, or the
    person, with no turn for the person;
  - an agent's message to a loosened member is marked not delivered;
  - an agent can't post without a key or into a room it isn't a member of, and
    keys appear in no output or event;
  - a room pauses after `pauseAfter` delivered messages, never with 0, and a
    post from the person or `rooms.resume` resets the count and delivers what
    waited;
  - with a `rejected` limit on `sessions.account`, deliveries wait and go out
    in order after the reset time;
  - `sessions.bind` replaces a binding by removing and re-adding the
    session's `devhub` server, and `sessions.setProfile` keeps it;
  - a role session gets the role's effort as `Options.effort` on both
    paths.
- **Slice 2:**
  - a hire proposal is refused for tools outside the fixed list, an unknown
    model, or a name already taken;
  - `rooms.hire` and `rooms.approveMember` are refused to agents.

## 9. Not planned

- Budgets, spending limits or cost figures of any kind (per room, per day,
  per member), and cost dashboards. Claude's own usage limit is the only
  limit (answer 2).
- A model ranking in hire checks (answer 4).
- Saved crews in SQLite. If crews are missed later, an agent file whose
  `tools` lists `Agent(…)` holds one (P1); that is "later", not planned
  (answer 7).
- Rooms across projects, or a project per member (answer 6), and nested
  rooms.
- A harness rule against agents writing library files (answer 3).
- A settings framework in core for feature settings; rooms keeps its one
  setting itself.
- Members reading or polling the room, and a task list or mailbox of dev-hub's
  own.
- Claude Code's experimental teams.
- A role or team format of dev-hub's own beyond the one `systemPrompt`
  frontmatter field.
- Summarising model calls.
- Members other than the lead proposing hires, and rooms or members that
  start without the person's OK.
- Worktrees per member (parked with worktrees per ticket, D9) and sidebar
  session groups per room.

guild's workflow engine (`src/engine/`, ~3k lines) and its polling delegations
remain the cautionary tale.

## 10. Risks

- **Chatty rooms.** Members that address everyone multiply turns and use the
  person's allowance. The join brief and the loop guard hold this back, and
  every room starts only on the person's OK. When the allowance runs out,
  deliveries wait for the reset (5.3).
- **Roles agents wrote.** An agent can write a library agent file through the
  `devhub` CLI and so bypass `rooms.hire` (answer 3: left as is). Such a role
  is still safe in a room: dev-hub always sets the member's permission mode
  (the person's start mode) and never passes on a file's `permissionMode`,
  `hooks` or `mcpServers`. In default or plan every tool it uses still asks.
  Since T-2 the person may choose auto as the start mode, and then such a
  role's tool calls pass Claude Code's classifier rather than the person: that
  is the person's choice, made in Settings, and ADR 0002 names it as the
  limit. A room with it still starts only on the person's OK, which shows
  each member's role.
- **`replace` drops Claude Code's prompt.** A role without its own guidance
  on tools and code may work worse than under `append`. The roster and a room
  proposal show the choice, and the role's author picks.
- **One folder, many writers.** Members share the project folder. The room's
  goal should give each member its own files; worktrees stay parked.
- **Permission prompts.** Every member's prompts come to the person. They
  already show per session with notifications (D17), and a room of reviewers
  asks for nothing.
- **Claude Code changes.** The spike's checks become a smoke test on each SDK
  bump. R owns its transport (`sessions.send`).

## 11. Decided (2026-11-24)

The person answered the eight open questions of the 2026-11-24 draft:

1. **Role prompt: each role chooses.** A new frontmatter field,
   `systemPrompt: replace | append`, default `replace` as in Claude Code
   (5.4). `replace` runs through the SDK's `agent` option with the definition
   in `agents`, and `append` adds the role's prompt to Claude Code's own. The
   roster, a room proposal's members and a role the lead proposes show it;
   slice 1 adds no hire form, since the person hires by writing the file. The file's model and
   effort apply at start, and `sessions.configure` changes them live, also
   under `agent` (spike g confirmed it).
2. **The lead creates rooms, from slice 1.** It proposes a room (goal,
   members) and waits for the person's OK, an approve verb (`rooms.approve`).
   No budgets or spending limits of any kind; `budgetUsd`, the $5 per room,
   the daily total and `costUsd` are dropped, since nothing else needs a cost
   shown. Claude's own usage limit is the only limit, and deliveries wait
   until it resets (5.3).
3. **Library writes by agents: left as they are.** No harness change; the
   join checks keep such roles safe (section 10).
4. **No model ranking** in hire checks: any model the person's `claude`
   offers, and the person approves each hire.
5. **The lead joins the room as a member**, from slice 1: it posts, and
   messages to `lead` arrive as turns in its session (`sessions.bind`).
6. **One project per room.** Work across projects goes through the D11 lead.
7. **No crews yet.** The create form remembers the last members. An agent
   file whose `tools` lists `Agent(…)` is the later option if crews are missed
   (P1).
8. **Loop guard:** a room pauses after N messages delivered without the
   person, and any message from the person resets the count. N is the rooms
   setting `pauseAfter`, default 40, 0 = never. It lives in rooms' own table,
   because dev-hub has no feature settings to fit it into, and the room view
   shows the paused state and Resume.

Decisions this spec took on its own while folding the answers in:

- The person's own rooms go through the same proposal and OK (one click in
  the New room form), so there is no separate create verb.
- The loop guard counts messages, not recipients: a `to: all` counts once.
- The lead's binding is one key for all its rooms, set on a running session
  with a new `sessions.bind`, because `ctx` carries no calling session. Rooms
  finds the lead's session through the existing `lead.visible`.
- `sessions.start` refuses `role` and `boundVerbs` from agents, so only the
  person's OK starts a role session or binds a write tool.

### Settled by the spike (2026-11-24)

The four items left open are settled (section 8, "Spike results"):

- **`sessions.configure` under `agent`** (spike g): works. `setModel` and
  `applyFlagSettings({ effortLevel })` change a `replace` member's next turn,
  so no relaunch is needed.
- **Rebinding the lead live** (spike d): works, with two conditions. The host
  adds `devhub` through `setMcpServers`, not the `mcpServers` option, and a
  rebind removes the server and then re-adds it (5.5). Binding at the next
  launch stays the fallback if an SDK bump breaks this.
- **`sessions.send` while the usage limit holds** (spike f, simulated): the
  turn ends at once as an error (`error: "rate_limit"`, `is_error: true`),
  without retrying, and the message stays in the conversation. A failed turn
  is harmless, so the wait is best effort (5.3).
- **CLAUDE.md for a `replace` member** (spike b): it loads, as with
  `append`. Roles need no advice about it.

New, each with a recommendation:

- **`setMcpServers`'s report.** Its `added` and `removed` lists didn't always
  match the tools the next request carried. Recommendation: the host ignores
  the report, slice 1's host test checks the swap through the fake SDK, and
  the smoke test on each SDK bump reruns check (d) on the real `claude`.
- **Stamping `origin`.** Not now (spike h). Recommendation: revisit only if
  dev-hub adopts cross-session messaging (option M in section 4), where
  `fromMode` would matter.

No ADR is drafted. Slice 1 adds a feature with its own tables, two optional
inputs and one verb in `sessions`, all removable with the folder. D10 on the
board now reads (applied 2026-11-24): "A team is roles (agent files in the
library, each choosing whether its prompt replaces or adds to Claude Code's)
working together in rooms, one project each. The lead proposes a room and the
person's OK starts it. dev-hub starts each member as a session, the lead joins
as a member, and dev-hub delivers addressed messages between them. No budgets:
Claude's own usage limit and a loop guard are the only limits."
