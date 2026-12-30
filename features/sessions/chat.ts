// The shared contract for sessions: what the server sends and the UI shows.
// Server and UI both import these schemas; change them here first.
//
// A session is a Claude Code session dev-hub started (or a subsession: a
// subagent one of them ran). Its transcript is a list
// of chat items, each with a stable id; an event with the same id replaces the
// item (D13: events carry the changed item, never a bare "changed").

import { z } from "zod";

/** Reasoning effort levels, as the Agent SDK's EffortLevel lists them. */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export const Effort = z.enum(EFFORTS);
export type Effort = z.infer<typeof Effort>;

/**
 * Claude Code's permission modes (the Agent SDK's PermissionMode): what Claude
 * may do without asking the user first.
 */
export const PERMISSION_MODES = [
  "default",
  "acceptEdits",
  "plan",
  "auto",
  "dontAsk",
  "bypassPermissions",
] as const;
export const PermissionMode = z
  .enum(PERMISSION_MODES)
  .describe(
    "What Claude may do without asking. default: asks before editing files or running " +
      "commands that aren't pre-allowed (a permission item waits for sessions.answer). " +
      "acceptEdits: edits files without asking; still asks for other commands. plan: only " +
      "reads and plans, changes nothing until the user approves the plan. auto: a classifier " +
      "approves or refuses each tool call, asking only when it can't decide. dontAsk: never " +
      "asks; anything not pre-allowed is refused. bypassPermissions: runs every tool call " +
      "without asking (risky).",
  );
export type PermissionMode = z.infer<typeof PermissionMode>;

/**
 * The modes the user may choose for new sessions (sessions.setStartMode), and so
 * the modes in which an agent may steer a session it started: auto still has its
 * classifier; acceptEdits, dontAsk and bypassPermissions stay the user's alone
 * (docs/specs/start-mode.md, ADR 0002).
 */
export const START_MODES = ["default", "plan", "auto"] as const satisfies PermissionMode[];
export const StartMode = z
  .enum(START_MODES)
  .describe(
    "The mode new sessions start in when none is asked for: default (asks before edits and " +
      "commands), plan (only reads and plans) or auto (a classifier approves or refuses each " +
      "tool call, asking only when it can't decide).",
  );
export type StartMode = z.infer<typeof StartMode>;

/** The image types a message can carry (what the Messages API accepts). */
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];
/** Per image: the Messages API refuses base64 images over 5 MB. */
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
/** Per message: enough for screenshots, few enough to keep a turn small. */
export const IMAGES_PER_MESSAGE = 10;
/** Per file the user attaches (any type, sent to Claude as a copy's path, not its content). */
export const FILE_MAX_BYTES = 10 * 1024 * 1024;
/** Every file of one message together. */
export const FILES_MAX_BYTES = 25 * 1024 * 1024;
export const FILES_PER_MESSAGE = 10;

/** The id prefix of the notice that ends an interrupted turn (in place of its result). */
export const INTERRUPTED_PREFIX = "interrupted:";

export const SessionStatus = z
  .enum(["starting", "running", "waiting", "idle", "stopped", "error"])
  .describe(
    "running: Claude is working; waiting: it needs the user (a permission or a question); idle: its turn is over and it waits for a message; stopped: ended by the user; error: it failed.",
  );

/**
 * What a running subagent is doing, as Claude Code's task_progress events
 * report it. Both lines are Claude Code's own; dev-hub writes neither (P1).
 */
export const SubagentProgress = z.object({
  summary: z
    .string()
    .nullable()
    .describe(
      "Claude Code's written one-line summary of what the subagent is doing, renewed about " +
        "every 30 s while it works; null unless the project's subagent progress summaries " +
        "are on (they spend usage).",
    ),
  activity: z
    .string()
    .nullable()
    .describe("What its last tool call does, e.g. Reading a.txt; costs nothing."),
  lastToolName: z.string().nullable().describe("The tool it called last, e.g. Read."),
  totalTokens: z.number().describe("Tokens the subagent has used so far."),
  toolUses: z.number().describe("Tool calls it has made so far."),
  durationMs: z.number().describe("How long it has run."),
  latest: z
    .enum(["summary", "activity"])
    .optional()
    .describe(
      "Which of the two came last: a tool call after the written summary is the fresher line.",
    ),
});
export type SubagentProgress = z.infer<typeof SubagentProgress>;

/** How a session may reach the person (docs/specs/room-one-chat.md 3.2). */
export const Contact = z
  .enum(["all", "asks", "permissions"])
  .describe(
    "How the session may reach the person. all (the default): it asks questions and its " +
      "finished and failed turns are news (unread, Needs you, notifications); asks (a room's " +
      "lead): it asks, and only a failure is news; permissions (a room's member): it can't " +
      "ask questions (AskUserQuestion is off) and no turn of its own is news. A permission " +
      "request reaches the person in every case.",
  );
export type Contact = z.infer<typeof Contact>;

export const SessionSummary = z.object({
  id: z.string().describe("dev-hub's id for the session."),
  claudeSessionId: z
    .string()
    .nullable()
    .describe(
      "Claude Code's own session id, once known; resumable in a terminal with `claude --resume <id>`.",
    ),
  projectId: z.string().describe("The project (folder) the session runs in."),
  parentId: z
    .string()
    .nullable()
    .describe("The session this one belongs to, or null for a top-level session."),
  kind: z
    .enum(["session", "subagent"])
    .describe(
      "session: a full session the user writes to; subagent: a subagent run inside its parent, which the user can also write to (see continuation).",
    ),
  title: z.string().describe("Short title: the first prompt, or the subagent's description."),
  agentType: z
    .string()
    .nullable()
    .describe("For subagents, the agent type (e.g. Explore); null otherwise."),
  agentId: z
    .string()
    .nullable()
    .describe(
      "For subagents, Claude Code's agent id (the task id of its task events), once known; null otherwise.",
    ),
  continuation: z
    .enum(["resume", "fork"])
    .nullable()
    .describe(
      "For subagents, what sessions.send to it does. resume: the parent session passes the message " +
        "to the subagent itself (Claude Code's SendMessage), which goes on with its full context. " +
        "fork: Claude Code can't resume it (no agent id, or it was stopped), so a new agent " +
        "seeded with this transcript continues in the same subsession. Null for top-level sessions.",
    ),
  status: SessionStatus,
  model: z
    .string()
    .nullable()
    .describe(
      "The model this session uses (alias or id), or null for the user's Claude Code default.",
    ),
  effort: Effort.nullable().describe("Reasoning effort for this session, or null for the default."),
  permissionMode: PermissionMode.describe(
    "The session's permission mode; a subagent runs in its parent's. Only the user changes " +
      "it (sessions.setPermissionMode). " +
      "default: asks before edits and commands; acceptEdits: edits without asking; plan: " +
      "plans only; auto: a classifier decides; dontAsk: refuses what isn't pre-allowed; " +
      "bypassPermissions: never asks.",
  ),
  groupId: z
    .string()
    .nullable()
    .describe("The user's sidebar group this session is in (top-level sessions only), or null."),
  context: z
    .object({
      usedTokens: z.number().describe("Tokens in the context window after the last turn."),
      maxTokens: z.number().describe("The model's context window size."),
    })
    .nullable()
    .describe("Context window usage after the last turn, once known."),
  live: z
    .boolean()
    .optional()
    .describe(
      "Whether a claude process runs for it now (a top-level session or a fork). An idle " +
        "live session can be stopped to end its process; it resumes on the next message.",
    ),
  progress: SubagentProgress.nullable()
    .optional()
    .describe(
      "For a subagent, its latest progress as Claude Code reported it; it describes the " +
        "present only while the status is running. Null before the first report and for " +
        "top-level sessions.",
    ),
  forkedFrom: z
    .string()
    .nullable()
    .optional()
    .describe(
      "For a session continued from one started outside dev-hub (sessions.adopt), the " +
        "original's Claude Code session id; null otherwise.",
    ),
  hubToolsOnly: z
    .boolean()
    .optional()
    .describe(
      "True for a session started with a profile (sessions.startWithProfile): it works through " +
        "dev-hub's tools alone, with no built-in tools to edit files or run commands. It starts " +
        "in the default permission mode and the UI offers no other. Absent or false otherwise.",
    ),
  role: z
    .string()
    .nullable()
    .optional()
    .describe(
      "The role the session runs as (sessions.start's role, e.g. a room member's), or null.",
    ),
  startedBy: z
    .string()
    .nullable()
    .optional()
    .describe(
      "The dev-hub session whose own dev-hub tools started this one (sessions_start), or " +
        "null when the user, the CLI or `devhub mcp` started it.",
    ),
  startedDirectly: z
    .boolean()
    .optional()
    .describe(
      "True when startedBy's own agent started it with its tools (sessions_start); false when " +
        "a schedule or trigger that session made started it on the user's behalf, or none did.",
    ),
  accountId: z
    .string()
    .nullable()
    .optional()
    .describe(
      "The Claude provider the session runs on (sessions.providers; sessions.setProvider moves " +
        "it); null or absent: the default.",
    ),
  homeDirectory: z
    .string()
    .nullable()
    .optional()
    .describe(
      "The Claude config folder holding the session's transcript, fixed when it starts; null " +
        "for Claude's own. A session continues only on a provider of that folder.",
    ),
  directory: z
    .string()
    .nullable()
    .optional()
    .describe(
      "The folder the session runs in when it isn't its project's own: a ticket's workspace " +
        "inside the project folder (workspaces), fixed when it starts. Null or absent: the " +
        "project folder. Its project, tools and scopes stay the project's either way.",
    ),
  gitBranch: z
    .string()
    .nullable()
    .optional()
    .describe(
      "The git branch the session works on: the latest one Claude Code's transcript records, " +
        "read after each turn (it changes when the session enters a worktree). Null or absent " +
        "before the first turn, outside a git folder, or when the transcript isn't readable.",
    ),
  unread: z
    .boolean()
    .optional()
    .describe(
      "True when a top-level session's turn ended (finished, failed, or stopped with output) " +
        "after the person last looked at it: done, for them to take a look. Only the person's " +
        "own viewing or sessions.markRead clears it; an agent reading the transcript doesn't. " +
        "Never true for subsessions: their work shows on their top-level session.",
    ),
  archivedAt: z
    .string()
    .nullable()
    .optional()
    .describe(
      "When a top-level session was archived (ISO 8601), or null: out of the sidebar, never " +
        "deleted, still found by sessions.search. A new message or sessions.unarchive brings it back.",
    ),
  briefAt: z
    .string()
    .nullable()
    .optional()
    .describe(
      "When the session last launched with a brief in its system prompt (ISO 8601), or null: " +
        "sessions.brief reads it.",
    ),
  contact: Contact.optional(),
  estimatedCostUsd: z
    .number()
    .nullable()
    .optional()
    .describe(
      "Its runs' estimated cost in USD at list price (on a subscription a proportion, not a " +
        "bill), once a turn has reported one; sessions.tokenUse has tokens and cost by kind.",
    ),
  createdAt: z.string().describe("ISO timestamp."),
  updatedAt: z.string().describe("ISO timestamp of the last change."),
});
export type SessionSummary = z.infer<typeof SessionSummary>;

/** A dev-hub agent's key (core's tool switches); left out, the session has no switches. */
const AgentKey = z.string().min(1).optional();

/**
 * How a session runs that works only through dev-hub: no
 * built-in tools and none of the user's MCP servers, an appended system
 * prompt, and dev-hub's read and write verbs as tools, kept to the projects a
 * read verb names. Only the user sets one (sessions.startWithProfile).
 */
export const SessionProfile = z
  .object({
    appendSystemPrompt: z
      .string()
      .describe(
        "Text appended to Claude Code's system prompt: who the session is and how it works.",
      ),
    scopeVerb: z
      .string()
      .min(1)
      .describe(
        "A read verb answering { projectIds: string[] }: the projects the session's dev-hub " +
          "tools may reach, asked again on every tool call.",
      ),
    askUser: z
      .boolean()
      .optional()
      .describe(
        "True: the session may ask the user with buttons (Claude Code's AskUserQuestion, its " +
          "only built-in tool), shown as a question item for sessions.answer. Default false.",
      ),
    agent: AgentKey.describe(
      "The dev-hub agent the session runs as (e.g. lead): its tools are the ones the user's " +
        "tool switches for that agent leave on, with every switch on by default.",
    ),
    tools: z
      .array(z.string().min(1))
      .optional()
      .describe(
        "A ceiling: the only verbs the session may ever be offered as tools or call (besides " +
          "its scope verb and hub.openView); switches narrow within it, never past it. Left " +
          "out, no ceiling. Needs `agent`, so every call is checked against it too.",
      ),
    upFront: z
      .array(z.string().min(1))
      .optional()
      .describe(
        "Verbs whose tools load in full when the session starts; the rest wait behind " +
          "Claude Code's tool search until the agent looks one up. Left out, every tool " +
          "loads in full and the session has no tool search.",
      ),
  })
  .refine((p) => !p.tools || p.agent, {
    message: "a profile with a tools ceiling names its agent",
    path: ["agent"],
  });
export type SessionProfile = z.infer<typeof SessionProfile>;

/**
 * A role a session starts as (agent teams, D10): an agent file's prompt and
 * tool limits, passed inline. Carries no permission mode, hooks or MCP
 * servers: dev-hub always sets the mode itself and never runs a file's own.
 */
export const SessionRole = z.object({
  name: z
    .string()
    .min(1)
    .regex(/^[a-z0-9][a-z0-9-]*$/, "lowercase letters, digits and dashes")
    .describe("The role's name, e.g. builder; shown on the session."),
  description: z.string().optional().describe("One line on what the role does."),
  prompt: z.string().min(1).describe("The role's prompt: the agent file's body."),
  systemPrompt: z
    .enum(["replace", "append"])
    .default("replace")
    .describe(
      "replace (default): the prompt is the whole system prompt, as Claude Code runs a " +
        "subagent. append: the prompt is added to Claude Code's own coding prompt.",
    ),
  tools: z
    .array(z.string().min(1))
    .optional()
    .describe(
      "The built-in tools the role may use (e.g. Read, Grep); omit for all of them. " +
        "With a list, ToolSearch is added (unless disallowed) and outside MCP servers stay " +
        "out, unless the list names one's tools (mcp__acme__get_issue): then all of them stay.",
    ),
  disallowedTools: z
    .array(z.string().min(1))
    .optional()
    .describe("Built-in tools the role may not use."),
  upFront: z
    .array(z.string().min(1))
    .optional()
    .describe(
      "Verbs whose dev-hub tools load in full when the session starts (e.g. rooms.post); " +
        "the rest wait behind Claude Code's tool search until the agent looks one up.",
    ),
  agent: AgentKey.describe(
    "The dev-hub agent the role is (its key, e.g. <plugin>:<agent>, or " +
      "<plugin>:<agent>@<projectId> for a personal library's role): its dev-hub tools are " +
      "the ones the user's tool switches for it leave on, read on and write off by default.",
  ),
});
export type SessionRole = z.infer<typeof SessionRole>;

/**
 * A verb added to one session's dev-hub tools with some input fields filled
 * in by dev-hub and left out of the tool's schema, so the session can only
 * call it that way (e.g. post into one room as one member).
 */
export const BoundVerb = z.object({
  verb: z.string().min(1).describe("The verb's name, e.g. rooms.post."),
  bind: z
    .record(z.string(), z.unknown())
    .describe("Input fields dev-hub fills in on every call; the model never sees them."),
});
export type BoundVerb = z.infer<typeof BoundVerb>;

/** An image the user sent; its bytes come from sessions.attachment. */
export const Attachment = z.object({
  id: z.string().describe("Attachment id, for sessions.attachment."),
  mediaType: z.enum(IMAGE_TYPES).describe("The image's media type."),
  name: z.string().describe("File name, or a generated one for pasted images."),
});
export type Attachment = z.infer<typeof Attachment>;

/** A file the user attached: a copy dev-hub keeps, which Claude got as a path. */
export const SentFile = z.object({
  name: z.string().describe("The copy's file name (made safe; may differ from the original)."),
  path: z.string().describe("The copy's absolute path, as Claude got it."),
  size: z.number().describe("Its size in bytes."),
});
export type SentFile = z.infer<typeof SentFile>;

/**
 * A Claude Code session in a project's folder that dev-hub didn't start (the
 * terminal, the desktop app, another tool). Read from Claude Code's own session
 * files through the Agent SDK; dev-hub keeps no copy (P1, D4).
 */
export const ExternalSession = z.object({
  claudeSessionId: z
    .string()
    .describe("Claude Code's session id; `claude --resume <id>` opens it."),
  projectId: z.string().describe("The dev-hub project whose folder it ran in."),
  title: z.string().describe("Its summary or first prompt, as Claude Code reports it."),
  updatedAt: z.string().describe("ISO timestamp of its last activity."),
  gitBranch: z.string().nullable().describe("The git branch it ran on, when known."),
});
export type ExternalSession = z.infer<typeof ExternalSession>;

/** A sidebar group the user made; sessions from any project can be in it. */
export const SessionGroup = z.object({
  id: z.string().describe("Group id."),
  name: z.string().describe("The name the user gave it."),
  order: z.number().describe("Position among groups; lower comes first."),
  projectId: z
    .string()
    .describe("The project it belongs to; it holds only that project's sessions."),
});
export type SessionGroup = z.infer<typeof SessionGroup>;

/** Who `claude` is signed in as, as the Agent SDK reports it. */
export const Account = z.object({
  email: z.string().nullable().describe("The signed-in claude.ai account, when there is one."),
  organization: z.string().nullable().describe("The account's organization, if any."),
  subscription: z
    .string()
    .nullable()
    .describe("The plan, e.g. Claude Max or Claude Team; null when using an API key."),
  apiKeySource: z
    .string()
    .nullable()
    .describe(
      "Where an API key came from when one is used instead of a subscription; null otherwise.",
    ),
  provider: z.string().nullable().describe("The API backend, e.g. firstParty, bedrock or vertex."),
  tokenSource: z
    .string()
    .nullable()
    .optional()
    .describe(
      "Where a token came from when `claude` runs on one (e.g. CLAUDE_CODE_OAUTH_TOKEN for a " +
        "token account); null or absent for a plain login.",
    ),
});
export type Account = z.infer<typeof Account>;

const base = {
  id: z.string().describe("Stable id; a later item with the same id replaces this one."),
  at: z.string().describe("ISO timestamp."),
  relayFor: z
    .string()
    .optional()
    .describe(
      "Set on a parent session's items that only passed the user's message on to a subagent " +
        "(sessions.send to a subagent with continuation resume) or commented on that subagent's " +
        "answer afterwards: the subsession id the relay was for. The user's message and the " +
        "subagent's answer are in that subsession; the UI folds these items into one line.",
    ),
};

export const QuestionOption = z.object({
  label: z.string().describe("Short answer text."),
  description: z.string().describe("What choosing it means."),
});

export const ChatItem = z.discriminatedUnion("kind", [
  z.object({
    ...base,
    kind: z.literal("user"),
    text: z.string().describe("What the user wrote."),
    from: z
      .string()
      .optional()
      .describe(
        "Set when the message isn't the user's own: who sent it, e.g. dev-hub or the title " +
          "of the session whose agent sent it. Absent for the user's messages.",
      ),
    attachments: z
      .array(Attachment)
      .describe("Images the user pasted or dropped with this message; empty when none."),
    files: z
      .array(SentFile)
      .optional()
      .describe(
        "Other files the user attached: copies dev-hub saved, whose paths Claude got with " +
          "the message (not their content). Absent when none.",
      ),
  }),
  z.object({
    ...base,
    kind: z.literal("assistant"),
    text: z.string().describe("Markdown. While streaming it grows through sessions.delta events."),
    streaming: z.boolean().describe("True while tokens are still arriving."),
  }),
  z.object({
    ...base,
    kind: z.literal("thinking"),
    text: z.string().describe("Claude's visible reasoning, if any."),
  }),
  z.object({
    ...base,
    kind: z.literal("tool"),
    toolUseId: z.string().describe("Claude's tool_use id."),
    name: z
      .string()
      .describe("Tool name, e.g. Read, Edit, Bash, Task, TodoWrite, or an mcp__ tool."),
    input: z.record(z.string(), z.unknown()).describe("The tool's input as Claude sent it."),
    status: z.enum(["running", "done", "error"]).describe("Whether the tool call has finished."),
    result: z
      .string()
      .nullable()
      .describe("The tool's text result, possibly truncated; null while running."),
    subsessionId: z
      .string()
      .nullable()
      .describe(
        "For a Task/Agent call: the subsession (subagent) it started, openable in the right pane.",
      ),
  }),
  z.object({
    ...base,
    kind: z.literal("permission"),
    requestId: z.string().describe("Answer with sessions.answer using this id."),
    toolName: z.string().describe("The tool Claude wants to use."),
    input: z.record(z.string(), z.unknown()).describe("The tool's input."),
    status: z.enum(["pending", "allowed", "denied"]),
  }),
  z.object({
    ...base,
    kind: z.literal("question"),
    requestId: z.string().describe("Answer with sessions.answer using this id."),
    questions: z
      .array(
        z.object({
          question: z
            .string()
            .describe(
              "The full question: its first line the heading, the rest Markdown context (docs/specs/questions.md).",
            ),
          header: z.string().describe("A short label for it."),
          multiSelect: z.boolean().describe("Whether several options may be chosen."),
          options: z
            .array(QuestionOption)
            .describe("The choices; the user may also write their own answer."),
        }),
      )
      .describe("Claude's AskUserQuestion questions."),
    status: z.enum(["pending", "answered"]),
    answers: z
      .record(z.string(), z.string())
      .nullable()
      .describe("Question text → chosen answer, once answered."),
  }),
  z.object({
    ...base,
    kind: z.literal("summary"),
    text: z
      .string()
      .describe("Claude Code's own one-sentence summary of a batch of tool calls (past tense)."),
    toolUseIds: z
      .array(z.string())
      .describe(
        "The toolUseId of each tool item the sentence covers; they come earlier in the " +
          "transcript, and the UI folds them under the sentence.",
      ),
  }),
  z.object({
    ...base,
    kind: z.literal("system"),
    text: z.string().describe("A notice from dev-hub or Claude Code, e.g. compaction or an error."),
  }),
  z.object({
    ...base,
    kind: z.literal("result"),
    isError: z.boolean().describe("Whether the turn ended in an error."),
    durationMs: z.number().describe("How long the turn took."),
    costUsd: z
      .number()
      .nullable()
      .describe("Cost as the SDK reports it (an API-price estimate on subscriptions)."),
  }),
]);
export type ChatItem = z.infer<typeof ChatItem>;

/** Events the sessions feature emits on the hub. */
export type SessionsEvent =
  | { type: "sessions.upserted"; session: SessionSummary }
  | { type: "sessions.removed"; id: string }
  /** The user changed the start mode (sessions.setStartMode). */
  | { type: "sessions.startMode"; mode: StartMode }
  /** The user switched resume after a restart (sessions.setRestartResume). */
  | { type: "sessions.restartResume"; on: boolean }
  /** Start-up is resuming the sessions the last shutdown cut off (docs/specs/restart-resume.md). */
  | {
      type: "sessions.resumed";
      sessions: { id: string; title: string; projectId: string }[];
    }
  | { type: "sessions.groupUpserted"; group: SessionGroup }
  | { type: "sessions.groupRemoved"; id: string }
  | { type: "sessions.item"; sessionId: string; item: ChatItem }
  /** Appends streamed text to an assistant (or thinking) item; batch on the client per frame. */
  /**
   * Appends streamed text to an assistant (or thinking) item; batch on the
   * client per frame. `offset` is the item's text length before this delta, so
   * a client that loaded the item mid-stream can skip text it already has.
   */
  | { type: "sessions.delta"; sessionId: string; itemId: string; text: string; offset?: number };
