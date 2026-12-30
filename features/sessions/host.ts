// The session host (D3, D6): one Agent SDK query per live session, in
// streaming-input mode so more user messages can follow. It runs the user's
// installed `claude` on their own login, maps the SDK stream to chat items
// (mapping.ts), stores them (store.ts) and publishes each change as an event.
// Permission prompts and Claude's questions wait here for sessions.answer.
//
// Writing to a subagent continues it in its own subsession: with an agent id
// Claude Code can resume, the parent session passes the message on
// (SendMessage, `relayPrompt`); otherwise the subsession runs a query of its
// own, seeded with its transcript (a fork).

import { randomUUID } from "node:crypto";
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import type {
  AgentDefinition,
  CanUseTool,
  HookCallback,
  McpServerConfig,
  ModelInfo,
  Options,
  PermissionResult,
  McpServerStatus,
  SDKControlInitializeResponse,
  SDKMessage,
  SDKRateLimitInfo,
  SDKUserMessage,
  SdkPluginConfig,
  SlashCommand,
} from "@anthropic-ai/claude-agent-sdk";
import {
  claudeVersion,
  findClaude,
  runPersonCommand,
  splitContext,
  VerbFailure,
  type AgentTool,
  type CommandResult,
  type CommandRun,
  type BuiltInTools,
  type VerbContext,
} from "@dev-hub/core";
import {
  SUMMARIES,
  TOOL_SUMMARIES_ENV,
  progressSummariesOn,
  toolCallSummariesOn,
} from "./customisations.ts";
import type { McpHost, McpQuery } from "./mcp/seam.ts";
import { z } from "zod";
import {
  EFFORTS,
  INTERRUPTED_PREFIX,
  PermissionMode,
  QuestionOption,
  START_MODES,
  type BoundVerb,
  type ChatItem,
  type SentFile,
  type Effort,
  type StartMode,
  type SubagentProgress,
  type SessionProfile,
  type SessionRole,
  type SessionsEvent,
  type Contact,
  type SessionSummary,
} from "./chat.ts";
import {
  carryOnText,
  closingWindow,
  createAutoSwitchStore,
  defaultModelOf,
  noTargetId,
  noTargetText,
  pickProvider,
  pinUntil,
  switchedText,
  type AutoSwitchEvent,
  type AutoSwitchSession,
  type AutoSwitchSettings,
  type ClosingWindow,
} from "./auto-switch.ts";
import { composeBrief, withBrief, type BriefAnswer } from "./brief.ts";
import { createHousekeeping } from "./housekeeping.ts";
import {
  createCompactor,
  createIdleCompactionStore,
  type IdleCompactionEvent,
  type IdleCompactionSettings,
} from "./idle-compaction.ts";
import {
  agentOf,
  bindRefusal,
  HUB_SERVER,
  hubTools,
  hubToolSpecs,
  toolsMakeup,
} from "./hub-tools.ts";
import {
  copyFiles,
  createAttachments,
  defaultAttachmentsDir,
  withFiles,
  type Attachments,
  type SavedImage,
} from "./attachments.ts";
import { checkFiles } from "@dev-hub/core";
import type { NewFile, NewImage } from "@dev-hub/core/pure";
import { createMapper, type Effect, type Mapper } from "./mapping.ts";
import { createViewers, endsTurn } from "./unread.ts";
import { endActivity, tidyActivity } from "./activity.ts";
import { createStore, type RestartMark } from "./store.ts";
import {
  argsRefusal,
  createProviderStore,
  currentLimits,
  envRefusal,
  launchKey,
  offers,
  providerEnv,
  providerOf,
  switchRefusal,
  versionNote,
  type ModelChoice,
  type ProviderAccountState,
  type ProviderSettings,
  type ProvidersEvent,
  type ProviderSummary,
  type StoredProvider,
} from "./providers.ts";
import { addReadings, type Readings } from "./pace.ts";
import {
  accountFrom,
  applyRateLimit,
  applyUsage,
  isSignedIn,
  limitNotice,
  type UsageLimits,
  type UsageReport,
} from "./usage.ts";
import {
  newTokenState,
  noteCall,
  noteResult,
  startRun,
  tokenUseOf,
  type TokenState,
  type TokenUse,
} from "./token-use.ts";

/** The verb naming the plugin folders sessions load; looked up by name, absent when the library is off. */
const PLUGINS_VERB = "library.plugins";

/**
 * The verb that knows a project's workspaces (ADR 0005); looked up by name, absent while
 * workspaces is off. A session runs in a folder other than its project's only when it
 * reports that folder as one of the project's workspaces.
 */
const WORKSPACE_VERB = "workspaces.get";

/** Core's verb serving a project's customisations; absent in a bare test context. */
const CUSTOMISATIONS_VERB = "hub.customisations";

/** Claude Code's own summaries a launch asks for (the project's `summaries` setting). */
type Summaries = { toolCalls: boolean; progress: boolean };
const NO_SUMMARIES: Summaries = { toolCalls: false, progress: false };

/** The prefix of every tool name of a server named `devhub`, dev-hub's own or not. */
const HUB_PREFIX = `mcp__${HUB_SERVER}__`;

/** The SDK's `query`, narrowed to what the host uses, so tests can pass a fake. */
export type QueryFn = (params: {
  prompt: AsyncIterable<SDKUserMessage>;
  /** The path is required: without it the SDK runs the `claude` it bundles, not the person's. */
  options: Options & { pathToClaudeCodeExecutable: string };
}) => AsyncIterable<SDKMessage> & {
  close(): void;
  /** Stops one subagent (or other task) running inside the query. */
  stopTask?(taskId: string): Promise<void>;
  /** The CLI's answer to initialize: the signed-in account, commands, models and version. */
  initializationResult?(): Promise<
    Pick<SDKControlInitializeResponse, "account" | "commands" | "models" | "claude_code_version">
  >;
  /** Context window usage now; `summary` answers from the last response's usage. */
  getContextUsage?(opts: {
    detail: "summary";
  }): Promise<{ totalTokens: number; maxTokens: number }>;
  /**
   * The settings in force: `applied` holds the model (canonical id) and effort
   * the next turn uses. In the SDK's runtime, not yet in its published types.
   */
  getSettings?(): Promise<{ applied?: { model?: string | null; effort?: string | null } }>;
  /** Ends the current turn; the session stays live. */
  interrupt?(): Promise<unknown>;
  /** The model for the next turns; undefined: Claude Code's default. */
  setModel?(model?: string): Promise<void>;
  /** Session-scoped settings, e.g. `effortLevel` (null: the model's default). */
  applyFlagSettings?(settings: { effortLevel?: Effort | null }): Promise<void>;
  /** The permission mode from now on, the running turn included. */
  setPermissionMode?(mode: PermissionMode): Promise<unknown>;
  /** The MCP servers the CLI holds and their state (typed in the SDK; no model turn). */
  mcpServerStatus?(): Promise<McpServerStatus[]>;
  /** Switches a server on or off; the CLI saves it per project in its config folder. */
  toggleMcpServer?(serverName: string, enabled: boolean): Promise<void>;
  /** Connects a failed or signed-out server again; refused for a disabled one. */
  reconnectMcpServer?(serverName: string): Promise<void>;
  /** The commands and skills available now (they can change mid-session). */
  supportedCommands?(): Promise<SlashCommand[]>;
  /** Re-reads skills from disk and lists them: the commands Claude can load by name (its Skill tool). */
  reloadSkills?(): Promise<{ skills: SlashCommand[] }>;
  /**
   * The plan's usage windows in percent (five-hour, seven-day), as `/usage`
   * reads them; `rate_limits` null where plan limits don't apply. Experimental
   * in the SDK: a CLI that lacks it fails the request, and the events still count.
   */
  usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?(opts?: {
    skipBehaviors?: boolean;
  }): Promise<{ rate_limits_available: boolean; rate_limits: UsageReport }>;
  /**
   * Adds, replaces or removes the MCP servers this method manages. The host
   * adds `devhub` this way, never with the `mcpServers` option, so a rebind
   * can swap it on a running session (agent-teams spike d).
   */
  setMcpServers?(servers: Record<string, McpServerConfig>): Promise<unknown>;
};

/** The commands, skills and models Claude Code offers in a project (sessions.commands). */
export type Catalog = {
  commands: {
    name: string;
    description: string;
    argumentHint: string;
    builtin: boolean;
    /** Claude loads it by name anywhere in a message; else it runs only at the message's start. */
    skill: boolean;
  }[];
  models: {
    value: string;
    displayName: string;
    description: string;
    /** The canonical id the value stands for (e.g. opus: claude-opus-5-5), when reported. */
    resolvedModel: string | null;
    efforts: Effort[];
  }[];
  /** What a session with no model or effort of its own runs on; null where not reported. */
  defaults: CatalogDefaults;
};

export type CatalogDefaults = { model: string | null; effort: Effort | null };

const asEffort = (value: unknown): Effort | null =>
  (EFFORTS as readonly unknown[]).includes(value) ? (value as Effort) : null;

export function toCatalog(
  init: {
    commands: readonly SlashCommand[];
    models: readonly ModelInfo[];
  },
  defaults: CatalogDefaults = { model: null, effort: null },
  /** The skills' names, as Claude Code lists them; null: those not Claude Code's own. */
  skills: ReadonlySet<string> | null = null,
): Catalog {
  return {
    commands: init.commands.map((c) => ({
      name: c.name,
      description: c.description,
      argumentHint: c.argumentHint,
      builtin: c.builtin === true,
      skill: skills ? skills.has(c.name) : c.builtin !== true,
    })),
    models: init.models.map((m) => ({
      value: m.value,
      displayName: m.displayName,
      description: m.description,
      resolvedModel: m.resolvedModel ?? null,
      efforts: m.supportsEffort
        ? (m.supportedEffortLevels ?? []).filter((e): e is Effort =>
            (EFFORTS as readonly string[]).includes(e),
          )
        : [],
    })),
    defaults,
  };
}

export type HostOptions = {
  query: QueryFn;
  /** Path of the `claude` to run; default core's `findClaude`, the person's own. */
  claudePath?: () => string;
  /** The version the `claude` at a path is now; default core's `claudeVersion`. */
  claudeVersion?: typeof claudeVersion;
  /** Model for new sessions; default: the user's own default. */
  model?: string;
  /** Where pasted images are kept; default `${DEV_HUB_HOME}/attachments`. */
  attachmentsDir?: string;
  /** Permission mode for new sessions started without one, over the user's start mode; the manifest passes DEV_HUB_PERMISSION_MODE. */
  permissionMode?: PermissionMode;
  /** The Agent SDK's version, for the version check; default: the one this feature depends on. */
  sdkVersion?: string;
  /** How long after start-up sessions a restart cut off resume; default RESUME_DELAY_MS. */
  resumeDelayMs?: number;
  /** An empty folder a user-wide MCP check runs in; default `${DEV_HUB_HOME}/mcp-probe`. */
  mcpProbeDir?: string;
  /** How often an MCP check looks for servers still starting, and how long it waits; tests shorten them. */
  mcpPollMs?: number;
  mcpWaitMs?: number;
  /** How long past the wait a check may take altogether before it is given up. */
  mcpMarginMs?: number;
  /** How long a sign-in waits for the person, and how often it looks meanwhile. */
  mcpFlowMs?: number;
  mcpFlowPollMs?: number;
  /** Runs `claude mcp add-json` and `remove` (a test's stand-in); default core's `runPersonCommand`. */
  mcpCommand?: (run: CommandRun) => Promise<CommandResult>;
  /** A minute's length for idle compaction's timers (idle-compaction.ts); tests shorten it. */
  minuteMs?: number;
  /**
   * Reads a transcript's metadata, for the session's git branch after each turn: in
   * `configDir`, the session's own provider config folder (its `homeDirectory`), or with
   * `configDir` null in Claude's own folder (the SDK's `getSessionInfo`). Unset, the branch
   * stays unknown.
   */
  sessionInfo?: (
    claudeSessionId: string,
    options: { dir: string; configDir: string | null },
  ) => Promise<{ gitBranch?: string } | undefined>;
};

/** The Agent SDK version this feature depends on (pinned in its package.json). */
function installedSdkVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    return pkg.dependencies?.["@anthropic-ai/claude-agent-sdk"] ?? "";
  } catch {
    return "";
  }
}

/** The modes any agent may send to a session in; looser ones are the user's grant alone. */
const AGENT_MODES: readonly PermissionMode[] = ["default", "plan"];
/**
 * The modes an agent may also steer a session in when it is the session's own (it, or a
 * session it succeeds, started it, or it holds its steer key): auto still has its
 * classifier (docs/specs/start-mode.md, ADR 0002).
 */
const STEER_MODES: readonly PermissionMode[] = START_MODES;

type Status = SessionSummary["status"];
type PermissionItem = Extract<ChatItem, { kind: "permission" }>;
type QuestionItem = Extract<ChatItem, { kind: "question" }>;

type Pending = {
  sessionId: string;
  item: PermissionItem | QuestionItem;
  input: Record<string, unknown>;
  resolve: (result: PermissionResult) => void;
};

type Live = {
  rootId: string;
  projectId: string;
  inbox: ReturnType<typeof createInbox>;
  abort: AbortController;
  mapper: Mapper;
  pending: Map<string, Pending>;
  query?: ReturnType<QueryFn>;
  done?: Promise<void>;
  stopping: boolean;
  /** It runs on dev-hub's MCP server alone (a profile's): the user's servers aren't its own. */
  strictMcp: boolean;
  /** A forked subagent's seed went out with this query's first message. */
  seeded: boolean;
  /** The user interrupted the current turn: a query that ends now ended for that. */
  interrupted: boolean;
  /** The id of the interrupted turn's result just dropped, whose failure note goes too. */
  droppedResult: string | null;
  /** The current turn's result was an error (e.g. model_not_found): it ends as failed. */
  turnFailed: boolean;
  /** Its profile changed (sessions.setProfile's `restart`): a new process takes the next turn. */
  relaunch: boolean;
  /** Its token use while this query runs (token-use.ts); read from the store at its first message. */
  tokens?: TokenState;
  /**
   * Subsessions whose message this query was asked to pass on, until their
   * subagent resumes: the value counts the turn results to wait past.
   */
  relaying: Map<string, number>;
  /**
   * Relay tagging (chat.ts `relayFor`). What each message sent to this query
   * since the last turn began is: the subsession a relay was for, or null for
   * the user's own message. A turn takes every message queued before it
   * starts; Claude Code folds messages sent during a turn into it.
   */
  queued: (string | null)[];
  /** A root turn is under way (it began with a running status, ends idle). */
  turnOpen: boolean;
  /** The subsession this turn's root items are tagged for, or null. */
  turnTag: string | null;
  /** Claude Code started this turn by itself (no message to it): a background task ended. */
  turnSelf: boolean;
  /** Subsessions whose relayed run hasn't ended yet. */
  relayed: Set<string>;
  /**
   * Relayed runs that ended: Claude Code runs one more parent turn for each
   * (from its task notification), a follow-up tagged like the relay.
   */
  followUps: string[];
  /** Root item id → its relay tag: an item replaced later (a tool's result) keeps it. */
  tags: Map<string, string>;
  /** Settles once `devhub` is added (or that failed); the first message waits for it. */
  ready: Promise<void>;
  /** A binding changed while a turn ran: `devhub` is rebuilt once the turn ends. */
  rebind: boolean;
  /**
   * The tool names dev-hub's own `devhub` server serves in this session now:
   * empty until it is attached and while a rebuild swaps it. `canUseTool`
   * lets these through without asking, so a tool a rebuild added (a switch
   * turned on) needs no wider static allow list. A foreign server answering a
   * `devhub` name is refused by `guardHubTools`, in every permission mode.
   */
  served: ReadonlySet<string>;
  /** The rebuild under way, if any: rebuilds of one session run one after another. */
  rebuilding: Promise<void>;
  /**
   * The provider this `claude` process was started on, and what it was
   * launched with (`launchKey`): a process reads both once, so a later change
   * restarts it when idle. Its usage reports and failures are filed under it.
   */
  providerId: string;
  launch: string;
  /** The version of this `claude` process, which an update doesn't change; null until it answers. */
  version: string | null;
  /** Claude refused the sign-in in the turn under way. */
  authFailed: boolean;
  /**
   * What the turn under way heard of a usage limit (auto-switch spec 4.1): a
   * window reached (a `rejected` rate_limit_event), and Claude Code's
   * `rate_limit` API-error message. Both read when the turn ends.
   */
  limitReached: boolean;
  limitError: boolean;
  /**
   * A usage limit stopped the last root turn while a subagent still worked in
   * this process: the move and the carry-on wait until it sits between turns.
   */
  carryOn: boolean;
  /** What the root's last turn ended as (idle, or error when it failed): its status between turns. */
  rest: Status;
};

/** A turn's provider and how its `claude` starts: the binary, environment and flags. */
type RunOn = {
  provider: StoredProvider;
  claude: string;
  env: Record<string, string | undefined>;
  extraArgs: Record<string, string | null>;
};

const LIVE: readonly Status[] = ["starting", "running", "waiting"];
/** A turn under way. */
const TURNING: readonly Status[] = ["starting", "running"];
/** A live query between turns: the last one ended, or failed (its process is still up). */
const BETWEEN_TURNS: readonly Status[] = ["idle", "error"];
const STOP_WAIT_MS = 5000;
/** At most this many turns resumed after a restart run at once (docs/specs/restart-resume.md 4.1). */
const RESUME_AT_ONCE = 3;
/**
 * How long after start-up the resume pass runs: late enough that every feature hears
 * `sessions.resumed`, early enough that the lead's first wake (SETTLE_MS, 5 s) finds
 * its own resumed chat at work rather than clearing its mark with a wake.
 */
const RESUME_DELAY_MS = 3000;
/** What Claude hears for a request shutdown denied. */
const RESTART_DENIED = "dev-hub stopped for a restart.";
const SEED_LIMIT = 100_000;
const PROBE_WAIT_MS = 30_000;
/** How long a restart waits for the old `claude` process to exit before it gives up. */
const RESTART_WAIT_MS = 60_000;
/** How long an account probe waits for the usage request. */
const USAGE_WAIT_MS = 10_000;
/** The usage request is asked of an account at most this often (each turn ends one). */
const USAGE_EVERY_MS = 60_000;
const NAME_LIMIT = 60;
/** How long a live session gets to say what it applies, before the answer is "not known". */
const APPLIED_WAIT_MS = 5_000;

/** AskUserQuestion's input, as the question item shows it. */
const Questions = z
  .array(
    z.object({
      question: z.string(),
      header: z.string(),
      multiSelect: z.boolean().default(false),
      options: z.array(QuestionOption),
    }),
  )
  .min(1);

/**
 * An async queue of user messages: the query's streaming input. It holds
 * every message while a hold is on: until `ready` settles, and while `hold`'s
 * promise runs (a rebind of the session's tools).
 */
function createInbox(ready: Promise<void> = Promise.resolve()) {
  let gate = ready;
  const queued: SDKUserMessage[] = [];
  /** Messages that go ahead of the gate and the queue (idle compaction's `/compact`). */
  const first: SDKUserMessage[] = [];
  let wake: (() => void) | undefined;
  let closed = false;
  async function* messages(): AsyncGenerator<SDKUserMessage> {
    while (true) {
      const urgent = first.shift();
      if (urgent) {
        yield urgent;
        continue;
      }
      await gate;
      const next = queued.shift();
      if (next) {
        yield next;
        continue;
      }
      if (closed) return;
      if (first.length > 0) continue;
      await new Promise<void>((resolve) => (wake = resolve));
      wake = undefined;
    }
  }
  return {
    messages: messages(),
    push(message: SDKUserMessage) {
      queued.push(message);
      wake?.();
    },
    /** Drops what is queued and not yet sent. */
    dropQueued() {
      queued.length = 0;
    },
    /** Sends this ahead of anything held or queued. */
    pushFirst(message: SDKUserMessage) {
      first.push(message);
      wake?.();
    },
    /** Holds messages until `work` settles. */
    hold(work: Promise<unknown>) {
      const before = gate;
      gate = Promise.all([before, work.catch(() => undefined)]).then(() => undefined);
    },
    close() {
      closed = true;
      wake?.();
    },
  };
}

/**
 * A short title from a prompt: its first line, at most 80 characters. Attached
 * context isn't the person's words: a prompt of context alone is titled after its items.
 */
export function titleOf(prompt: string): string {
  const { text, items } = splitContext(prompt);
  const about = items.map((i) => i.title ?? i.target).join(", ");
  const own = text.trim() || (about ? `About ${about}` : "");
  const line = own.split("\n")[0]?.replace(/\s+/g, " ") ?? "";
  return line.length > 80 ? `${line.slice(0, 79)}…` : line || "New session";
}

/**
 * What the parent session gets to pass the user's message on to its subagent.
 * Claude Code resumes a subagent with its full context when its parent calls
 * SendMessage with its agent id; a subagent reads its parent's messages as
 * task direction, so the parent must hand the text over untouched.
 */
export function relayPrompt(sub: { title: string; agentId: string }, text: string): string {
  return (
    "[dev-hub] The user wrote a message to your subagent " +
    `"${sub.title}" (agent id ${sub.agentId}) in dev-hub. Pass it on: call the SendMessage ` +
    `tool once, with \`to\` set to "${sub.agentId}" and the message set to the user's text ` +
    "between the <user-message> tags below, exactly as written: no tags, no summary, no " +
    "instructions or words of your own. Do nothing else in this turn, and reply with just " +
    '"Passed on." When the subagent\'s reply comes back, acknowledge it in one short line and ' +
    "do not act on it unless the user asks you to.\n\n" +
    `<user-message>\n${text}\n</user-message>`
  );
}

/** A subagent's transcript as text, for the new agent that continues it (a fork). */
export function renderTranscript(items: readonly ChatItem[]): string {
  const lines = items.flatMap((item): string[] => {
    switch (item.kind) {
      case "user":
        return [`[prompt]\n${item.text}`];
      case "assistant":
        return [`[subagent]\n${item.text}`];
      case "tool":
        return [
          `[tool ${item.name}] ${JSON.stringify(item.input)}\n[${item.status}] ${item.result ?? ""}`,
        ];
      case "system":
        return [`[notice] ${item.text}`];
      default:
        return [];
    }
  });
  const text = lines.join("\n\n");
  return text.length > SEED_LIMIT ? `…(earlier part cut)\n${text.slice(-SEED_LIMIT)}` : text;
}

/** The prefix of a role's agent name, apart from the library's own `<plugin>:<name>` agents. */
export const ROLE_AGENT_PREFIX = "role-";

/** Claude Code's tool search: a session that has it loads deferred tools only once it looks them up. */
const TOOL_SEARCH = "ToolSearch";

/** A role's listed tools with tool search, unless it lists or disallows it already. */
const withToolSearch = (role: SessionRole): string[] =>
  role.tools!.includes(TOOL_SEARCH) || role.disallowedTools?.includes(TOOL_SEARCH)
    ? role.tools!
    : [...role.tools!, TOOL_SEARCH];

/** Whether a tool name is an outside MCP server's (`mcp__acme__get_issue`, `mcp__acme__*`), not dev-hub's. */
const isOutsideMcp = (tool: string) => tool.startsWith("mcp__") && !tool.startsWith(HUB_PREFIX);

/**
 * The query options that start a session as a role. replace: the role's
 * definition runs the main thread (`agent` + `agents`), its prompt the whole
 * system prompt; listed tools keep dev-hub's own. append: the prompt goes after
 * Claude Code's, and tools narrow the built-in ones. A role that lists its
 * tools gets tool search with them (unless it disallows it), so dev-hub's verbs
 * load only when looked up (its `upFront` ones excepted), and holds no outside
 * MCP server it doesn't name: replace's definition filters them (plugins'
 * servers too); append, whose `tools` narrows only the built-in ones, runs on
 * dev-hub's server alone (`strictMcpConfig`). An appending role whose list
 * names an outside server's tools keeps every server, deferred: a tool's name
 * doesn't reliably give the server's registered name (plugins, claude.ai
 * connectors), so no filter could keep just that one. Never `allowedTools`
 * (that would pre-approve), and never a permission mode, hooks or MCP servers
 * of the role's: the host always sets the mode itself. The session's model and
 * effort are passed as options on both paths; under replace the definition
 * gets them too (its own effort alone doesn't reach the main thread, spike b).
 */
export function roleOptions(
  role: SessionRole,
  session: Pick<SessionSummary, "model" | "effort">,
  brief: string | null = null,
): Partial<Options> {
  if (role.systemPrompt === "append") {
    return {
      systemPrompt: {
        type: "preset",
        preset: "claude_code",
        append: withBrief(role.prompt, brief),
      },
      ...(role.tools
        ? {
            tools: withToolSearch(role),
            ...(role.tools.some(isOutsideMcp) ? {} : { strictMcpConfig: true }),
          }
        : {}),
      ...(role.disallowedTools ? { disallowedTools: role.disallowedTools } : {}),
    };
  }
  const name = `${ROLE_AGENT_PREFIX}${role.name}`;
  const definition: AgentDefinition = {
    description: role.description || role.name,
    // The brief after the role's own prompt, never in its place.
    prompt: withBrief(role.prompt, brief)!,
    ...(role.tools ? { tools: [...withToolSearch(role), `mcp__${HUB_SERVER}__*`] } : {}),
    ...(role.disallowedTools ? { disallowedTools: role.disallowedTools } : {}),
    ...(session.model ? { model: session.model } : {}),
    ...(session.effort ? { effort: session.effort } : {}),
  };
  return { agent: name, agents: { [name]: definition } };
}

/**
 * The query options that make a session what it is: its system prompt, its
 * built-in tools, its model and effort. Every launch spreads them, and
 * `sessionMakeup` reads them back, so what dev-hub shows of an agent is what
 * its session is launched with.
 *
 * A profile session works through dev-hub's tools alone: no built-in tools
 * (Read, Edit, Bash...) but tool search when it names up-front verbs, none of
 * the user's MCP servers. With askUser it may
 * ask the user with buttons; AskUserQuestion stays out of allowedTools, as
 * pre-allowed it would skip canUseTool and return with no answers. Auto memory
 * is off: it is written with the Write tool, which a profile session lacks.
 *
 * The session's brief (brief.ts), when it has one, goes after whatever prompt
 * it appends (a profile's, an appending role's) or after a replacing role's
 * prompt; with neither, it is appended to Claude Code's own.
 */
export function makeupOptions(
  profile: SessionProfile | null,
  role: SessionRole | null,
  session: Pick<SessionSummary, "model" | "effort">,
  brief: string | null = null,
): Partial<Options> {
  return {
    ...(brief && !profile && !role
      ? { systemPrompt: { type: "preset" as const, preset: "claude_code" as const, append: brief } }
      : {}),
    ...(profile
      ? {
          // With up-front verbs, tool search finds the rest; without, every tool loads.
          tools: [
            ...(profile.askUser ? ["AskUserQuestion"] : []),
            ...(profile.upFront ? [TOOL_SEARCH] : []),
          ],
          settings: { autoMemoryEnabled: false },
          settingsDelivery: "argv" as const,
          strictMcpConfig: true,
          systemPrompt: {
            type: "preset" as const,
            preset: "claude_code" as const,
            append: withBrief(profile.appendSystemPrompt, brief),
          },
        }
      : {}),
    ...(role ? roleOptions(role, session, brief) : {}),
    ...(session.model ? { model: session.model } : {}),
    ...(session.effort ? { effort: session.effort } : {}),
  };
}

/** Why a session that may only ask for permissions gets no question through. */
const NO_QUESTIONS =
  "You can't ask the user questions in this session; take your question to whoever you " +
  "report to.";

/**
 * A launch's options for a session that may only ask for permissions: without
 * AskUserQuestion, on the main thread's definition too when a role replaces it.
 */
export function withoutQuestions(
  options: Partial<Options>,
  contact: Contact | undefined,
): Partial<Options> {
  if (contact !== "permissions") return options;
  const off = (list: string[] | undefined) => [...(list ?? []), "AskUserQuestion"];
  const main = options.agent ? options.agents?.[options.agent] : undefined;
  return {
    ...options,
    disallowedTools: off(options.disallowedTools),
    ...(main && options.agent
      ? {
          agents: {
            ...options.agents,
            [options.agent]: { ...main, disallowedTools: off(main.disallowedTools) },
          },
        }
      : {}),
  };
}

/** Whether a session's turn ending can be news to the person (chat.ts `Contact`). */
function isNews(session: SessionSummary): boolean {
  if (session.contact === "permissions") return false;
  return session.contact !== "asks" || session.status === "error";
}

/** What a session is made of (`sessions.makeup`): the pieces of core's AgentMakeup a session decides. */
export type SessionMakeup = {
  /** append: `text` comes after Claude Code's own prompt ("" when nothing is added); replace: it is the whole prompt. */
  systemPrompt: { mode: "append" | "replace"; text: string };
  tools: AgentTool[];
  builtIn: BuiltInTools;
  model: string | null;
  effort: string | null;
};

/** What `sessions.makeup` describes: a stored session, a profile or role as given, or both (given wins). */
export type MakeupInput = {
  sessionId?: string;
  contact?: Contact;
  profile?: SessionProfile;
  role?: SessionRole;
  boundVerbs?: BoundVerb[];
  model?: string | null;
  effort?: Effort | null;
};

/** A session's make-up apart from its dev-hub tools, read back from its launch options. */
export function optionsMakeup(options: Partial<Options>): Omit<SessionMakeup, "tools"> {
  const model = options.model ?? null;
  const effort = typeof options.effort === "string" ? options.effort : null;
  const main = options.agent ? options.agents?.[options.agent] : undefined;
  if (main) {
    // The main thread's definition lists dev-hub's own tools too; those are shown apart.
    const only = main.tools?.filter((t) => !t.startsWith(HUB_PREFIX)) ?? null;
    return {
      systemPrompt: { mode: "replace", text: main.prompt },
      builtIn: { only, except: main.disallowedTools ?? [] },
      model,
      effort,
    };
  }
  const prompt = options.systemPrompt;
  // dev-hub passes only the preset with an append (a profile, an appending role) or nothing.
  const preset = typeof prompt === "object" && "preset" in prompt ? prompt : undefined;
  const text = preset?.append ?? "";
  return {
    systemPrompt: { mode: "append", text },
    builtIn: {
      only: Array.isArray(options.tools) ? options.tools : null,
      except: options.disallowedTools ?? [],
    },
    model,
    effort,
  };
}

/** How long a copy of an attached file is kept (docs/specs/chat-attachments.md). */
const COPIES_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
/** How often old copies are swept while dev-hub runs. */
const SWEEP_EVERY_MS = 24 * 60 * 60 * 1000;

export function createHost(ctx: VerbContext, options: HostOptions) {
  const store = createStore(ctx.db);
  const live = new Map<string, Live>();
  const resuming = new Map<string, Promise<Live>>();
  /** Set while the feature stops (shutdown or a switch): a waiting carry-on starts no turn. */
  let closing = false;
  /** Set while start-up marks what a crash left live as stopped: that is no news to the person. */
  let recovering = false;
  /** The sessions the person's windows show now (sessions.viewing). */
  const viewers = createViewers();
  /** Sessions whose next turn is dev-hub's retry after a usage limit: that one isn't retried. */
  const retrying = new Set<string>();
  /** The resume pass after a restart: sessions still to resume, those whose turn runs, its timers. */
  const restart = {
    queue: [] as string[],
    turning: new Set<string>(),
    timers: new Set<NodeJS.Timeout>(),
    /** The one timer waiting for a usage limit's reset. */
    hold: undefined as NodeJS.Timeout | undefined,
  };
  const claudePath = options.claudePath ?? findClaude;
  const now = () => new Date().toISOString();
  const emit = (event: SessionsEvent | ProvidersEvent | AutoSwitchEvent | IdleCompactionEvent) =>
    ctx.emit(event);
  const providers = createProviderStore(ctx.db);
  const autoSwitch = createAutoSwitchStore(ctx.db);
  const idleCompaction = createIdleCompactionStore(ctx.db);
  /** Compacts agents' idle sessions while their prompt cache is warm (idle-compaction.ts). */
  const compactor = createCompactor({
    settings: () => idleCompaction.get(),
    session: (id) => store.getSession(id),
    quiet: (id) => {
      const l = live.get(id);
      return Boolean(
        l &&
        !l.stopping &&
        !l.turnOpen &&
        !l.carryOn &&
        l.pending.size === 0 &&
        l.queued.length === 0 &&
        l.relaying.size === 0 &&
        l.relayed.size === 0 &&
        !l.rebind &&
        !descendants(id).some((c) => LIVE.includes(c.status)),
      );
    },
    send: (id, until) => {
      const l = live.get(id);
      if (!l || l.stopping) return null;
      l.inbox.pushFirst({
        type: "user",
        message: { role: "user", content: "/compact" },
        parent_tool_use_id: null,
        session_id: "",
        uuid: randomUUID(),
      });
      l.inbox.hold(until);
      return l;
    },
    interrupt: (owner) => void (owner as Live).query?.interrupt?.().catch(() => undefined),
    note: (id, text) => putItem(id, { id: randomUUID(), at: now(), kind: "system", text }),
    minuteMs: options.minuteMs,
  });
  const sdkVersion = options.sdkVersion ?? installedSdkVersion();
  /** Why a provider couldn't be read, in this run only. */
  const unread = new Map<string, string>();
  /** Each provider's last hour of usage readings, for the pace estimate; in this run only. */
  const readings = new Map<string, Readings>();
  /** Providers read with a probe in this run, and the probes under way. */
  const probed = new Set<string>();
  const probing = new Map<string, Promise<void>>();
  /** What was last sent of each provider and of its account state: unchanged sends nothing. */
  const sent = { providers: new Map<string, string>(), states: new Map<string, string>() };

  const summaryOf = (p: StoredProvider): ProviderSummary => ({
    ...p,
    folder: shownFolder(p.directory),
    limits: currentLimits(p.limits, Date.now()),
    readings: readings.get(p.id),
    path: pathOf(p),
    versionNote: versionNote(p.version, sdkVersion),
    error: unread.get(p.id) ?? null,
  });

  /** `sessions.account`'s shape for a provider: who `claude` is there and its usage. */
  const stateOf = (p: StoredProvider): ProviderAccountState => {
    const error = unread.get(p.id) ?? null;
    return {
      account: p.signedIn ? p.account : null,
      signedIn: error ? null : p.signedIn,
      error,
      limits: currentLimits(p.limits, Date.now()),
      id: p.id,
      name: p.name,
      directory: p.directory,
      default: p.default,
    };
  };

  // Former token accounts (LOCAL-63): their tokens leave the secret store once.
  void deleteOldTokens();

  /** When each provider's usage was last read with the usage request. */
  const usageReadAt = new Map<string, number>();
  /** Probes in flight; stopAll ends them. */
  const probes = new Set<AbortController>();
  /** Sessions deleted from dev-hub; a query still winding down writes nothing more for them. */
  const removed = new Set<string>();
  let attachmentStore: Attachments | undefined;
  const attachments = () =>
    (attachmentStore ??= createAttachments(options.attachmentsDir ?? defaultAttachmentsDir()));
  /**
   * Commands and models per project, from a probe (sessions.commands), with the provider
   * launch and the `claude` version it was read from: another one of either reads it again.
   */
  const catalogs = new Map<
    string,
    { on: string; version: string | null; catalog: Promise<Catalog> }
  >();
  /**
   * The model and effort a query applies to its next turn, as Claude Code
   * reports them; nulls where it doesn't say (or doesn't answer in `waitMs`).
   */
  async function appliedOf(query: ReturnType<QueryFn>, waitMs: number): Promise<CatalogDefaults> {
    let timer: NodeJS.Timeout | undefined;
    const applied = await Promise.race([
      query.getSettings?.().then(
        (s) => s.applied,
        () => undefined,
      ),
      new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), waitMs))),
    ]).finally(() => clearTimeout(timer));
    return {
      model: typeof applied?.model === "string" ? applied.model : null,
      effort: asEffort(applied?.effort),
    };
  }

  /**
   * The names of the skills a probe's query lists (what Claude can load by
   * name mid-message); null when its CLI doesn't answer in time or at all.
   */
  async function skillsOf(query: ReturnType<QueryFn>): Promise<ReadonlySet<string> | null> {
    let timer: NodeJS.Timeout | undefined;
    const listed = await Promise.race([
      query.reloadSkills?.().then(
        (r) => r.skills,
        () => undefined,
      ),
      new Promise<undefined>(
        (resolve) => (timer = setTimeout(() => resolve(undefined), PROBE_WAIT_MS)),
      ),
    ]).finally(() => clearTimeout(timer));
    return listed ? new Set(listed.map((s) => s.name)) : null;
  }

  /**
   * Stores and announces `session`; a new one's profile, role and bound verbs
   * are stored first, so the event shows them.
   */
  function save(
    session: SessionSummary,
    extra: {
      profile?: SessionProfile;
      role?: SessionRole;
      boundVerbs?: BoundVerb[];
      briefs?: BoundVerb[];
      startedBy?: string;
      /** Whether startedBy's own agent started it (else a job it made, as the user). */
      startedDirectly?: boolean;
      steerKey?: string;
      /** How it may reach the person (chat.ts `Contact`); absent: all. */
      contact?: Contact;
      /** The provider a new session starts on. */
      provider?: StoredProvider;
      /** The workspace a new session runs in (null or absent: the project folder). */
      directory?: string | null;
    } = {},
  ): SessionSummary {
    if (removed.has(session.id) || (session.parentId && removed.has(session.parentId))) {
      removed.add(session.id);
      return session;
    }
    store.saveSession(session);
    if (extra.profile) store.setProfile(session.id, extra.profile);
    if (extra.role) store.setRole(session.id, extra.role);
    if (extra.boundVerbs) store.setBoundVerbs(session.id, extra.boundVerbs);
    if (extra.briefs) store.setBriefSources(session.id, extra.briefs);
    if (extra.startedBy) {
      store.setStartedBy(session.id, extra.startedBy, extra.startedDirectly === true);
    }
    if (extra.steerKey) store.setSteerKey(session.id, extra.steerKey);
    if (extra.contact && extra.contact !== "all") store.setContact(session.id, extra.contact);
    if (extra.directory) store.setDirectory(session.id, extra.directory);
    if (extra.provider) {
      sessionOn(session.id, extra.provider.id, extra.provider.directory);
    }
    // The stored copy: `continuation` follows from the stored fields.
    const saved = store.getSession(session.id) ?? session;
    emit({ type: "sessions.upserted", session: saved });
    return saved;
  }

  /**
   * A subagent's progress: its own column (saveSession leaves it), then the
   * session as the changed item. A report that changes nothing writes nothing,
   * and `updatedAt` stays: one arrives with every tool call, and it is no
   * change to the session's place in lists sorted by recency.
   */
  function setProgress(id: string, progress: SubagentProgress | null) {
    const session = store.getSession(id);
    if (!session) return;
    if (JSON.stringify(session.progress ?? null) === JSON.stringify(progress)) return;
    store.setProgress(id, progress);
    save(session);
  }

  /** Marks whether a claude process runs for the session, and says so. */
  function setLive(id: string, on: boolean) {
    const session = store.getSession(id);
    if (!session || session.live === on) return;
    store.setLive(id, on);
    save(session);
  }

  function update(id: string, patch: Partial<SessionSummary>): SessionSummary | undefined {
    const session = store.getSession(id);
    if (!session) return undefined;
    if (Object.entries(patch).every(([k, v]) => session[k as keyof SessionSummary] === v)) {
      return session;
    }
    const next = { ...session, ...patch, updatedAt: now() };
    // A turn ended while no window of the person's showed it: unread (unread.ts), for a
    // session the person follows (T-68).
    if (
      "status" in patch &&
      isNews(next) &&
      endsTurn(session, next, {
        ownStop: closing || recovering,
        subsessionTurn: subagentTurn(id),
        hadOutput: () => hadOutput(id),
      }) &&
      !viewers.sees(id) &&
      store.engaged(id)
    ) {
      store.setUnread(id, true);
    }
    const saved = save(next);
    // A resumed turn ended (or never started): the next one may go.
    if ("status" in patch && restart.turning.has(id) && !TURNING.includes(saved.status)) {
      restart.turning.delete(id);
      queueMicrotask(resumeNext);
    }
    return saved;
  }

  /**
   * Queries whose process just ended, until their session's last status is
   * set: the turn they ran still says whose it was (subagentTurn).
   */
  const ending = new Map<string, Live>();

  /** Whether the session's current turn is a subagent's (unread.ts): relayed, or self-started. */
  function subagentTurn(id: string): boolean {
    const l = live.get(id) ?? ending.get(id);
    return l !== undefined && (l.turnTag !== null || l.turnSelf);
  }

  /** Whether the session's latest turn wrote anything: an assistant reply since the last message to it. */
  function hadOutput(id: string): boolean {
    const items = store.items(id);
    for (let i = items.length - 1; i >= 0; i--) {
      const kind = items[i]?.kind;
      if (kind === "assistant") return true;
      if (kind === "user") return false;
    }
    return false;
  }

  /** Sets when a top-level session was archived (null: not) and says so; `updatedAt` stays. */
  function setArchived(session: SessionSummary, at: string | null): SessionSummary {
    if ((session.archivedAt ?? null) === at) return session;
    store.setArchived(session.id, at);
    return save(session);
  }

  /** Sets a top-level session's unread flag and says so; `updatedAt` stays (no change to its place). */
  function setUnread(session: SessionSummary, on: boolean): SessionSummary {
    if ((session.unread ?? false) === on) return session;
    store.setUnread(session.id, on);
    return save(session);
  }

  /**
   * Text streamed into items not yet stored again (per session, per item id):
   * deltas aren't stored per token, so `transcript` reads the text from here
   * and a page loading mid-stream gets the text the next delta's offset follows.
   */
  const streamed = new Map<string, Map<string, string>>();

  function putItem(sessionId: string, item: ChatItem) {
    if (removed.has(sessionId)) return;
    const texts = streamed.get(sessionId);
    // A turn's result ends its streams (an interrupted one never stores them again).
    if (item.kind === "result") streamed.delete(sessionId);
    else texts?.delete(item.id);
    store.saveItem(sessionId, item);
    emit({ type: "sessions.item", sessionId, item });
  }

  /** Stored items with the text streamed into them since they were stored. */
  function withStreamed(sessionId: string, items: ChatItem[]): ChatItem[] {
    const texts = streamed.get(sessionId);
    if (!texts?.size) return items;
    return items.map((item) => {
      const text = texts.get(item.id);
      return text !== undefined && (item.kind === "assistant" || item.kind === "thinking")
        ? { ...item, text }
        : item;
    });
  }

  function mustGet(id: string): SessionSummary {
    const session = removed.has(id) ? undefined : store.getSession(id);
    if (!session) throw new VerbFailure(`there is no session with id "${id}"`);
    return session;
  }

  /** Whether a session runs a query of its own: a top-level one or a forked subagent. */
  const ownsQuery = (s: SessionSummary) =>
    s.kind === "session" || s.claudeSessionId !== null || live.has(s.id) || resuming.has(s.id);

  /** The session whose query runs a (sub)session: itself, or the nearest such ancestor. */
  function ownerOf(session: SessionSummary): SessionSummary {
    let current = session;
    while (!ownsQuery(current) && current.parentId) {
      const parent = store.getSession(current.parentId);
      if (!parent) break;
      current = parent;
    }
    return current;
  }

  /** The store folders of a session's attached files: its own, then its ancestors'. */
  function fileFolders(session: SessionSummary): string[] {
    const folders: string[] = [];
    for (let s: SessionSummary | undefined = session; s;) {
      folders.push(ctx.files!.copies.folder(s.id));
      s = s.parentId ? store.getSession(s.parentId) : undefined;
    }
    return folders;
  }

  /** The top-level session a (sub)session belongs to. */
  function rootOf(session: SessionSummary): SessionSummary {
    let current = session;
    while (current.parentId) {
      const parent = store.getSession(current.parentId);
      if (!parent) break;
      current = parent;
    }
    return current;
  }

  const waitingIn = (l: Live, sessionId: string) =>
    [...l.pending.values()].some((p) => sessionId === l.rootId || p.sessionId === sessionId);

  /** Sets a status, keeping `waiting` while a request in that session is unanswered. */
  function setStatus(l: Live | undefined, sessionId: string, status: Status) {
    if (l && status === "running" && waitingIn(l, sessionId)) status = "waiting";
    update(sessionId, { status });
  }

  function apply(l: Live, effect: Effect) {
    switch (effect.type) {
      case "subsession": {
        const at = now();
        save({
          ...effect.session,
          claudeSessionId: null,
          projectId: l.projectId,
          kind: "subagent",
          agentId: null,
          continuation: null,
          model: null,
          effort: null,
          // A subagent runs in its parent's query, so in its mode.
          permissionMode: store.getSession(l.rootId)?.permissionMode ?? "default",
          groupId: null,
          context: null,
          status: "running",
          createdAt: at,
          updatedAt: at,
        });
        return;
      }
      case "item":
        // dev-hub's idle compaction ends no turn: its result goes unseen, its notice is reworded.
        if (effect.sessionId === l.rootId && compactor.compacting(l.rootId, l)) {
          const { item } = effect;
          if (item.kind === "result" || item.id.endsWith(":failure")) return;
          if (item.kind === "system") return putItem(l.rootId, compactor.notice(l.rootId, l, item));
        }
        // An interrupted turn ends with its "Interrupted." notice, not a failed
        // result; a message queued before the interrupt gets a turn of its own.
        if (l.interrupted && effect.item.kind === "result" && effect.sessionId === l.rootId) {
          l.interrupted = false;
          l.droppedResult = effect.item.id;
          return;
        }
        // Nor with the mapper's note on why that result failed.
        if (l.droppedResult !== null && effect.item.id === `${l.droppedResult}:failure`) {
          l.droppedResult = null;
          return;
        }
        if (effect.item.kind === "result" && effect.sessionId === l.rootId) {
          l.turnFailed = effect.item.isError;
        }
        return putItem(effect.sessionId, tagged(l, effect.sessionId, effect.item));
      case "delta":
        // Not stored per token: the mapper stores the block when it ends.
        if (removed.has(effect.sessionId)) return;
        if (!streamed.has(effect.sessionId)) streamed.set(effect.sessionId, new Map());
        streamed.get(effect.sessionId)?.set(effect.item.id, effect.item.text);
        return emit({
          type: "sessions.delta",
          sessionId: effect.sessionId,
          itemId: effect.item.id,
          text: effect.text,
          offset: effect.item.text.length - effect.text.length,
        });
      case "status":
        // The session stays idle through dev-hub's compaction; its end lets held messages go.
        if (effect.sessionId === l.rootId && compactor.compacting(l.rootId, l)) {
          if (effect.status === "running") return;
          // What the compaction heard of a usage limit is no next turn's business.
          l.limitReached = false;
          l.limitError = false;
          compactor.ended(l.rootId, l);
          return;
        }
        if (effect.sessionId === l.rootId && effect.status === "running" && !l.turnOpen) {
          beginTurn(l);
        }
        if (effect.status === "running") l.relaying.delete(effect.sessionId);
        else if (l.relayed.delete(effect.sessionId)) l.followUps.push(effect.sessionId);
        // A failed turn leaves its session between turns too, marked failed until the next.
        const failed = l.turnFailed;
        if (effect.sessionId === l.rootId && effect.status === "idle" && l.turnFailed) {
          l.turnFailed = false;
          l.rest = "error";
          setStatus(l, effect.sessionId, "error");
        } else {
          if (effect.sessionId === l.rootId && effect.status === "idle") l.rest = "idle";
          setStatus(l, effect.sessionId, effect.status);
        }
        if (effect.sessionId === l.rootId && effect.status === "idle") {
          l.turnOpen = false;
          l.turnTag = null;
          relayTurnEnded(l);
          if (l.rebind) void rebind(l);
          retryOnLimit(l, failed);
          compactor.idle(l.rootId);
        }
        carryOn(l);
        return;
      case "agentId":
        update(effect.sessionId, { agentId: effect.agentId });
        return;
      case "progress":
        return setProgress(effect.sessionId, effect.progress);
      case "claudeSessionId":
        update(l.rootId, { claudeSessionId: effect.id });
        // Claude is up: a forked subagent's seed has reached it.
        if (l.seeded) store.setSeed(l.rootId, null);
    }
  }

  /**
   * A root turn begins: it is a relay's (tagged) when every message it takes
   * is a relay, the follow-up of an ended relayed run when it takes none (Claude
   * Code started it), and the user's own otherwise.
   */
  function beginTurn(l: Live) {
    compactor.busy(l.rootId);
    l.turnOpen = true;
    const taken = l.queued.splice(0);
    l.turnSelf = taken.length === 0;
    if (taken.length === 0) l.turnTag = l.followUps.shift() ?? null;
    else if (taken.every((t) => t !== null)) {
      l.turnTag = taken[0]!;
      // A relay folded into an earlier turn: this turn is also its follow-up.
      l.followUps = l.followUps.filter((id) => !taken.includes(id));
    } else l.turnTag = null;
  }

  /** A root item gets the relay tag of the turn it first appeared in, and keeps it. */
  function tagged(l: Live, sessionId: string, item: ChatItem): ChatItem {
    if (sessionId !== l.rootId) return item;
    const tag = l.tags.get(item.id) ?? l.turnTag;
    if (!tag) return item;
    l.tags.set(item.id, tag);
    return { ...item, relayFor: tag };
  }

  /** A turn ended: a subagent not resumed by the turn that relayed to it never will be. */
  function relayTurnEnded(l: Live) {
    for (const [sessionId, wait] of l.relaying) {
      if (wait > 0) {
        l.relaying.set(sessionId, wait - 1);
        continue;
      }
      l.relaying.delete(sessionId);
      l.relayed.delete(sessionId);
      putItem(sessionId, {
        id: randomUUID(),
        at: now(),
        kind: "system",
        text: "The parent session didn't pass the message on. Send it again, or write to the parent.",
      });
      update(sessionId, { status: "idle" });
    }
  }

  /**
   * Every subagent running inside a root's query, at any depth. A session
   * taken over before forks existed (kind "session") and a forked subagent run
   * their own queries, so the walk stops there.
   */
  function descendants(rootId: string): SessionSummary[] {
    return store
      .children(rootId)
      .filter((c) => c.kind !== "session" && !live.has(c.id))
      .flatMap((c) => [c, ...descendants(c.id)]);
  }

  function settle(l: Live, requestId: string, result: PermissionResult, item: ChatItem) {
    const pending = l.pending.get(requestId);
    if (!pending) return;
    l.pending.delete(requestId);
    putItem(pending.sessionId, item);
    pending.resolve(result);
    if (!l.stopping) {
      if (!waitingIn(l, pending.sessionId)) setStatus(l, pending.sessionId, "running");
      // The root runs again only if its own turn is open; between turns it goes back to rest.
      if (!waitingIn(l, l.rootId))
        setStatus(l, l.rootId, l.turnOpen || l.queued.length > 0 ? "running" : l.rest);
    }
  }

  function denyAll(l: Live, message: string) {
    for (const [requestId, p] of l.pending) {
      const item: ChatItem =
        p.item.kind === "question"
          ? { ...p.item, status: "answered", answers: null }
          : { ...p.item, status: "denied" };
      settle(l, requestId, { behavior: "deny", message }, item);
    }
  }

  function canUseTool(l: Live): CanUseTool {
    return (toolName, input, opts) => {
      if (l.stopping) return Promise.resolve({ behavior: "deny", message: "The session stopped." });
      const sessionId = l.mapper.subsessionForAgent(opts.agentID) ?? l.rootId;
      const requestId = randomUUID();
      const base = { id: `request:${requestId}`, at: now(), requestId };
      // A session that may only ask for permissions (a room's member) never asks a question:
      // launched without the tool, and refused here should the CLI ask anyway.
      if (toolName === "AskUserQuestion" && store.getSession(l.rootId)?.contact === "permissions") {
        return Promise.resolve({ behavior: "deny", message: NO_QUESTIONS });
      }
      const questions =
        toolName === "AskUserQuestion" ? Questions.safeParse(input.questions) : null;
      const item: PermissionItem | QuestionItem = questions?.success
        ? { ...base, kind: "question", questions: questions.data, status: "pending", answers: null }
        : { ...base, kind: "permission", toolName, input, status: "pending" };
      return new Promise<PermissionResult>((resolve) => {
        l.pending.set(requestId, { sessionId, item, input, resolve });
        putItem(sessionId, item);
        setStatus(l, sessionId, "waiting");
        setStatus(l, l.rootId, "waiting");
        opts.signal.addEventListener(
          "abort",
          () => {
            const p = l.pending.get(requestId);
            if (!p) return;
            const cancelled: ChatItem =
              p.item.kind === "question"
                ? { ...p.item, status: "answered", answers: null }
                : { ...p.item, status: "denied" };
            settle(l, requestId, { behavior: "deny", message: "Cancelled." }, cancelled);
          },
          { once: true },
        );
      });
    };
  }

  /**
   * Decides every `devhub` tool call. One dev-hub's own server serves now runs
   * unasked in every mode (a bare name in `allowedTools` would do the same but
   * shadow `canUseTool`: the SDK's CLAUDE_SDK_CAN_USE_TOOL_SHADOWED warning). One
   * it doesn't answer is refused: a user's server of the same name (the `devhub`
   * CLI's MCP server) would run outside the session's scope and switches. A
   * PreToolUse hook runs before the permission mode and the allow rules, so its
   * decision holds in every mode, bypassPermissions included. Only the SDK host
   * registers a server of source "sdk"; where the CLI doesn't report the
   * server, the names dev-hub's server serves now decide. A name dev-hub's
   * server has but doesn't serve now falls through to the mode and `canUseTool`.
   */
  function guardHubTools(l: Live): HookCallback {
    return async (input) => {
      if (input.hook_event_name !== "PreToolUse" || !input.tool_name.startsWith(HUB_PREFIX))
        return {};
      const served = l.served.has(input.tool_name);
      const own = input.mcp_server ? input.mcp_server.source === "sdk" : served;
      if (own && served && !l.stopping) {
        return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } };
      }
      if (own) return {};
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason:
            `${input.tool_name} isn't served by dev-hub's own tools in this session, so ` +
            "dev-hub refuses it; the user can check the session in dev-hub",
        },
      };
    };
  }

  /** Hands servers to the CLI: one it reports it couldn't connect counts as failed. */
  async function attach(
    set: NonNullable<ReturnType<QueryFn>["setMcpServers"]>,
    servers: Record<string, McpServerConfig>,
  ) {
    const result = (await set(servers)) as { errors?: Record<string, string> } | undefined;
    const error = result?.errors?.[HUB_SERVER];
    if (error) throw new Error(error);
  }

  /** dev-hub's server failed to attach or swap: the session says so (unless it is stopping). */
  function toolsFailed(l: Live, error: unknown, what: string) {
    console.error(`dev-hub: couldn't ${what} dev-hub's tools in session ${l.rootId}`, error);
    if (l.stopping) return;
    putItem(l.rootId, {
      id: randomUUID(),
      at: now(),
      kind: "system",
      text:
        "dev-hub's own tools couldn't be added to this session, so it runs without them. " +
        "Stop the session and send a message to try again.",
    });
  }

  async function consume(l: Live, query: AsyncIterable<SDKMessage>) {
    let failure: string | undefined;
    try {
      for await (const message of query) {
        if (message.type === "rate_limit_event") {
          noteRateLimit(l, message.rate_limit_info);
          if (message.rate_limit_info.status === "rejected") l.limitReached = true;
        }
        if (
          message.type === "assistant" &&
          message.error === "rate_limit" &&
          message.parent_tool_use_id === null
        ) {
          l.limitError = true;
        }
        // Claude refused the sign-in (a login that ended, a wrapper's token refused): the
        // provider says so until a turn on it works.
        if (message.type === "assistant" && message.error === "authentication_failed") {
          l.authFailed = true;
          noteProblem(l.providerId, "notSignedIn");
        }
        if (message.type === "result") {
          if (!message.is_error && !l.authFailed) noteProblem(l.providerId, null);
          l.authFailed = false;
        }
        // Claude Code changed the mode itself (e.g. leaving plan mode once the user
        // approved the plan): the session shows, and resumes in, what the CLI runs.
        if (message.type === "system" && message.subtype === "status" && message.permissionMode) {
          update(l.rootId, { permissionMode: message.permissionMode });
        }
        // Before the result's effects: the summary they save carries its cost.
        const costWas = message.type === "result" ? store.getSession(l.rootId) : undefined;
        noteTokens(l, message);
        compactor.heard(l.rootId, l, message);
        for (const effect of l.mapper.map(message)) apply(l, effect);
        // A result that left the status as it was (a queued message goes on) still shows its cost.
        if (costWas && store.getSession(l.rootId)?.status === costWas.status) {
          const now = store.getSession(l.rootId);
          if (now && now.estimatedCostUsd !== costWas.estimatedCostUsd) save(now);
        }
        if (message.type === "result") {
          refreshContext(l);
          refreshBranch(l);
          void readUsage(l.providerId, l.query);
        }
      }
    } catch (error) {
      // An interrupted turn can end the query with an error: it is over, not failed.
      if (!l.stopping && !l.interrupted) {
        failure = error instanceof Error ? error.message : String(error);
      }
    } finally {
      // A process started after this one (a restart) owns the session now: leave its state be.
      const replaced = live.has(l.rootId) && live.get(l.rootId) !== l;
      if (!replaced) ending.set(l.rootId, l);
      if (!replaced) {
        live.delete(l.rootId);
        setLive(l.rootId, false);
      }
      denyAll(l, "The session stopped.");
      compactor.processEnded(l.rootId, l, l.stopping);
      if (!replaced) compactor.busy(l.rootId);
      const root = replaced ? undefined : store.getSession(l.rootId);
      if (l.interrupted && !l.stopping && failure === undefined) {
        if (root && LIVE.includes(root.status)) update(l.rootId, { status: "idle" });
      } else if (!l.stopping && root && LIVE.includes(root.status) && failure === undefined) {
        failure = "Claude Code exited.";
      }
      const reason = l.stopping ? "The session stopped." : (failure ?? "Claude Code exited.");
      for (const effect of l.mapper.finish(reason)) apply(l, effect);
      if (failure !== undefined) {
        putItem(l.rootId, { id: randomUUID(), at: now(), kind: "system", text: failure });
        if (!replaced) update(l.rootId, { status: "error" });
      } else if (l.stopping && !replaced && root?.status !== "error") {
        // A failed session stays failed, so it stays to review; others read as stopped.
        update(l.rootId, { status: "stopped" });
      }
      for (const child of replaced ? [] : descendants(l.rootId)) {
        if (LIVE.includes(child.status)) update(child.id, { status: "stopped" });
      }
      if (ending.get(l.rootId) === l) ending.delete(l.rootId);
    }
  }

  async function projectPath(projectId: string): Promise<string> {
    if (!ctx.call) throw new Error("sessions needs ctx.call to find the project's folder");
    const { projects } = (await ctx.call("projects.list", { includeHidden: true })) as {
      projects: { id: string; path: string }[];
    };
    const project = projects.find((p) => p.id === projectId);
    if (!project) throw new VerbFailure(`there is no project with id "${projectId}"`);
    return project.path;
  }

  /**
   * The folder a new session runs in: the project's (null) or, for `directory`, a folder
   * inside it that workspaces reports as one of the project's workspaces (ADR 0005). The
   * same check for every caller; anything else is refused.
   */
  async function workingFolder(projectId: string, directory?: string): Promise<string | null> {
    const root = await projectPath(projectId);
    if (directory === undefined) return null;
    if (!isAbsolute(directory)) throw new VerbFailure("a session's directory is an absolute path");
    const real = (path: string) => {
      try {
        return realpathSync.native(path);
      } catch {
        return null;
      }
    };
    const at = real(directory);
    const rootAt = real(root) ?? root;
    if (!at || !statSync(at).isDirectory()) {
      throw new VerbFailure(`there is no folder ${directory}`);
    }
    if (at === rootAt) return null;
    if (!at.startsWith(rootAt + sep)) {
      throw new VerbFailure(`${directory} isn't inside the project's folder ${root}`);
    }
    if (!ctx.call || !ctx.verb?.(WORKSPACE_VERB)) {
      throw new VerbFailure(
        "a session runs in its project's folder or in one of its tickets' workspaces; " +
          "workspaces is off",
      );
    }
    const { workspace } = (await ctx.call(WORKSPACE_VERB, { projectId, path: directory })) as {
      workspace: { path: string } | null;
    };
    if (!workspace || real(workspace.path) !== at) {
      throw new VerbFailure(`${directory} isn't one of the project's workspaces`);
    }
    // Its real path: a symlinked spelling is stored as the folder it names.
    return at;
  }

  /**
   * The folder a session's `claude` runs in: its (top session's) workspace, else the
   * project's. Checked again at every start and resume as at the first (ADR 0005): a
   * folder swapped since for a link elsewhere, or one workspaces no longer knows, refuses;
   * one that is gone refuses too, since its transcript is keyed by that folder.
   */
  async function folderOf(session: SessionSummary): Promise<string> {
    const directory = rootOf(session).directory ?? null;
    if (directory === null) return projectPath(session.projectId);
    if (!existsSync(directory)) {
      throw new VerbFailure(
        `this session ran in the workspace ${directory}, which is gone; start a new session`,
      );
    }
    const at = await workingFolder(session.projectId, directory);
    if (at !== directory) {
      throw new VerbFailure(
        `this session's workspace ${directory} now leads to ${at ?? "the project folder"}; ` +
          "start a new session",
      );
    }
    return directory;
  }

  /**
   * The plugin folders a session in the project loads (dev-hub's common
   * library and the project's personal one), from library.plugins when that
   * verb is registered; none when it isn't.
   */
  async function sessionPlugins(projectId: string): Promise<SdkPluginConfig[]> {
    if (!ctx.call || !ctx.verb?.(PLUGINS_VERB)) return [];
    const { plugins } = (await ctx.call(PLUGINS_VERB, { projectId })) as {
      plugins: { path: string }[];
    };
    return plugins.map(({ path }) => ({ type: "local", path }));
  }

  /**
   * Which of Claude Code's own summaries this project asks for: its
   * `summaries` customisation, asked of core at each launch, so a switch in
   * Settings holds from the next start or resume. Both off without core's
   * verb (a bare test) or when it can't be read.
   */
  async function summariesFor(projectId: string): Promise<Summaries> {
    if (!ctx.call || !ctx.verb?.(CUSTOMISATIONS_VERB)) return NO_SUMMARIES;
    try {
      const { customisations } = (await ctx.call(CUSTOMISATIONS_VERB, {
        project: projectId,
        feature: "sessions",
        name: SUMMARIES,
      })) as { customisations: { document: unknown }[] };
      const document = customisations[0]?.document;
      return { toolCalls: toolCallSummariesOn(document), progress: progressSummariesOn(document) };
    } catch (error) {
      console.warn("dev-hub: couldn't read the summaries setting; summaries stay off:", error);
      return NO_SUMMARIES;
    }
  }

  /**
   * Starts the query. Resolve `claude`, the plugins (which can fail) and the
   * project's settings before marking the session starting. A profile session
   * loads no plugins and runs no subagents.
   */
  function launch(
    session: SessionSummary,
    cwd: string,
    plugins: SdkPluginConfig[],
    summaries: Summaries,
    on: RunOn,
    /** The session's brief, built just before (`briefFor`); null: none. */
    brief: string | null = null,
  ): Live {
    let toolsReady!: () => void;
    const ready = new Promise<void>((resolve) => (toolsReady = resolve));
    const l: Live = {
      rootId: session.id,
      projectId: session.projectId,
      inbox: createInbox(ready),
      abort: new AbortController(),
      mapper: createMapper({
        rootId: session.id,
        newId: randomUUID,
        now,
        knownAgent: (agentId) => store.byAgentId(agentId)?.id,
      }),
      pending: new Map(),
      stopping: false,
      strictMcp: false,
      seeded: false,
      interrupted: false,
      droppedResult: null,
      turnFailed: false,
      relaunch: false,
      relaying: new Map(),
      queued: [],
      turnOpen: false,
      turnSelf: false,
      turnTag: null,
      relayed: new Set(),
      followUps: [],
      tags: new Map(),
      ready,
      rebind: false,
      served: new Set(),
      rebuilding: Promise.resolve(),
      providerId: on.provider.id,
      launch: launchKey(on.provider),
      version: null,
      authFailed: false,
      limitReached: false,
      limitError: false,
      carryOn: false,
      rest: "idle",
    };
    // The provider this turn runs on, and where its transcript lives from its first start.
    const home = session.claudeSessionId ? (session.homeDirectory ?? null) : on.provider.directory;
    if (session.accountId !== on.provider.id || (session.homeDirectory ?? null) !== home) {
      sessionOn(session.id, on.provider.id, home, session.accountId);
      save({ ...session, updatedAt: now() });
    }
    const profile = store.getProfile(session.id);
    const role = store.getRole(session.id);
    const tools = toolsFor(session);
    const makeup = withoutQuestions(makeupOptions(profile, role, session, brief), session.contact);
    l.strictMcp = makeup.strictMcpConfig === true;
    const query = options.query({
      prompt: l.inbox.messages,
      options: {
        // The provider's binary, flags and environment (`runOn`): the user's own setup (D6).
        pathToClaudeCodeExecutable: on.claude,
        ...(Object.keys(on.extraArgs).length > 0 ? { extraArgs: on.extraArgs } : {}),
        // DEV_HUB_SESSION_ID names the session to what runs in it (it proves
        // nothing: every call without a paired browser's session is an agent's
        // anyway, ADR 0006); DEV_HUB_URL (set by app/server.ts) is this
        // dev-hub, so a `devhub` here doesn't reach another instance.
        // The tool-call summaries variable follows the project's setting, whatever
        // dev-hub's own environment says.
        env: {
          ...on.env,
          DEV_HUB_SESSION_ID: session.id,
          [TOOL_SUMMARIES_ENV]: summaries.toolCalls ? "1" : undefined,
        },
        cwd,
        // The folders of the files the user attached, its own and its ancestors' (a forked
        // subagent reads what its parents got), so Claude reads them without asking (T-50).
        ...(ctx.files ? { additionalDirectories: fileFolders(session) } : {}),
        settingSources: ["user", "project", "local"],
        includePartialMessages: true,
        forwardSubagentText: true,
        // Claude Code's own written progress line for each running subagent, about
        // every 30 s on the subagent's model (it spends usage): the project's setting.
        ...(summaries.progress ? { agentProgressSummaries: true } : {}),
        abortController: l.abort,
        canUseTool: canUseTool(l),
        // Every `devhub` tool call is checked to come from dev-hub's own server, and one
        // it serves now (read verbs, opening a view; a profile's wider set; bound verbs)
        // runs unasked; the server itself is added below, with setMcpServers. "block":
        // a guard that fails refuses the call. Claude Code 2.1.325 (what SDK 0.3.325
        // bundles) and later honour it; the SDK refuses a session on one that doesn't.
        hooks: {
          PreToolUse: [
            { matcher: `${HUB_PREFIX}.*`, hooks: [guardHubTools(l)], onFailure: "block" },
          ],
        },
        // The library's skills and agents, beside the project's own (namespaced).
        // A profile session gets none: it has no Skill or Agent tool to use them
        // with, and a plugin folder may grow hooks or MCP servers it must not run.
        ...(plugins.length > 0 ? { plugins } : {}),
        // Its profile's or role's prompt and built-in tools, its model and effort.
        ...makeup,
        ...(session.claudeSessionId ? { resume: session.claudeSessionId } : {}),
        // Always given, so the user's terminal defaultMode doesn't apply: dev-hub asks in
        // its own UI. Bypass is allowed as an option so the user can switch to it live;
        // only sessions.setPermissionMode (risk approve: the user's call) chooses it.
        permissionMode: session.permissionMode,
        allowDangerouslySkipPermissions: true,
      },
    });
    l.query = query;
    live.set(session.id, l);
    // Said with the session's next change (it starts, then runs): no event of its own.
    store.setLive(session.id, true);
    // `devhub` goes in through setMcpServers, so sessions.bind can swap it later; the
    // first message waits for the answer. A failure leaves the session without dev-hub's
    // tools (and says so); the hook refuses any other server's `devhub` tools meanwhile.
    if (tools.server && query.setMcpServers) {
      attach(query.setMcpServers.bind(query), { [HUB_SERVER]: tools.server })
        .then(() => void (l.served = new Set(tools.allowedTools)))
        .catch((error: unknown) => toolsFailed(l, error, "add"))
        .finally(toolsReady);
    } else toolsReady();
    l.done = consume(l, query);
    // The account as this session's `claude` sees it; a resumed session's
    // context is known once the CLI has read its transcript.
    query
      .initializationResult?.()
      .then((init) => {
        l.version = init.claude_code_version ?? null;
        noteInit(l.providerId, init);
        if (session.claudeSessionId) refreshContext(l);
      })
      .catch(() => undefined);
    return l;
  }

  /**
   * Records the user's message (text null: the user didn't write it) and hands
   * it to the query. Sent while Claude works, Claude Code reads it in the same
   * turn once the running tool calls finish (priority "next", its default).
   * `relayFor`: the message is a relay to that subsession, not the user's own.
   */
  function sendTo(
    l: Live,
    sessionId: string,
    text: string | null,
    prompt: string,
    saved: readonly SavedImage[] = [],
    relayFor: string | null = null,
    from?: string,
    /** Files the user attached, already copied: listed on the item, their paths in the prompt. */
    files: readonly SentFile[] = [],
  ) {
    const uuid = randomUUID();
    prompt = withFiles(prompt, files);
    l.interrupted = false;
    l.queued.push(relayFor);
    if (relayFor === null) {
      // The user wrote to the parent: what follows is theirs, not a relay's.
      l.followUps.length = 0;
      l.relayed.clear();
      l.turnTag = null;
    }
    if (text !== null) {
      const list = saved.map((s) => s.attachment);
      putItem(sessionId, {
        id: uuid,
        at: now(),
        kind: "user",
        text,
        attachments: list,
        ...(files.length > 0 ? { files: [...files] } : {}),
        ...(from ? { from } : {}),
      });
    }
    const content =
      saved.length === 0
        ? prompt
        : [
            ...saved.map(({ attachment, data }) => ({
              type: "image" as const,
              source: { type: "base64" as const, media_type: attachment.mediaType, data },
            })),
            ...(prompt ? [{ type: "text" as const, text: prompt }] : []),
          ];
    l.inbox.push({
      type: "user",
      message: { role: "user", content },
      parent_tool_use_id: null,
      session_id: "",
      uuid,
    });
  }

  /**
   * Starts a short `claude` with no prompt, hooks or tools and no transcript,
   * hands its query to `use` and closes it after; stopAll ends it. It runs
   * on dev-hub's MCP server alone (none of the user's), unless `mcp` asks for
   * the user's own MCP config: those servers then start, as in a real launch.
   */
  async function withProbe<T>(
    cwd: string,
    settingSources: NonNullable<Options["settingSources"]>,
    plugins: SdkPluginConfig[],
    provider: StoredProvider | undefined,
    mcp: boolean,
    use: (query: ReturnType<QueryFn>, abort: AbortController) => Promise<T>,
  ): Promise<T> {
    const abort = new AbortController();
    probes.add(abort);
    let query: ReturnType<QueryFn> | undefined;
    try {
      if (!provider) throw new VerbFailure("dev-hub has no Claude provider to run on");
      const { claude, env, extraArgs } = startOf(provider);
      if (closing || abort.signal.aborted) throw new VerbFailure("dev-hub is stopping");
      // No message ever goes in; the input ends with the probe.
      const idle = createInbox();
      abort.signal.addEventListener("abort", () => idle.close());
      query = options.query({
        prompt: idle.messages,
        options: {
          pathToClaudeCodeExecutable: claude,
          env,
          ...(Object.keys(extraArgs).length > 0 ? { extraArgs } : {}),
          cwd,
          abortController: abort,
          persistSession: false,
          settingSources,
          ...(plugins.length > 0 ? { plugins } : {}),
          settings: { disableAllHooks: true },
          // Nothing secret in them; the other way needs `claude` 2.1.327 or newer.
          settingsDelivery: "argv",
          ...(mcp ? {} : { strictMcpConfig: true, mcpServers: {} }),
          tools: [],
        },
      });
      const running = query;
      void (async () => {
        try {
          for await (const _ of running);
        } catch {
          // Closed below; nothing to report.
        }
      })();
      return await use(query, abort);
    } finally {
      probes.delete(abort);
      abort.abort();
      query?.close();
    }
  }

  /** Starts a short `claude` just to read its answer to initialize (see `withProbe`). */
  function probeInit(
    cwd: string,
    settingSources: NonNullable<Options["settingSources"]>,
    plugins: SdkPluginConfig[] = [],
    provider: StoredProvider | undefined = providers.byDefault(),
    withUsage = false,
  ): Promise<
    Pick<SDKControlInitializeResponse, "account" | "commands" | "models"> & {
      defaults: CatalogDefaults;
      skills: ReadonlySet<string> | null;
    }
  > {
    return withProbe(cwd, settingSources, plugins, provider, false, async (query, abort) => {
      let timer: NodeJS.Timeout | undefined;
      try {
        if (!query.initializationResult) throw new Error("this Agent SDK can't read its start-up");
        const init = await Promise.race([
          query.initializationResult(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error("Claude Code didn't answer in time")),
              PROBE_WAIT_MS,
            );
            abort.signal.addEventListener("abort", () => reject(new Error("dev-hub is stopping")));
          }),
        ]);
        const id = provider!.id;
        noteInit(id, init);
        // A provider probe also reads its usage windows, so they show before any turn.
        // readUsage gives up after USAGE_WAIT_MS on its own.
        if (withUsage) await readUsage(id, query, true);
        // Asked of a query with no model or effort of its own: Claude Code's defaults.
        const applied = await appliedOf(query, PROBE_WAIT_MS);
        // DEV_HUB_MODEL stands in for the model, as in new sessions; the effort
        // Claude Code reported was for its own model, so it isn't claimed for this one.
        const defaults = options.model ? { model: options.model, effort: null } : applied;
        return { ...init, defaults, skills: await skillsOf(query) };
      } finally {
        clearTimeout(timer);
      }
    });
  }

  /** The commands and models of a project, from a probe there. */
  async function probe(projectId: string): Promise<Catalog> {
    const cwd = await projectPath(projectId);
    try {
      const init = await probeInit(
        cwd,
        ["user", "project", "local"],
        await sessionPlugins(projectId),
      );
      return toCatalog(init, init.defaults, init.skills);
    } catch (error) {
      throw new VerbFailure(
        `couldn't read the project's commands: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** The MCP module's view of the host (mcp/seam.ts). */
  const mcpHost: McpHost = {
    place(providerId) {
      const provider = providerId ? mustGetProvider(providerId) : providers.byDefault();
      if (!provider) throw new VerbFailure("dev-hub has no Claude provider to run on");
      const folder = folderKey(provider);
      return {
        providerId: provider.id,
        folder,
        sharing: providers
          .all()
          .filter((p) => folderKey(p) === folder)
          .map((p) => p.id),
      };
    },
    async probe(providerId, projectId, use, hold) {
      if (closing) throw new VerbFailure("dev-hub is stopping");
      const provider = mustGetProvider(providerId);
      let cwd: string;
      let plugins: SdkPluginConfig[] = [];
      if (projectId) {
        cwd = await projectPath(projectId);
        plugins = await sessionPlugins(projectId);
      } else {
        cwd =
          options.mcpProbeDir ??
          join(process.env.DEV_HUB_HOME ?? join(homedir(), ".dev-hub"), "mcp-probe");
        mkdirSync(cwd, { recursive: true });
      }
      return await withProbe(
        cwd,
        ["user", "project", "local"],
        plugins,
        provider,
        true,
        async (query, abort) => {
          if (!query.mcpServerStatus || !query.toggleMcpServer || !query.reconnectMcpServer) {
            throw new VerbFailure("this Agent SDK can't list MCP servers");
          }
          // A request that never answers must not hold a list forever.
          let timer: NodeJS.Timeout | undefined;
          const deadline = new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => {
                abort.abort();
                reject(new VerbFailure("Claude Code didn't answer in time"));
              },
              (hold?.holdMs ?? options.mcpWaitMs ?? 10_000) + (options.mcpMarginMs ?? 5_000),
            );
          });
          // Whoever asked can end it (a sign-in given up), even mid-request.
          const stopped = new Promise<never>((_, reject) => {
            const onAbort = () => reject(new VerbFailure("dev-hub stopped that check"));
            if (hold?.signal?.aborted) onAbort();
            hold?.signal?.addEventListener("abort", () => (abort.abort(), onAbort()), {
              once: true,
            });
          });
          stopped.catch(() => undefined);
          try {
            return await Promise.race([use(query as McpQuery, abort.signal), deadline, stopped]);
          } finally {
            clearTimeout(timer);
          }
        },
      );
    },
    async each(folder, projectId, action) {
      const sessions = [...live.values()].filter((l) => {
        const provider = providers.get(l.providerId);
        return (
          !l.stopping &&
          !l.strictMcp &&
          l.query?.mcpServerStatus !== undefined &&
          provider !== undefined &&
          folderKey(provider) === folder &&
          (projectId === null || l.projectId === projectId)
        );
      });
      await Promise.all(
        sessions.map(async (l) => {
          try {
            await action(l.query as McpQuery);
          } catch {
            // The message could carry a server's address; the session's id is enough to look.
            console.warn(`dev-hub: an MCP change didn't reach session ${l.rootId}`);
          }
        }),
      );
    },
    async command(providerId, projectId, args, stdin) {
      if (closing) throw new VerbFailure("dev-hub is stopping");
      const provider = mustGetProvider(providerId);
      const { claude } = startOf(provider);
      let cwd: string;
      if (projectId) cwd = await projectPath(projectId);
      else {
        cwd =
          options.mcpProbeDir ??
          join(process.env.DEV_HUB_HOME ?? join(homedir(), ".dev-hub"), "mcp-probe");
        mkdirSync(cwd, { recursive: true });
      }
      try {
        const run = options.mcpCommand ?? runPersonCommand;
        const result = await run({
          command: claude,
          args,
          cwd,
          // Only the provider's own setting reaches it, beside the cut environment's few names.
          // The folder is always named: the cut would drop dev-hub's own, and the command would
          // write to ~/.claude.json where the list is not read from.
          env: { CLAUDE_CONFIG_DIR: provider.directory ?? ownFolder(), ...provider.env },
          ...(stdin !== undefined ? { stdin } : {}),
          timeoutMs: 20_000,
        });
        return result.code === 0;
      } catch {
        return false;
      }
    },
    env: (providerId) => startOf(mustGetProvider(providerId)).env,
    emit,
    pollMs: options.mcpPollMs ?? 300,
    waitMs: options.mcpWaitMs ?? 10_000,
    flowMs: options.mcpFlowMs ?? 10 * 60_000,
    flowPollMs: options.mcpFlowPollMs ?? 2_000,
  };

  /** The live query of a top-level session (or forked subagent); configure and interrupt act on it. */
  function ownQuery(session: SessionSummary, action: string): Live | undefined {
    if (!ownsQuery(session)) {
      throw new VerbFailure(
        `can't ${action} the subagent "${session.title}" on its own: it runs inside its parent session "${ownerOf(session).id}"`,
      );
    }
    const l = live.get(session.id);
    return l && !l.stopping ? l : undefined;
  }

  const self = {
    list(projectId?: string, archived?: boolean): SessionSummary[] {
      return store.listSessions(projectId, archived);
    },

    /** Out of the sidebar, never deleted: only a top-level session is archived. */
    archive(id: string): SessionSummary {
      const session = mustGet(id);
      if (session.parentId) {
        throw new VerbFailure("only a top-level session is archived; its subsessions go with it");
      }
      // Out of the person's sight, so nothing in it waits to be read.
      store.setUnread(id, false);
      return setArchived({ ...session, unread: false }, session.archivedAt ?? now());
    },

    unarchive: (id: string): SessionSummary => setArchived(mustGet(id), null),

    /** Whether a restart cut the session off and dev-hub is still to resume it: its turn isn't over. */
    willResume: (id: string): boolean => store.getRestartMark(id) !== null && store.restartResume(),

    /** The requests waiting for the user in live sessions, oldest first. */
    pending(projectId?: string): { sessionId: string; item: ChatItem }[] {
      return [...live.values()]
        .filter((l) => projectId === undefined || l.projectId === projectId)
        .flatMap((l) => [...l.pending.values()])
        .map(({ sessionId, item }) => ({ sessionId, item }))
        .sort((x, y) => x.item.at.localeCompare(y.item.at));
    },

    /** One session or subagent, or undefined for an unknown (or removed) id. */
    find(id: string): SessionSummary | undefined {
      return removed.has(id) ? undefined : store.getSession(id);
    },

    /** The project's folder (from projects.list), or a VerbFailure for an unknown id. */
    projectPath,

    /**
     * Refuses an agent's message to, or stop of, a session the user put in a mode looser
     * than default or plan (or one under such a top-level session): that grant was for the
     * user's own work. The one exception is auto, for the session's own agent: the session
     * that started it or one that succeeds that session (`by.session`), or a feature holding
     * its steer key (`by.steerKey`, a room's deliveries). acceptEdits, dontAsk and
     * bypassPermissions stay the user's alone (docs/specs/start-mode.md, ADR 0002).
     */
    refuseLooseForAgent(id: string, by: { session?: string; steerKey?: string } = {}): void {
      let session = mustGet(id);
      const modes = [session.permissionMode];
      while (session.parentId) {
        const parent = store.getSession(session.parentId);
        if (!parent) break;
        session = parent;
        modes.push(session.permissionMode);
      }
      const loose = modes.find((mode) => !AGENT_MODES.includes(mode));
      if (!loose) return;
      if (modes.every((mode) => STEER_MODES.includes(mode)) && steers(session, by)) return;
      throw new VerbFailure(
        `the user put this session in the ${loose} permission mode, so only they send to or ` +
          "stop it; an agent may do so for sessions in default or plan mode, and in auto for " +
          "a session it (or a chat it continues) started or its room",
      );
    },

    /** The mode new sessions start in when none is asked for, and Claude Code's own default. */
    startMode(): { mode: StartMode; claudeDefault: PermissionMode | null } {
      return { mode: store.startMode(), claudeDefault: claudeDefaultMode() };
    },

    setStartMode(mode: StartMode): StartMode {
      store.setStartMode(mode);
      emit({ type: "sessions.startMode", mode });
      return mode;
    },

    /** Whether sessions a restart cut off resume by themselves (the user's switch). */
    restartResume(): boolean {
      return store.restartResume();
    },

    idleCompaction(): IdleCompactionSettings {
      return idleCompaction.get();
    },

    setIdleCompaction(patch: Partial<IdleCompactionSettings>): IdleCompactionSettings {
      const settings = { ...idleCompaction.get(), ...patch };
      idleCompaction.set(settings);
      emit({ type: "sessions.idleCompaction", settings });
      compactor.settingsChanged();
      return settings;
    },

    setRestartResume(on: boolean): boolean {
      store.setRestartResume(on);
      emit({ type: "sessions.restartResume", on });
      return on;
    },

    /**
     * The start hook: after `resumeDelayMs`, resumes the sessions the last shutdown
     * marked (with the switch on) or drops the marks (off).
     */
    scheduleResume(): void {
      closing = false;
      later(beginResume, options.resumeDelayMs ?? RESUME_DELAY_MS);
      sweepCopies();
    },

    /** Records that `id` continues `predecessor` (a later lead chat): it steers what that one started. */
    setPredecessor(id: string, predecessor: string): SessionSummary {
      const session = mustGet(id);
      if (id === predecessor) throw new VerbFailure("a session can't succeed itself");
      if (session.parentId) throw new VerbFailure("only a top-level session succeeds another");
      store.setPredecessor(id, predecessor);
      return session;
    },

    /**
     * Records a fork of a session started outside dev-hub (sessions.adopt) as
     * an idle dev-hub session holding its history; its first message resumes it.
     */
    adopt(fork: {
      claudeSessionId: string;
      /** The original's Claude Code session id; sessions.external leaves it out from now on. */
      forkedFrom: string;
      projectId: string;
      title: string;
      history: ChatItem[];
    }): SessionSummary {
      const at = now();
      const session: SessionSummary = {
        id: randomUUID(),
        claudeSessionId: fork.claudeSessionId,
        projectId: fork.projectId,
        parentId: null,
        kind: "session",
        title: `${fork.title} (continued)`,
        agentType: null,
        agentId: null,
        continuation: null,
        // DEV_HUB_MODEL (options.model) stands in for "default", as in new sessions.
        model: options.model ?? null,
        effort: null,
        // A copy starts asking again; the user can change it in the composer.
        permissionMode: "default",
        groupId: null,
        context: null,
        forkedFrom: fork.forkedFrom,
        status: "idle",
        createdAt: at,
        updatedAt: at,
      };
      // History first, so a window that opens it on the event finds it.
      store.saveSession(session);
      for (const item of fork.history) store.saveItem(session.id, item);
      return save(session);
    },

    transcript(id: string): { session: SessionSummary; items: ChatItem[] } {
      return { session: mustGet(id), items: withStreamed(id, store.items(id)) };
    },

    /** Without a prompt (profile sessions only), it waits idle until sessions.send starts Claude. */
    async start(
      projectId: string,
      prompt: string | undefined,
      extra: {
        model?: string | null;
        effort?: Effort | null;
        permissionMode?: PermissionMode;
        attachments?: NewImage[];
        /** Other files, copied into the session's own folder; Claude gets their paths. */
        files?: NewFile[];
        /** How it runs, when it works only through dev-hub (sessions.startWithProfile). */
        profile?: SessionProfile;
        /** The role it runs as (its prompt and tool limits), kept for every resume. */
        role?: SessionRole;
        /** Verbs bound into its dev-hub tools, kept for every resume. */
        boundVerbs?: BoundVerb[];
        /** Read verbs its brief is built from at every launch (brief.ts). */
        briefs?: BoundVerb[];
        /** The dev-hub session whose own tools start it (sessions.start's `ctx.session`). */
        startedBy?: string;
        /**
         * Whether startedBy's own agent started it with its tools (an agent's call), rather
         * than a schedule or trigger it made, calling as the user on its behalf.
         */
        startedDirectly?: boolean;
        /** A key the starting feature keeps to steer it in auto (sessions.start's steerKey). */
        steerKey?: string;
        /** The workspace it runs in, inside the project folder (sessions.start's directory). */
        directory?: string;
        /** How it may reach the person (sessions.start's contact). */
        contact?: Contact;
      } = {},
    ): Promise<SessionSummary> {
      if (extra.profile && extra.role) {
        throw new VerbFailure("a session runs either with a profile or as a role, not both");
      }
      for (const b of extra.boundVerbs ?? []) checkBinding(b);
      for (const b of extra.briefs ?? []) checkBriefSource(b);
      const directory = await workingFolder(projectId, extra.directory);
      const cwd = directory ?? (await projectPath(projectId));
      // DEV_HUB_MODEL (options.model) stands in for "default" in new sessions.
      const asked = extra.model !== undefined ? extra.model : (options.model ?? null);
      // The default provider, or with auto-switch the first with room (and the model it
      // runs there), and how its `claude` starts, before anything is stored.
      const picked = nextProvider({ claudeSessionId: null, accountId: null, model: asked });
      const on = picked.to ? runOnProvider(picked.to) : runOn({ claudeSessionId: null });
      const model = picked.to ? picked.model : asked;
      const plugins = extra.profile ? [] : await sessionPlugins(projectId);
      const wanted = await summariesFor(projectId);
      // A profile session runs no subagents.
      const summaries = { ...wanted, progress: !extra.profile && wanted.progress };
      // Checked first: a refused image or file leaves no session behind.
      const checked = checkFiles(extra.files ?? []);
      if (checked.length > 0 && !prompt) {
        throw new VerbFailure("a session starts with a prompt; write one beside the files");
      }
      const images = attachments().save(extra.attachments ?? []);
      const id = randomUUID();
      // The copies go in the new session's folder before it is saved: a failed write leaves nothing.
      let sent: SentFile[] = [];
      if (checked.length > 0) {
        try {
          sent = await copyFiles(ctx.files?.copies, id, checked);
        } catch (error) {
          attachments().remove(images.map((s) => s.attachment));
          throw error;
        }
      }
      const at = now();
      const session = save(
        {
          id,
          claudeSessionId: null,
          projectId,
          parentId: null,
          kind: "session",
          title: titleOf(prompt ?? ""),
          agentType: null,
          agentId: null,
          continuation: null,
          model,
          effort: extra.effort ?? null,
          // A profile session has no editing tools to govern: it runs in the default mode, which
          // the composer doesn't offer to change.
          // Otherwise: the mode asked for, DEV_HUB_PERMISSION_MODE, then the user's start mode.
          permissionMode: extra.profile
            ? "default"
            : (extra.permissionMode ?? options.permissionMode ?? store.startMode()),
          groupId: null,
          context: null,
          status: prompt ? "starting" : "idle",
          createdAt: at,
          updatedAt: at,
        },
        {
          profile: extra.profile,
          role: extra.role,
          boundVerbs: extra.boundVerbs,
          briefs: extra.briefs,
          startedBy: extra.startedBy,
          startedDirectly: extra.startedDirectly,
          steerKey: extra.steerKey,
          contact: extra.contact,
          provider: on.provider,
          directory,
        },
      );
      if (prompt) {
        // A new session has no brief to clear: with no source, it launches at once.
        const brief = extra.briefs?.length ? await briefFor(session.id) : null;
        sendTo(
          launch(mustGet(session.id), cwd, plugins, summaries, on, brief),
          session.id,
          prompt,
          prompt,
          images,
          null,
          undefined,
          sent,
        );
      }
      return mustGet(session.id);
    },

    /** The session's profile from its next launch on (a live one keeps its own until then). */
    setProfile(id: string, profile: SessionProfile, restart = false): SessionSummary {
      const session = mustGet(id);
      const old = store.getProfile(id);
      if (!old) {
        throw new VerbFailure(
          "this session has no profile; start one with sessions.startWithProfile",
        );
      }
      store.setProfile(id, profile);
      // A process launched with the old profile gives way before its next turn.
      const l = live.get(id);
      if (restart && l && JSON.stringify(old) !== JSON.stringify(profile)) l.relaunch = true;
      return session;
    },

    /**
     * Binds a verb into a session's dev-hub tools, replacing an earlier binding
     * of the same verb. A live session gets it from its next turn: its `devhub`
     * server is removed and added again, rebuilt (between turns: a running turn
     * finishes first). A stopped one gets it when it resumes.
     */
    async bind(id: string, binding: BoundVerb): Promise<SessionSummary> {
      const session = mustGet(id);
      if (session.kind !== "session") {
        throw new VerbFailure("only a top-level session takes bound verbs");
      }
      checkBinding(binding);
      const others = store.getBoundVerbs(id).filter((b) => b.verb !== binding.verb);
      store.setBoundVerbs(id, [...others, binding]);
      const l = live.get(id);
      if (l) await rebindBetweenTurns(l);
      return mustGet(id);
    },

    /**
     * Names a read verb a session's brief is built from (brief.ts), replacing
     * an earlier one of the same verb; `bind` null takes it off. Read at the
     * session's next launch or resume: a running one keeps the brief it
     * launched with until then.
     */
    setBrief(
      id: string,
      source: { verb: string; bind: Record<string, unknown> | null },
    ): SessionSummary {
      const session = mustGet(id);
      if (session.kind !== "session") {
        throw new VerbFailure("only a top-level session has a brief");
      }
      const sources = store.getBriefSources(id);
      if (source.bind === null) {
        const others = sources.filter((b) => b.verb !== source.verb);
        if (others.length !== sources.length) store.setBriefSources(id, others);
        return session;
      }
      const wanted = { verb: source.verb, bind: source.bind };
      checkBriefSource(wanted);
      // In place: the parts keep their order, so the prompt (and its cache) stays the same.
      const at = sources.findIndex((b) => b.verb === source.verb);
      if (at >= 0 && JSON.stringify(sources[at]) === JSON.stringify(wanted)) return session;
      store.setBriefSources(
        id,
        at >= 0 ? sources.map((b, i) => (i === at ? wanted : b)) : [...sources, wanted],
      );
      return session;
    },

    /**
     * How a top-level session may reach the person (chat.ts `Contact`). A running
     * session gets the question tool's change at its next launch; what is news
     * follows at once.
     */
    setContact(id: string, contact: Contact): SessionSummary {
      const session = mustGet(id);
      if (session.kind !== "session") {
        throw new VerbFailure("only a top-level session has a contact; a subsession follows it");
      }
      if (session.contact === contact) return session;
      store.setContact(id, contact);
      return save(mustGet(id));
    },

    /** Its token use and estimated cost so far (token-use.ts); zeros before its first call. */
    tokenUse(id: string): TokenUse {
      mustGet(id);
      return tokenUseOf(store.getTokenUse(id) ?? newTokenState(false));
    },

    /** The brief the session last launched with, and when; null when it had none. */
    brief(id: string): { text: string; at: string } | null {
      mustGet(id);
      return store.getBrief(id);
    },

    /**
     * What a session is made of, from the code its launch runs: the launch
     * options' prompt, built-in tools, model and effort (`makeupOptions`), and
     * the tools its `devhub` server would serve (`hubToolSpecs`). A stored
     * session's profile, role, bound verbs, model and effort are the starting
     * point; what the call gives replaces them. Starts nothing.
     */
    makeup(input: MakeupInput): SessionMakeup {
      const stored = input.sessionId === undefined ? undefined : mustGet(input.sessionId);
      const id = stored?.id;
      if (input.profile && input.role) {
        throw new VerbFailure("a session runs either with a profile or as a role, not both");
      }
      // A given profile or role describes another kind of session: the stored other one is left out.
      const profile = input.profile ?? (id && !input.role ? store.getProfile(id) : null);
      const role = input.role ?? (id && !input.profile ? store.getRole(id) : null);
      if (profile && role) {
        throw new VerbFailure("a session runs either with a profile or as a role, not both");
      }
      const bound = input.boundVerbs ?? (id ? store.getBoundVerbs(id) : []);
      // A session not started yet gets DEV_HUB_MODEL (options.model), as sessions.start gives it.
      const session = {
        model:
          input.model !== undefined ? input.model : stored ? stored.model : (options.model ?? null),
        effort: input.effort !== undefined ? input.effort : (stored?.effort ?? null),
      };
      const specs = hubToolSpecs(
        ctx.db,
        ctx.verbs?.() ?? [],
        profile,
        bound,
        agentOf(profile, role),
      );
      const contact = input.contact ?? stored?.contact;
      return {
        ...optionsMakeup(withoutQuestions(makeupOptions(profile, role, session), contact)),
        tools: toolsMakeup(specs),
      };
    },

    /**
     * An agent's tool switches changed (`hub.agentToolsChanged`): each live
     * session running as that agent gets its tools rebuilt, between turns.
     */
    async agentToolsChanged(agent: string): Promise<void> {
      const of = (id: string) => agentOf(store.getProfile(id), store.getRole(id))?.key;
      const matching = [...live.values()].filter((l) => of(l.rootId) === agent);
      await Promise.all(matching.map(rebindBetweenTurns));
    },

    /**
     * The running features changed (`hub.features`): each live session whose
     * dev-hub tools differ now (a feature's verbs came or went) gets them
     * rebuilt, between turns. A session that keeps the same tools is left alone.
     */
    async featuresChanged(): Promise<void> {
      const changed = [...live.values()].filter((l) => {
        const session = store.getSession(l.rootId);
        if (!session) return false;
        const wanted = toolsFor(session).allowedTools;
        return wanted.length !== l.served.size || wanted.some((name) => !l.served.has(name));
      });
      await Promise.all(changed.map(rebindBetweenTurns));
    },

    /** `from` labels a message that isn't the user's own (sessions.send). */
    async send(
      id: string,
      text: string,
      images: NewImage[] = [],
      from?: string,
      files: NewFile[] = [],
    ): Promise<SessionSummary> {
      const session = mustGet(id);
      // Checked before anything changes; copied once nothing can refuse the message.
      const checked = checkFiles(files);
      // A message brings an archived session (a subsession's root) back, once nothing refuses it.
      const revive = () => {
        const root = store.getSession(rootOf(session).id);
        if (root?.archivedAt) setArchived(root, null);
      };
      // Written to first: it goes on from this message, not from a resume. A message to a
      // subagent that resumes in place restarts its owner's query, so the owner's goes too.
      store.setRestartMark(id, null);
      store.setRestartMark(ownerOf(session).id, null);
      if (session.kind === "subagent" && session.continuation === "resume") {
        if (images.length > 0 || checked.length > 0) {
          throw new VerbFailure(
            "images and files can't be passed on to a subagent; send text only",
          );
        }
        revive();
        return relay(session, text, from);
      }
      // Checked first: a refused image changes nothing (no fork, no query, the seed kept).
      const saved = attachments().save(images);
      if (session.kind === "subagent") prepareFork(session);
      // The copies go in the session's own folder, which its launch lets Claude read (a forked
      // subagent launches its own query). A failed write or launch takes back what was saved.
      const undo = (sent: readonly SentFile[]) => {
        attachments().remove(saved.map((s) => s.attachment));
        const files = ctx.files;
        if (files) for (const f of sent) void files.copies.remove(id, f.name);
      };
      // No files, no wait: a message without them reaches its launch in the same tick as before.
      let sent: SentFile[] = [];
      if (checked.length > 0) {
        try {
          sent = await copyFiles(ctx.files?.copies, id, checked);
        } catch (error) {
          undo([]);
          throw error;
        }
      }
      // Removed while the copies were written: they go with it.
      if (!store.getSession(id)) {
        undo(sent);
        throw new VerbFailure("this session was removed");
      }
      // Someone's message goes first: a carry-on still waiting for a subagent is dropped.
      const waiting = live.get(id);
      if (waiting && from !== "dev-hub") waiting.carryOn = false;
      switchBeforeTurn(id);
      let l: Live;
      try {
        l = await liveFor(id);
      } catch (error) {
        undo(sent);
        throw error;
      }
      revive();
      // A forked subagent (or a session taken over before forks existed) hands
      // Claude its transcript with the first message of a query; the seed is
      // cleared once Claude is up (init), so a launch that fails before that
      // sends it again next time.
      const seed = l.seeded ? null : store.getSeed(id);
      if (seed) l.seeded = true;
      sendTo(l, id, text, seed ? `${seed}\n\n${text}` : text, saved, null, from, sent);
      if (BETWEEN_TURNS.includes(mustGet(id).status)) setStatus(l, id, "running");
      return mustGet(id);
    },

    /**
     * Sets a session's model and effort. A live session switches from its next
     * turn on; a stopped one uses them when it resumes.
     */
    async configure(
      id: string,
      patch: { model?: string | null; effort?: Effort | null },
    ): Promise<SessionSummary> {
      const session = mustGet(id);
      const l = ownQuery(session, "configure");
      // Each change is stored once the CLI took it, so a later refusal leaves
      // the session showing what the CLI runs.
      const tell = async (change: () => Promise<void> | undefined) => {
        try {
          await change();
        } catch (error) {
          throw new VerbFailure(
            `Claude Code refused the change: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      };
      const { model, effort } = patch;
      // Chosen again counts in a process older than the installed `claude`: there "opus" is
      // still the old Opus. That one may refuse a model it doesn't know; the next one won't.
      const old = model !== undefined && l ? await leaveOldVersion(l) : false;
      if (model !== undefined && model !== session.model) {
        const change = () => l?.query?.setModel?.(model ?? undefined);
        if (old) await change()?.catch(() => undefined);
        else await tell(change);
        update(id, { model });
      }
      if (effort !== undefined && effort !== session.effort) {
        await tell(() => l?.query?.applyFlagSettings?.({ effortLevel: effort }));
        update(id, { effort });
      }
      return mustGet(id);
    },

    /**
     * Sets what Claude may do without asking. A live session switches at once
     * (the running turn included); a stopped or idle one resumes in it.
     */
    async setPermissionMode(id: string, mode: PermissionMode): Promise<SessionSummary> {
      const session = mustGet(id);
      const l = ownQuery(session, "change the permission mode of");
      if (mode === session.permissionMode) return session;
      if (l?.query) {
        if (!l.query.setPermissionMode) {
          throw new VerbFailure("this Agent SDK can't change a live session's permission mode");
        }
        try {
          await l.query.setPermissionMode(mode);
        } catch (error) {
          throw new VerbFailure(
            `Claude Code refused the change: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      return update(id, { permissionMode: mode }) ?? mustGet(id);
    },

    /** Ends Claude's current turn; the session stays live for the next message. */
    async interrupt(id: string): Promise<SessionSummary> {
      const session = mustGet(id);
      const l = ownQuery(session, "interrupt");
      if (!l || !LIVE.includes(session.status) || session.status === "starting") return session;
      // The person's message waits behind dev-hub's idle compaction: it is dropped, unsent,
      // and the compaction goes on.
      if (compactor.pending(id)) {
        l.inbox.dropQueued();
        l.queued.length = 0;
        putItem(id, {
          id: `${INTERRUPTED_PREFIX}${randomUUID()}`,
          at: now(),
          kind: "system",
          text: "Interrupted.",
        });
        update(id, { status: l.rest });
        return mustGet(id);
      }
      if (!l.query?.interrupt) throw new VerbFailure("this Agent SDK can't interrupt a turn");
      l.interrupted = true;
      denyAll(l, "The user interrupted.");
      await l.query.interrupt();
      putItem(id, {
        id: `${INTERRUPTED_PREFIX}${randomUUID()}`,
        at: now(),
        kind: "system",
        text: "Interrupted.",
      });
      return mustGet(id);
    },

    /** The image bytes of an attachment, for showing it. */
    attachment(id: string) {
      return attachments().read(id);
    },

    /** What the MCP module (mcp/) needs of the host. */
    mcp: mcpHost,

    /**
     * The commands, skills and models Claude Code offers in a project: from a
     * live session there, else from a short probe. The models and Claude Code's
     * defaults come from the probe (cached until `claude` or the default provider
     * changes): a live session answers what its process started with, which an
     * update leaves behind, and its own defaults may differ (/model, /effort
     * typed in its chat).
     */
    async commands(projectId: string, refresh = false): Promise<Catalog> {
      const provider = providers.byDefault();
      const on = provider ? `${provider.id} ${launchKey(provider)}` : "";
      const version = provider
        ? await versionOf(provider, await projectPath(projectId).catch(() => undefined))
        : null;
      const cached = () => {
        const known = catalogs.get(projectId);
        // A version that can't be read says nothing about the list.
        const fresh = known?.on === on && (version === null || known.version === version);
        return refresh || !fresh ? undefined : known?.catalog;
      };
      let probed = cached();
      const probeOnce = () => {
        // Another call may have started one meanwhile.
        const under = cached();
        if (under) return under;
        const next = probe(projectId);
        catalogs.set(projectId, { on, version, catalog: next });
        next.catch(() => {
          if (catalogs.get(projectId)?.catalog === next) catalogs.delete(projectId);
        });
        return next;
      };
      const running = [...live.values()].find(
        (l) =>
          l.projectId === projectId &&
          !l.stopping &&
          l.query?.initializationResult !== undefined &&
          // A profile session loads no plugins: its commands aren't the project's.
          !store.getProfile(l.rootId),
      );
      if (running?.query?.initializationResult) {
        try {
          const init = await running.query.initializationResult();
          const commands = (await running.query.supportedCommands?.()) ?? init.commands;
          probed ??= probeOnce();
          // Skills from the probe: reloading a live session's would drop its caches.
          const { defaults, skills, models } = await probed.then(
            (c) => ({
              models: c.models,
              defaults: c.defaults,
              skills: new Set(c.commands.filter((x) => x.skill).map((x) => x.name)),
            }),
            () => ({ defaults: { model: null, effort: null }, skills: null, models: null }),
          );
          const own = toCatalog({ commands, models: init.models }, defaults, skills);
          return models ? { ...own, models } : own;
        } catch {
          // Fall back to the probe.
        }
      }
      return await (probed ?? probeOnce());
    },

    /**
     * The model and effort a live session's next turn uses, as Claude Code
     * reports them (its own /model or /effort included); null when it isn't
     * running, or runs inside its parent.
     */
    async applied(id: string): Promise<CatalogDefaults | null> {
      const session = mustGet(id);
      if (!ownsQuery(session)) return null;
      const l = live.get(id);
      if (!l?.query || l.stopping) return null;
      const applied = await appliedOf(l.query, APPLIED_WAIT_MS);
      return applied.model === null && applied.effort === null ? null : applied;
    },

    async stop(id: string): Promise<SessionSummary> {
      const session = mustGet(id);
      // Stopped by the user (or an agent): it never resumes by itself.
      store.setRestartMark(id, null);
      restart.queue = restart.queue.filter((q) => q !== id);
      if (!ownsQuery(session)) return stopSubagent(session);
      // A resume in flight would start a query after this stop; let it start, then stop it.
      await resuming.get(id)?.catch(() => undefined);
      const l = live.get(id);
      if (!l) {
        if (LIVE.includes(session.status)) return update(id, { status: "stopped" }) ?? session;
        return session;
      }
      await stopLive(l);
      return mustGet(id);
    },

    answer(input: {
      id: string;
      requestId: string;
      decision: "allow" | "deny";
      answers?: Record<string, string>;
      message?: string;
    }): ChatItem {
      const session = mustGet(input.id);
      const l = live.get(ownerOf(session).id);
      const pending = l?.pending.get(input.requestId);
      if (!l || !pending) {
        throw new VerbFailure(
          `no pending request "${input.requestId}" in session "${input.id}"; it may have been answered or the session stopped`,
        );
      }
      const { item } = pending;
      let result: PermissionResult;
      let answered: ChatItem;
      if (item.kind === "question") {
        if (input.decision === "allow") {
          // An answer is a label or the person's own words; a blank one is no answer.
          const answers = Object.fromEntries(
            Object.entries(input.answers ?? {}).map(([q, a]) => [q, a.trim()]),
          );
          const missing = item.questions.filter((q) => !answers[q.question]);
          if (missing.length > 0) {
            throw new VerbFailure(
              `answer every question: missing ${missing.map((q) => JSON.stringify(q.question)).join(", ")}`,
            );
          }
          result = { behavior: "allow", updatedInput: { ...pending.input, answers } };
          answered = { ...item, status: "answered", answers };
        } else {
          result = {
            behavior: "deny",
            message: input.message ?? "The user chose not to answer.",
          };
          answered = { ...item, status: "answered", answers: null };
        }
      } else if (input.decision === "allow") {
        result = { behavior: "allow", updatedInput: pending.input };
        answered = { ...item, status: "allowed" };
      } else {
        result = { behavior: "deny", message: input.message ?? "The user denied this tool call." };
        answered = { ...item, status: "denied" };
      }
      settle(l, input.requestId, result, answered);
      return answered;
    },

    /**
     * The account state of a session's provider (the default's without one):
     * read once with a short probe, then kept up to date by live sessions.
     * `refresh` probes again; a session's (the waits ask) answers from what
     * is known, so asking starts no `claude`.
     */
    async account(
      refresh = false,
      sessionId?: string,
      byDefault = false,
    ): Promise<ProviderAccountState> {
      const session = sessionId ? mustGet(sessionId) : undefined;
      const found = session ? providerFor(session) : undefined;
      if (found?.reason) throw new VerbFailure(found.reason);
      // The provider the next turn runs on: auto-switch's target when it would move.
      const picked =
        byDefault && !session
          ? ({ to: undefined } as const)
          : nextProvider(session ?? newSession());
      const provider = picked.to
        ? providers.get(picked.to.id)
        : found
          ? found.provider
          : providers.byDefault();
      if (!provider) throw new VerbFailure("dev-hub has no Claude provider to run on");
      if (refresh || (!sessionId && !probed.has(provider.id))) await probeProvider(provider.id);
      return stateOf(providers.get(provider.id) ?? provider);
    },

    /** Every provider. `refresh` asks `claude` again about each (or the one named): init only. */
    async providers(refresh = false, id?: string): Promise<ProviderSummary[]> {
      if (id !== undefined) mustGetProvider(id);
      if (refresh) {
        const asked = providers.all().filter((p) => id === undefined || p.id === id);
        await Promise.all(asked.map((p) => probeProvider(p.id)));
      }
      return providers.all().map(summaryOf);
    },

    /** Auto-switch's settings (sessions.providers answers them too). */
    autoSwitchSettings: (): AutoSwitchSettings => autoSwitch.settings(),

    /**
     * Changes auto-switch's settings; `order` is the whole list, of existing
     * providers. The waits look again: what a new session or a next turn runs
     * on may differ now.
     */
    setAutoSwitch(patch: Partial<AutoSwitchSettings>): AutoSwitchSettings {
      const before = autoSwitch.settings();
      const order = patch.order ?? before.order;
      for (const id of order) mustGetProvider(id);
      if (new Set(order).size !== order.length) {
        throw new VerbFailure("name each provider once in the order");
      }
      const settings = { ...before, ...patch, order };
      autoSwitch.set(settings);
      emit({ type: "sessions.autoSwitch", settings });
      const byDefault = providers.byDefault();
      if (byDefault) emit({ type: "sessions.account", state: stateOf(byDefault) });
      return settings;
    },

    /** Adds a provider (checked first), then asks `claude` there who it is. */
    async addProvider(
      input: Partial<ProviderSettings> & { name: string },
    ): Promise<ProviderSummary> {
      const settings = checkSettings({
        color: "neutral",
        binary: null,
        directory: null,
        args: {},
        env: {},
        ...input,
      });
      const id = randomUUID();
      providers.add(id, settings, now());
      await probeProvider(id);
      return announce(id);
    },

    /**
     * Changes a provider's settings. Idle processes started with the old ones
     * restart at their next message; a turn under way finishes as it is.
     */
    async updateProvider(id: string, patch: Partial<ProviderSettings>): Promise<ProviderSummary> {
      const before = mustGetProvider(id);
      const settings = checkSettings({ ...before, ...patch }, before);
      providers.update(id, settings);
      // A wrapper named as the binary is what a former token account waited for.
      if (before.problem === "needsBinary" && settings.binary) providers.setProblem(id, null);
      if (launchKey(before) !== launchKey(settings)) {
        unread.delete(id);
        // It may be another account now: its pace starts over.
        readings.delete(id);
        await probeProvider(id);
      }
      return announce(id);
    },

    /** Makes a provider the default: new sessions start on it; no session moves. */
    setDefaultProvider(id: string): ProviderSummary {
      mustGetProvider(id);
      const before = providers.byDefault();
      providers.makeDefault(id);
      if (before && before.id !== id) announce(before.id);
      if (!probed.has(id)) void probeProvider(id);
      return announce(id);
    },

    /**
     * Removes a provider (never the default). Its sessions follow the rule:
     * to the default when it shares their folder, else to another provider
     * there, else they can't continue until one uses it. Signs nothing out.
     */
    removeProvider(id: string): void {
      const provider = mustGetProvider(id);
      if (provider.default) {
        throw new VerbFailure(
          `"${provider.name}" is the default provider; make another one the default first`,
        );
      }
      providers.remove(id);
      unread.delete(id);
      probed.delete(id);
      readings.delete(id);
      sent.providers.delete(id);
      sent.states.delete(id);
      emit({ type: "sessions.providerRemoved", id });
    },

    /**
     * Moves a session to another provider on its home folder (the folder
     * rule). Takes effect at its next message: an idle process gives way
     * then, a turn under way finishes on the old one. `model` replaces the
     * session's own when the new provider doesn't offer it; on the provider it
     * is on already nothing changes (sessions.configure sets the model).
     */
    setProvider(id: string, providerId: string, model?: string | null): SessionSummary {
      const session = mustGet(id);
      ownQuery(session, "move");
      const target = mustGetProvider(providerId);
      const all = providers.all().map(summaryOf);
      const refused = switchRefusal(session, summaryOf(target), all);
      if (refused) throw new VerbFailure(refused);
      const before = providerFor(session).provider;
      if (before?.id === target.id) return session;
      const next = model === undefined ? session.model : model;
      if (!offers(target.models, next)) {
        const choices = (target.models ?? []).map((m) => m.value).join(", ");
        throw new VerbFailure(
          `${target.name} doesn't offer the model ${next}. Choose one of: ${choices}, or null ` +
            `for ${target.name}'s default (sessions.setProvider with model).`,
        );
      }
      moveSession(session, target, next, { hand: true });
      // A hand switch to a provider closing for it is kept there until that window resets.
      const closing = closingWindow(
        target,
        next ?? defaultModelOf(target.models),
        autoSwitch.settings().threshold,
        Date.now(),
      );
      autoSwitch.pin(id, closing ? pinUntil(closing, Date.now()) : null);
      return mustGet(id);
    },

    /**
     * Deletes a session and its subsessions from dev-hub, stopping whatever of
     * them still runs. Claude Code's own transcripts stay. Returns the ids removed.
     */
    async remove(id: string): Promise<string[]> {
      mustGet(id);
      const housekeeping = createHousekeeping(ctx.db);
      // Marked first, so nothing resumes them or writes for them while they stop.
      for (const sid of housekeeping.subtree(id)) {
        removed.add(sid);
        streamed.delete(sid);
      }
      for (const sid of housekeeping.subtree(id)) {
        await resuming.get(sid)?.catch(() => undefined);
        const l = live.get(sid);
        if (l) {
          await stopLive(l);
          continue;
        }
        const sub = store.getSession(sid);
        if (sub && !ownsQuery(sub) && LIVE.includes(sub.status)) {
          // A subagent inside a query that goes on: stop it if it can be; it goes either way.
          await stopSubagent(sub).catch(() => undefined);
        }
      }
      // Read again: a subagent may have started while the others stopped.
      const ids = housekeeping.subtree(id);
      const images = ids.flatMap((sid) =>
        store.items(sid).flatMap((item) => (item.kind === "user" ? item.attachments : [])),
      );
      endActivity(ctx.db, ids);
      housekeeping.deleteSession(id);
      attachments().remove(images);
      const files = ctx.files;
      if (files) await Promise.all(ids.map((sid) => files.copies.removeOwner(sid)));
      for (const sid of ids) emit({ type: "sessions.removed", id: sid });
      return ids;
    },

    /** Marks sessions that were live when dev-hub last stopped as stopped. */
    recover() {
      recovering = true;
      try {
        tidyActivity(ctx.db);
        store.clearLive();
        // A crash: what was live then was cut off, as a shutdown would have marked it.
        for (const session of store.liveSessions()) {
          if (!live.has(session.id) && ownsQuery(session)) markRestart(session);
        }
        for (const session of store.liveSessions()) {
          if (live.has(session.id)) continue;
          update(session.id, { status: "stopped" });
          for (const item of store.items(session.id)) {
            if (item.kind === "permission" && item.status === "pending") {
              putItem(session.id, { ...item, status: "denied" });
            } else if (item.kind === "question" && item.status === "pending") {
              putItem(session.id, { ...item, status: "answered" });
            }
          }
        }
      } finally {
        recovering = false;
      }
    },

    /** The person read the session (or the one a subsession belongs to). */
    markRead(id: string): SessionSummary {
      return setUnread(rootOf(mustGet(id)), false);
    },

    /**
     * The person follows the session (or the one a subsession belongs to) from now
     * on (T-68, unread.ts): its turns ending unseen make it unread.
     */
    engage(id: string): void {
      store.engage(rootOf(mustGet(id)).id);
    },

    /** The person keeps the session (or the one a subsession belongs to) as a reminder. */
    markUnread(id: string, unlessViewed = false): SessionSummary {
      const root = rootOf(mustGet(id));
      if (unlessViewed && viewers.sees(root.id)) return root;
      store.engage(root.id);
      return setUnread(root, true);
    },

    /** The person read every session of a project; returns those that were unread. */
    markAllRead(projectId: string): string[] {
      const ids = store.readProject(projectId);
      for (const sid of ids) {
        const session = store.getSession(sid);
        if (session) save(session);
      }
      return ids;
    },

    /**
     * A window of the person's shows `ids` (sessions or subsessions) while it has
     * focus: the top-level sessions it opens (didn't show in its last report)
     * are read, and all stay read through turns that end while the report holds.
     */
    viewing(window: string, ids: readonly string[], byAgent: readonly string[] = []): void {
      const roots = new Set<string>();
      for (const sid of ids) {
        const session = removed.has(sid) ? undefined : store.getSession(sid);
        if (!session) continue;
        const root = rootOf(session).id;
        roots.add(root);
        // In the person's own pane: they follow it (T-68). A view an agent opened isn't them.
        if (!byAgent.includes(sid)) store.engage(root);
      }
      for (const rid of viewers.set(window, roots)) {
        const root = store.getSession(rid);
        if (root) setUnread(root, false);
      }
    },

    /**
     * Stops every live query and waits for them to end. With `drain`, first
     * lets running turns reach a stop point (idle, or waiting for the user)
     * until the signal aborts, calling `onWait` with the busy sessions' titles
     * at once and then every `reportMs`.
     */
    async stopAll(
      options: {
        drain?: AbortSignal;
        onWait?: (titles: string[]) => void;
        reportMs?: number;
        /** Shutdown: mark what it cuts off, so the next start can resume it. */
        mark?: boolean;
      } = {},
    ): Promise<void> {
      closing = true;
      compactor.stopAll();
      for (const abort of probes) abort.abort();
      for (const timer of restart.timers) clearTimeout(timer);
      restart.timers.clear();
      restart.queue = [];
      const { drain, onWait, reportMs = 15_000, mark = false } = options;
      const busy = () =>
        [...new Set([...live.keys(), ...resuming.keys()])]
          .map((id) => store.getSession(id))
          .filter((s) => s && (s.status === "running" || s.status === "starting"))
          .map((s) => s!.title);
      let reported = -Infinity;
      while (drain && !drain.aborted && busy().length > 0) {
        if (Date.now() - reported >= reportMs) {
          onWait?.(busy());
          reported = Date.now();
        }
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            drain.removeEventListener("abort", done);
            resolve();
          };
          const timer = setTimeout(done, 200);
          drain.addEventListener("abort", done);
        });
      }
      if (mark) {
        for (const l of live.values()) {
          const session = store.getSession(l.rootId);
          if (session && !l.stopping && LIVE.includes(session.status)) markRestart(session);
        }
      }
      await Promise.all(
        [...live.values()].map((l) => stopLive(l, mark ? RESTART_DENIED : undefined)),
      );
    },
  };

  /** A session's dev-hub tools as its stored profile, role, bound verbs and switches make them. */
  function toolsFor(session: SessionSummary) {
    const profile = store.getProfile(session.id);
    const role = store.getRole(session.id);
    const bound = store.getBoundVerbs(session.id);
    // A role that names no up-front verbs (one stored before them) keeps its bound ones at hand.
    const upFront = profile ? profile.upFront : role && (role.upFront ?? bound.map((b) => b.verb));
    return hubTools(
      ctx,
      session,
      (id) => store.getSession(id)?.projectId,
      profile,
      bound,
      agentOf(profile, role),
      upFront || undefined,
    );
  }

  /** Rebuilds a live session's tools now, or once its turn ends: a running turn (or one waiting for the user) finishes first. */
  async function rebindBetweenTurns(l: Live) {
    const status = store.getSession(l.rootId)?.status;
    if (l.stopping) return;
    if (l.turnOpen || status === "starting" || status === "running") l.rebind = true;
    else await rebind(l);
  }

  /** Refuses a brief source that isn't a read verb this hub has. */
  function checkBriefSource(source: BoundVerb) {
    const verb = ctx.verb?.(source.verb);
    if (!verb) throw new VerbFailure(`there is no verb "${source.verb}" to build a brief from`);
    if (verb.risk !== "read") {
      throw new VerbFailure(`a brief comes from a read verb; ${source.verb} is not one`);
    }
  }

  /**
   * Builds the session's brief from its sources, now, and keeps it with the
   * time (sessions.brief shows it). A source whose verb is gone (its feature
   * off) or fails gives no part: the session launches without it.
   */
  async function briefFor(id: string): Promise<string | null> {
    const parts: (string | null)[] = [];
    for (const source of store.getBriefSources(id)) {
      if (!ctx.call || !ctx.verb?.(source.verb)) continue;
      try {
        const out = (await ctx.call(source.verb, { ...source.bind, sessionId: id })) as
          | Partial<BriefAnswer>
          | undefined;
        parts.push(typeof out?.brief === "string" ? out.brief : null);
      } catch (error) {
        console.warn(`dev-hub: session ${id}'s brief from ${source.verb} failed:`, error);
      }
    }
    const brief = composeBrief(parts);
    const before = store.getSession(id);
    store.setBrief(id, brief, now());
    const after = store.getSession(id);
    // The summary's briefAt moved: said with the changed session.
    if (after && before?.briefAt !== after.briefAt) save(after);
    return brief;
  }

  /** Refuses a binding no session may get (an unknown, approve or `agents: false` verb). */
  function checkBinding(binding: BoundVerb) {
    const refused = ctx.verb ? bindRefusal(ctx.verb(binding.verb), binding) : undefined;
    if (refused) throw new VerbFailure(refused);
  }

  /**
   * Rebuilds a live session's `devhub` server from what is stored: removed,
   * then added again. Re-adding the same name alone, or a server passed in the
   * `mcpServers` option, would change nothing (agent-teams spike d).
   */
  function rebind(l: Live): Promise<void> {
    // After any rebuild under way: two quick changes never swap the server at once.
    const next = l.rebuilding.then(() => rebuild(l));
    l.rebuilding = next.catch(() => {});
    return next;
  }

  async function rebuild(l: Live) {
    l.rebind = false;
    const session = store.getSession(l.rootId);
    const set = l.query?.setMcpServers?.bind(l.query);
    if (!session || !set || l.stopping) return;
    const { server, allowedTools } = toolsFor(session);
    const swap = (async () => {
      l.served = new Set();
      await set({});
      if (server) {
        await attach(set, { [HUB_SERVER]: server });
        l.served = new Set(allowedTools);
      }
    })();
    // A message queued meanwhile waits: its turn must not start without dev-hub's tools.
    l.inbox.hold(swap);
    try {
      await swap;
    } catch (error) {
      // Removing the old server or adding the new one: either leaves nothing served.
      toolsFailed(l, error, "rebind");
    }
  }

  // --- Providers (docs/specs/providers.md) -------------------------------------

  function mustGetProvider(id: string): StoredProvider {
    const provider = providers.get(id);
    if (!provider) throw new VerbFailure(`there is no provider with id "${id}"`);
    return provider;
  }

  /** Publishes a provider as it is now, and (unless `summaryOnly`) its account state, each when it changed. */
  function announce(id: string, summaryOnly = false): ProviderSummary {
    const provider = mustGetProvider(id);
    const summary = summaryOf(provider);
    const json = JSON.stringify(summary);
    if (sent.providers.get(id) !== json) {
      sent.providers.set(id, json);
      emit({ type: "sessions.providerUpserted", provider: summary });
    }
    if (summaryOnly) return summary;
    const state = stateOf(provider);
    const stateJson = JSON.stringify(state);
    if (sent.states.get(id) !== stateJson) {
      sent.states.set(id, stateJson);
      emit({ type: "sessions.account", state });
    }
    return summary;
  }

  /** A session not made yet, as `pickProvider` reads it: no history, no provider of its own. */
  function newSession(): AutoSwitchSession {
    return { claudeSessionId: null, accountId: null, model: options.model ?? null };
  }

  /** Auto-switch's answer for a session's next turn (or a new session's first). */
  function nextProvider(session: AutoSwitchSession & { id?: string }) {
    return pickProvider(
      { ...session, autoPinnedUntil: session.id ? autoSwitch.pinnedUntil(session.id) : null },
      providers.all().map(summaryOf),
      autoSwitch.settings(),
      Date.now(),
    );
  }

  /**
   * A reset time in the chat's words, as the usage bars say it: local, the
   * time alone today, else with its weekday (a window resets within a week).
   */
  function timeText(iso: string): string {
    const at = new Date(iso);
    const today = at.toDateString() === new Date().toDateString();
    return at.toLocaleString(undefined, {
      ...(today ? {} : { weekday: "short" }),
      hour: "numeric",
      minute: "2-digit",
    });
  }

  /**
   * Moves a session to another provider: by hand (sessions.setProvider,
   * checked already) or by auto-switch (\`because\`). Both write the same
   * things: the provider and home folder, the model, a line in the chat once
   * the session has history, and the target's account state for the waits.
   */
  function moveSession(
    session: SessionSummary,
    target: Pick<StoredProvider, "id" | "name" | "directory">,
    model: string | null,
    how:
      | { hand: true }
      | {
          hand?: false;
          from: string;
          because: ClosingWindow;
          choice: ModelChoice | null;
          /** After a turn a usage limit stopped, before dev-hub asks it to carry on. */
          retry?: boolean;
        },
  ) {
    const id = session.id;
    const before = providerFor(session).provider;
    const home = session.claudeSessionId ? (session.homeDirectory ?? null) : target.directory;
    sessionOn(id, target.id, home, before?.id);
    save({ ...mustGet(id), model, updatedAt: now() });
    autoSwitch.pin(id, null);
    if (session.claudeSessionId) {
      putItem(id, {
        id: randomUUID(),
        at: now(),
        kind: "system",
        text: how.hand
          ? `Moved to ${target.name}. The next turn starts \`claude\` again on ${target.name}: it ` +
            "reads this session's whole context without the prompt cache (the cache belongs to " +
            `each account's organisation), and from then on the transcript goes to ${target.name}'s ` +
            "account. Commands left running in the background end with the old process."
          : switchedText(
              { to: target, because: how.because, choice: how.choice },
              session.model,
              timeText,
              how.retry,
            ),
      });
    }
    if (!how.hand) {
      emit({
        type: "sessions.autoSwitched",
        sessionId: id,
        from: how.from,
        to: target.id,
        window: how.because.key,
        utilization: how.because.utilization,
        resetsAt: how.because.resetsAt,
        model: how.choice ? model : null,
        retry: how.retry ?? false,
      });
    }
    // The waits held for the old provider's limit look again (announce sent it only if changed).
    emit({ type: "sessions.account", state: stateOf(mustGetProvider(target.id)) });
  }

  /**
   * Auto-switch's check before a turn (spec, section 4): only between turns
   * (a message sent during one folds into it), on the last reading. It moves
   * the session when its provider is closing and another can take it, or
   * says once per window that none can.
   */
  function switchBeforeTurn(id: string) {
    const session = mustGet(id);
    const l = live.get(id);
    if (resuming.has(id) || (l && !l.stopping && !betweenTurns(l, session))) return;
    const picked = nextProvider(session);
    if (picked.to) {
      moveSession(session, picked.to, picked.model, {
        from: picked.from.id,
        because: picked.because,
        choice: picked.choice,
      });
      return;
    }
    sayNoTarget(session, picked);
  }

  /** The "no target" line, once per closing window, in a session with history. */
  function sayNoTarget(session: SessionSummary, picked: ReturnType<typeof nextProvider>) {
    if (!picked.closing || !session.claudeSessionId) return;
    const itemId = noTargetId(picked.closing, Date.now());
    if (store.hasItem(session.id, itemId)) return;
    putItem(session.id, {
      id: itemId,
      at: now(),
      kind: "system",
      text: noTargetText(picked.closing, picked.skipped, timeText),
    });
  }

  /**
   * A root turn ended (spec 4.1). When a usage limit stopped it (a window that
   * counts was reached during it, and it ended on Claude Code's `rate_limit`
   * error or as failed) and auto-switch finds a provider that can take the
   * session, the session moves there and dev-hub asks it, once, to carry on.
   * The retry's own turn isn't retried; nor is a 429 with no window reached.
   * With nowhere to go it says so, and waits for the reset as before.
   */
  function retryOnLimit(l: Live, failed: boolean) {
    const stopped = l.limitReached && (l.limitError || failed);
    l.limitReached = false;
    l.limitError = false;
    const wasRetry = retrying.delete(l.rootId);
    if (!stopped || wasRetry || l.stopping) return;
    l.carryOn = true;
  }

  /**
   * The move and carry-on of a turn a usage limit stopped, once its process
   * sits between turns: a background subagent still at work in it holds them
   * (it runs on the same provider, so it ends at the limit too), else the
   * carry-on would go into the old process (T-13, 2026-12-03).
   */
  function carryOn(l: Live) {
    if (!l.carryOn || l.stopping) return;
    const session = store.getSession(l.rootId);
    if (!session) return;
    if (!betweenTurns(l, session)) return;
    l.carryOn = false;
    const picked = nextProvider(session);
    if (!picked.to) return sayNoTarget(session, picked);
    // Closing only by the threshold, not by a reached limit: the next message moves it.
    if (!picked.because.rejected) return;
    moveSession(session, picked.to, picked.model, {
      from: picked.from.id,
      because: picked.because,
      choice: picked.choice,
      retry: true,
    });
    if (closing) {
      // dev-hub is stopping: no new turn now. The restart mark resumes it on the target.
      markRestart(mustGet(session.id));
      putItem(session.id, {
        id: randomUUID(),
        at: now(),
        kind: "system",
        text: `dev-hub is stopping, so this session carries on on ${picked.to.name} after the restart.`,
      });
      return;
    }
    retrying.add(session.id);
    const text = carryOnText(picked.because.provider, picked.to.name);
    // After this message is handled: the send stops this very process to resume on the target.
    queueMicrotask(() => {
      self.send(session.id, text, [], "dev-hub").catch((error: unknown) => {
        retrying.delete(session.id);
        const why = error instanceof Error ? error.message : String(error);
        putItem(session.id, {
          id: randomUUID(),
          at: now(),
          kind: "system",
          text: `dev-hub couldn't carry on this session on ${picked.to.name}: ${why}`,
        });
      });
    });
  }

  /** A session now runs on `providerId` (from `previous`): both providers' counts are sent. */
  function sessionOn(
    sessionId: string,
    providerId: string,
    home: string | null,
    previous?: string | null,
  ) {
    providers.sessionOn(sessionId, providerId, home);
    for (const id of new Set([previous, providerId])) {
      if (id && providers.get(id)) announce(id, true);
    }
  }

  /** Changes a provider that may be gone by now (a turn still running on a removed one). */
  function note(id: string, change: (provider: StoredProvider) => void) {
    const provider = providers.get(id);
    if (!provider) return;
    change(provider);
    announce(id);
  }

  /** What `claude` answered at start-up: who it is signed in as, its models and version. */
  function noteInit(
    id: string,
    init: Pick<SDKControlInitializeResponse, "account" | "models" | "claude_code_version">,
  ) {
    note(id, (provider) => {
      const account = accountFrom(init.account);
      const signedIn = isSignedIn(account);
      const models: ModelChoice[] = init.models.map((m) => ({
        value: m.value,
        displayName: m.displayName,
        resolvedModel: m.resolvedModel ?? null,
      }));
      providers.checked(
        id,
        { account: signedIn ? account : null, signedIn, models },
        init.claude_code_version ?? provider.version,
        now(),
      );
      // Signed in again (`claude auth login`, then Check again): the old mark goes.
      if (signedIn && provider.problem === "notSignedIn") providers.setProblem(id, null);
      unread.delete(id);
    });
  }

  /** A turn's sign-in was refused (`notSignedIn`), or a turn ended well (null). */
  function noteProblem(id: string, problem: "notSignedIn" | null) {
    note(id, (provider) => {
      if (provider.problem === "needsBinary" || provider.problem === problem) return;
      providers.setProblem(id, problem);
    });
  }

  /** Deletes the tokens former token accounts left in the secret store (once each). */
  async function deleteOldTokens() {
    if (!ctx.secrets) return;
    for (const id of providers.tokensToDelete()) {
      try {
        await ctx.secrets.delete(`account.${id}`);
        providers.tokenDeleted(id);
      } catch (error) {
        console.warn("dev-hub: couldn't delete a former token account's token; next start", error);
      }
    }
  }

  /**
   * The provider a session's next turn runs on (`providerOf`), or the reason
   * it can't run. A subagent inside its parent's process is never asked.
   */
  function providerFor(
    session: Pick<SessionSummary, "claudeSessionId" | "accountId" | "homeDirectory">,
  ) {
    return providerOf(session, providers.all());
  }

  /** How a provider's `claude` starts: its binary, environment and flags. */
  function startOf(provider: StoredProvider): Omit<RunOn, "provider"> {
    if (provider.problem === "needsBinary") {
      throw new VerbFailure(
        `${provider.name} needs a binary path: it was a token account, and dev-hub no longer ` +
          "keeps tokens. Name a wrapper script that sets the token and ends with " +
          '`exec claude "$@"` as its binary in Settings → Providers.',
      );
    }
    return {
      claude: provider.binary ?? claudePath(),
      env: providerEnv(provider),
      extraArgs: provider.args,
    };
  }

  /** The program a provider runs, or null when there is none to run. */
  function pathOf(provider: StoredProvider): string | null {
    try {
      return startOf(provider).claude;
    } catch {
      return null;
    }
  }

  /** The version a provider's `claude` is now, or null when it can't say. */
  async function versionOf(provider: StoredProvider, cwd?: string): Promise<string | null> {
    const path = pathOf(provider);
    if (!path) return null;
    return await (options.claudeVersion ?? claudeVersion)(path, providerEnv(provider), cwd);
  }

  /**
   * A model chosen in a session whose process is older than the installed `claude`: "opus" there
   * is still the old Opus, so the next message starts `claude` again on the new version.
   * Whether it does.
   */
  async function leaveOldVersion(l: Live): Promise<boolean> {
    const provider = providers.get(l.providerId);
    const session = store.getSession(l.rootId);
    if (!provider || !session || !l.version) return false;
    const cwd = await folderOf(session).catch(() => undefined);
    const version = await versionOf(provider, cwd);
    if (!version || version === l.version || l.stopping) return false;
    if (l.relaunch) return true;
    l.relaunch = true;
    putItem(l.rootId, {
      id: randomUUID(),
      at: now(),
      kind: "system",
      text:
        `This session runs claude ${l.version}; the installed one is now claude ${version}. ` +
        "To use the chosen model from it, dev-hub starts claude again once this turn is done, " +
        "with your next message. Commands left running in the background end then.",
    });
    return true;
  }

  /** The provider and launch for a session's next start, or a VerbFailure saying why not. */
  function runOn(
    session: Pick<SessionSummary, "claudeSessionId" | "accountId" | "homeDirectory">,
  ): RunOn {
    const found = providerFor(session);
    if (!found.provider) throw new VerbFailure(found.reason);
    return { provider: found.provider, ...startOf(found.provider) };
  }

  /** The launch on a provider auto-switch picked. */
  function runOnProvider(picked: { id: string }): RunOn {
    const provider = mustGetProvider(picked.id);
    return { provider, ...startOf(provider) };
  }

  /**
   * Whether an idle `claude` process should give way to a new one: the
   * session's provider changed (a switch, or its provider went), that
   * provider's launch settings changed, or its profile changed with
   * `restart`. Never while a turn runs, waits for the user, has a message
   * queued or has a subagent at work: a running turn never changes provider.
   */
  function mustRestart(l: Live): boolean {
    const session = store.getSession(l.rootId);
    if (!session || !betweenTurns(l, session)) return false;
    if (l.relaunch) return true;
    const found = providerFor(session);
    // No provider uses its folder any more: it ends, and the next start says why.
    if (!found.provider) return true;
    return found.provider.id !== l.providerId || launchKey(found.provider) !== l.launch;
  }

  /**
   * Whether a live process sits between turns: no turn runs, waits for the
   * user, has a message queued or a subagent at work. Only then may it give
   * way to another (a switch, new settings); a running turn never moves.
   */
  function betweenTurns(l: Live, session: SessionSummary): boolean {
    if (!BETWEEN_TURNS.includes(session.status)) return false;
    if (l.turnOpen || l.pending.size > 0 || l.queued.length > 0) return false;
    // A compaction of dev-hub's runs: a restart would lose it; the next turn's end will do.
    if (compactor.pending(l.rootId)) return false;
    return !descendants(l.rootId).some((c) => LIVE.includes(c.status));
  }

  /** A path as the disk names it (links followed), compared case-folded where the disk is. */
  function real(path: string): string {
    try {
      return realpathSync.native(path);
    } catch {
      return resolve(path);
    }
  }
  function folded(path: string): string {
    return process.platform === "darwin" || process.platform === "win32"
      ? path.toLowerCase()
      : path;
  }
  /**
   * Whether `by` is the top-level `session`'s own agent: its steer key, or the session that
   * started it or one that succeeds that session (a loop of successor links ends the walk).
   */
  function steers(session: SessionSummary, by: { session?: string; steerKey?: string }): boolean {
    if (by.steerKey && by.steerKey === store.getSteerKey(session.id)) return true;
    if (!session.startedBy) return false;
    const seen = new Set<string>();
    for (let s = by.session ?? null; s && !seen.has(s); s = store.getPredecessor(s)) {
      if (s === session.startedBy) return true;
      seen.add(s);
    }
    return false;
  }

  /** `permissions.defaultMode` in the default provider's Claude settings, for Settings to show. */
  function claudeDefaultMode(): PermissionMode | null {
    const folder = providers.byDefault()?.directory ?? ownFolder();
    try {
      const settings = JSON.parse(readFileSync(join(expand(folder), "settings.json"), "utf8")) as {
        permissions?: { defaultMode?: unknown };
      };
      return PermissionMode.safeParse(settings.permissions?.defaultMode).data ?? null;
    } catch {
      return null;
    }
  }

  /** A provider's config folder as the disk names it, case-folded where the disk is: what a list is cached under. */
  function folderKey(provider: Pick<StoredProvider, "directory">): string {
    return folded(real(expand(provider.directory ?? ownFolder())));
  }

  function ownFolder(): string {
    return process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  }
  function expand(path: string): string {
    return path === "~" || path.startsWith("~/") ? homedir() + path.slice(1) : path;
  }

  /** A config folder as shown: `~` for the home folder; null is Claude's own, resolved. */
  function shownFolder(directory: string | null): string {
    const path = directory ?? ownFolder();
    const home = homedir();
    return path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
  }

  /** A provider's settings as they are kept, or a VerbFailure saying what can't be. */
  function checkSettings(s: ProviderSettings, before?: StoredProvider): ProviderSettings {
    const name = s.name.trim();
    if (!name) throw new VerbFailure("give the provider a name");
    if (name.length > NAME_LIMIT) {
      throw new VerbFailure(`a provider's name is at most ${NAME_LIMIT} characters`);
    }
    const taken = providers
      .all()
      .find((p) => p.id !== before?.id && p.name.toLowerCase() === name.toLowerCase());
    if (taken) throw new VerbFailure(`there already is a provider named "${taken.name}"`);
    const refused = envRefusal(s.env) ?? argsRefusal(s.args);
    if (refused) throw new VerbFailure(refused);
    const fullPath = (given: string, what: string) => {
      const path = expand(given.trim());
      if (!isAbsolute(path)) {
        throw new VerbFailure(
          `give the ${what} as a full path, e.g. ~/bin/claude-work (got "${given}")`,
        );
      }
      return resolve(path);
    };
    let binary: string | null = null;
    if (s.binary?.trim()) {
      binary = fullPath(s.binary, "binary");
      try {
        accessSync(binary, constants.X_OK);
        if (!statSync(binary).isFile()) throw new Error("not a file");
      } catch {
        throw new VerbFailure(`there is no executable file at ${binary}`);
      }
    }
    let directory: string | null = null;
    const given = s.directory?.trim() ? fullPath(s.directory, "config folder") : null;
    if (given !== null && before?.directory && given === resolve(before.directory)) {
      // Unchanged: kept as stored, since its sessions' home folder is that very string.
      directory = before.directory;
    } else if (given !== null) {
      directory = real(given);
      if (folded(directory) === folded(real(ownFolder()))) {
        throw new VerbFailure(
          `${shownFolder(null)} is Claude's own folder: leave the config folder empty to use ` +
            "it. Set explicitly, `claude` reports not signed in there.",
        );
      }
    }
    return { name, color: s.color, binary, directory, args: s.args, env: s.env };
  }

  /**
   * Reads a provider with a probe in the home folder: the user's settings
   * (an apiKeyHelper counts), nothing of a project. Once at a time per provider.
   */
  function probeProvider(id: string): Promise<void> {
    let running = probing.get(id);
    if (!running) {
      running = (async () => {
        const provider = providers.get(id);
        if (!provider) return;
        try {
          await probeInit(homedir(), ["user"], [], provider, true);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          note(id, () => unread.set(id, message));
        }
      })().finally(() => {
        probed.add(id);
        probing.delete(id);
      });
      probing.set(id, running);
    }
    return running;
  }

  /**
   * Keeps the session's token use (token-use.ts): each main-loop API call's
   * usage, and each result's running totals per model. Held on the query
   * (`l.tokens`), stored when a call starts and on each result; a query that
   * was replaced and still drains counts nothing.
   */
  function noteTokens(l: Live, message: SDKMessage) {
    if (live.get(l.rootId) !== l) return;
    const tokens = (l.tokens ??= startRun(
      store.getTokenUse(l.rootId) ?? newTokenState(carriesHistory(l.rootId)),
    ));
    if (message.type === "result") {
      const next = noteResult(tokens, message.modelUsage);
      if (!next) return;
      l.tokens = next;
      const before = store.getSession(l.rootId)?.estimatedCostUsd ?? null;
      store.setTokenUse(l.rootId, next);
      store.recordCost(l.rootId, before);
      return;
    }
    if (message.type !== "assistant" || message.parent_tool_use_id !== null) return;
    const { id, model, usage } = message.message;
    if (!usage || model === "<synthetic>") return;
    const call = {
      id,
      model,
      input: usage.input_tokens ?? 0,
      cacheRead: usage.cache_read_input_tokens ?? 0,
      cacheWrite: usage.cache_creation_input_tokens ?? 0,
      write1h: usage.cache_creation?.ephemeral_1h_input_tokens ?? 0,
      write5m: usage.cache_creation?.ephemeral_5m_input_tokens ?? 0,
    };
    l.tokens = noteCall(tokens, call, Date.now());
    // A later message of the same call only moves its end: kept until the next store.
    if (tokens.last?.id !== id) store.setTokenUse(l.rootId, l.tokens);
  }

  /** Its first call carries history from elsewhere: an adopted session, a forked subagent. */
  function carriesHistory(id: string) {
    const session = store.getSession(id);
    return !!session?.forkedFrom || session?.kind === "subagent";
  }

  /** Reads the session's context usage (after a turn, or once a resumed session is up). */
  function refreshContext(l: Live) {
    l.query
      ?.getContextUsage?.({ detail: "summary" })
      .then(({ totalTokens, maxTokens }) => {
        const context = { usedTokens: totalTokens, maxTokens };
        const session = store.getSession(l.rootId);
        if (!session || maxTokens <= 0) return;
        const old = session.context;
        if (old?.usedTokens === context.usedTokens && old.maxTokens === context.maxTokens) return;
        store.setContext(l.rootId, context);
        save({ ...session, context, updatedAt: now() });
      })
      .catch(() => undefined); // The query ended meanwhile; the stored value stays.
  }

  /** Reads the session's git branch from Claude Code's transcript after a turn (P1). */
  function refreshBranch(l: Live) {
    const read = options.sessionInfo;
    const started = store.getSession(l.rootId);
    const claudeId = started?.claudeSessionId;
    if (!read || !claudeId) return;
    // The transcript is in the session's home folder: its provider's, or Claude's own (null).
    const configDir = started.homeDirectory ?? null;
    void folderOf(started)
      .then((dir) => read(claudeId, { dir, configDir }))
      .then((info) => {
        if (!info) return; // No transcript to read (yet): the stored branch stays.
        const branch = info.gitBranch || null;
        const session = store.getSession(l.rootId);
        if (!session || (session.gitBranch ?? null) === branch) return;
        store.setGitBranch(l.rootId, branch);
        save({ ...session, gitBranch: branch, updatedAt: now() });
      })
      .catch(() => undefined); // Unreadable now: the stored branch stays.
  }

  /**
   * Reads the provider's usage windows with the SDK's usage request, beside
   * the events turns bring when a figure moves (`noteRateLimit`): it also answers before any
   * turn, and names the model buckets. A login without profile scope (a
   * setup-token) gets null: the events are its only readings. At most once a
   * minute per provider; `force` (a provider probe) asks anyway. A failed
   * request changes nothing and is tried again next time.
   */
  async function readUsage(id: string, query?: ReturnType<QueryFn>, force = false) {
    if (!query?.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET) return;
    const last = usageReadAt.get(id);
    if (!force && last !== undefined && Date.now() - last < USAGE_EVERY_MS) return;
    usageReadAt.set(id, Date.now());
    // Dated when asked: an event that comes before the answer is the newer reading.
    const at = now();
    try {
      let wait: NodeJS.Timeout | undefined;
      const usage = await Promise.race([
        query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }),
        new Promise<never>((_, reject) => {
          wait = setTimeout(() => reject(new Error("no answer")), USAGE_WAIT_MS);
        }),
      ]).finally(() => clearTimeout(wait));
      note(id, (provider) => {
        const limits = applyUsage(provider.limits, usage.rate_limits, at);
        if (limits !== provider.limits) keepLimits(id, limits, at);
      });
    } catch {
      // An older CLI, or the query ended meanwhile: the events' readings stay.
      usageReadAt.delete(id);
    }
  }

  function keepLimits(id: string, limits: UsageLimits, at: string) {
    providers.setLimits(id, limits, at);
    readings.set(id, addReadings(readings.get(id) ?? {}, limits));
  }

  /** Keeps the latest plan usage; a hit limit shows in the session with its reset time. */
  function noteRateLimit(l: Live, info: SDKRateLimitInfo) {
    // Filed under the provider this process was started on.
    note(l.providerId, (provider) => {
      const at = now();
      const limits = applyRateLimit(provider.limits, info, at);
      if (limits !== provider.limits) keepLimits(l.providerId, limits, at);
    });
    // With more than one provider the notice says whose limit it is.
    const all = providers.all();
    const name = all.length > 1 ? all.find((p) => p.id === l.providerId)?.name : undefined;
    const text = limitNotice(
      info,
      (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }),
      name,
    );
    if (!text) return;
    // One notice per limit and reset time, however often the CLI repeats it.
    const id = `rate-limit:${info.rateLimitType ?? "plan"}:${info.resetsAt ?? ""}`;
    putItem(l.rootId, { id, at: now(), kind: "system", text });
  }

  /**
   * The live query of a session that runs its own (a top-level session or a
   * forked subagent), resuming it from Claude Code's transcript when it isn't
   * running: once, however many messages arrive while it starts.
   */
  async function liveFor(id: string): Promise<Live> {
    const running = live.get(id);
    if (running && !running.stopping && !mustRestart(running)) return running;
    let resumed = resuming.get(id);
    if (!resumed) {
      resumed = (async () => {
        // An idle process on another provider (or its old settings) ends here; a stopping one
        // winds down. Fully: two `claude` processes must never write one transcript.
        if (running) {
          if (!running.stopping) await stopLive(running);
          let timer: NodeJS.Timeout | undefined;
          const exited = await Promise.race([
            (running.done ?? Promise.resolve()).then(() => true),
            new Promise<false>((r) => (timer = setTimeout(() => r(false), RESTART_WAIT_MS))),
          ]);
          clearTimeout(timer);
          if (!exited) {
            throw new VerbFailure(
              "this session's previous `claude` process hasn't stopped yet; try again in a moment",
            );
          }
        }
        const session = mustGet(id);
        const on = runOn(session);
        const cwd = await folderOf(session);
        const profiled = store.getProfile(id) !== null;
        const plugins = profiled ? [] : await sessionPlugins(session.projectId);
        const asked = await summariesFor(session.projectId);
        const summaries = { ...asked, progress: !profiled && asked.progress };
        // Built again from current data at every resume (brief.ts).
        const brief = await briefFor(id);
        update(id, { status: "starting" });
        return launch(mustGet(id), cwd, plugins, summaries, on, brief);
      })().finally(() => resuming.delete(id));
      resuming.set(id, resumed);
    }
    return await resumed;
  }

  /** The parent session passes the user's message on to its subagent, which resumes in place. */
  async function relay(sub: SessionSummary, text: string, from?: string): Promise<SessionSummary> {
    const agentId = sub.agentId;
    if (!agentId) throw new VerbFailure(`subagent "${sub.id}" has no agent id to resume`);
    const owner = ownerOf(sub);
    const busy = live.has(owner.id) && !BETWEEN_TURNS.includes(owner.status);
    if (!busy) switchBeforeTurn(owner.id);
    const l = await liveFor(owner.id);
    putItem(sub.id, {
      id: randomUUID(),
      at: now(),
      kind: "user",
      text,
      attachments: [],
      ...(from ? { from } : {}),
    });
    putItem(owner.id, {
      id: randomUUID(),
      at: now(),
      kind: "system",
      text: `Passed a message from ${from ?? "you"} on to the subagent "${sub.title}".`,
      relayFor: sub.id,
    });
    // A busy parent finishes its current turn first.
    l.relaying.set(sub.id, busy ? 1 : 0);
    l.relayed.add(sub.id);
    sendTo(l, owner.id, null, relayPrompt({ title: sub.title, agentId }, text), [], sub.id);
    if (BETWEEN_TURNS.includes(mustGet(owner.id).status)) setStatus(l, owner.id, "running");
    update(sub.id, { status: "running" });
    return mustGet(sub.id);
  }

  /** Before a forked subagent's first message: a divider, and its transcript as the seed. */
  function prepareFork(sub: SessionSummary) {
    if (store.isForked(sub.id)) return;
    if (LIVE.includes(sub.status) && !live.has(sub.id) && !resuming.has(sub.id)) {
      throw new VerbFailure(
        `the subagent "${sub.title}" is still running inside its parent; write to it when it ends`,
      );
    }
    const kind = sub.agentType ? ` (${sub.agentType})` : "";
    store.setSeed(
      sub.id,
      `You are continuing the work of a subagent${kind}, "${sub.title}", that ran inside another ` +
        "Claude Code session in this project. Claude Code can't resume it, so the user now " +
        "writes to you in its place. Its transcript so far:\n\n<subagent-transcript>\n" +
        renderTranscript(store.items(sub.id)) +
        "\n</subagent-transcript>\n\nThe user's message:",
    );
    store.setForked(sub.id);
    putItem(sub.id, {
      id: randomUUID(),
      at: now(),
      kind: "system",
      text:
        "Continued with its history: Claude Code can't resume this subagent, so a new agent " +
        "carrying the transcript above (long tool results cut) goes on from here. Its agent " +
        "type's own prompt and tool limits don't carry over.",
    });
  }

  /** Stops a subagent running inside another session's query, leaving that query running. */
  async function stopSubagent(sub: SessionSummary): Promise<SessionSummary> {
    if (!LIVE.includes(sub.status)) return sub;
    const l = live.get(ownerOf(sub).id);
    if (!l) return update(sub.id, { status: "stopped" }) ?? sub;
    if (!sub.agentId || !l.query?.stopTask) {
      throw new VerbFailure(
        `this subagent can't be stopped on its own; stop the session "${ownerOf(sub).id}"`,
      );
    }
    l.mapper.stopped(sub.id);
    try {
      await l.query.stopTask(sub.agentId);
    } catch (error) {
      l.mapper.stopped(sub.id, false);
      throw error;
    }
    l.relaying.delete(sub.id);
    l.relayed.delete(sub.id);
    return update(sub.id, { status: "stopped" }) ?? sub;
  }

  async function stopLive(l: Live, denied = "The user stopped the session.") {
    if (!l.stopping) {
      l.stopping = true;
      denyAll(l, denied);
      l.inbox.close();
      l.abort.abort();
      l.query?.close();
    }
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      l.done,
      new Promise((resolve) => (timer = setTimeout(resolve, STOP_WAIT_MS))),
    ]);
    clearTimeout(timer);
  }

  /**
   * Deletes the attached files' copies older than 30 days, and the folders left
   * empty (each launch makes one): now, then once a day while the host runs.
   */
  function sweepCopies(): void {
    const copies = ctx.files?.copies;
    if (!copies) return;
    copies
      .sweep(COPIES_KEPT_MS)
      .catch((error: unknown) =>
        console.warn(`dev-hub: couldn't sweep old copies: ${String(error)}`),
      );
    later(sweepCopies, SWEEP_EVERY_MS);
  }

  /** Runs `work` after `ms` unless stopAll ends the pass first. */
  function later(work: () => void, ms: number): NodeJS.Timeout {
    const timer = setTimeout(() => {
      restart.timers.delete(timer);
      work();
    }, ms);
    timer.unref?.();
    restart.timers.add(timer);
    return timer;
  }

  /** Records that shutdown (or a crash) cut off `session`, with its subagents live then. */
  function markRestart(session: SessionSummary) {
    // Cut off before Claude started: nothing to go on from (its prompt never reached Claude).
    if (!session.claudeSessionId && !store.getSeed(session.id)) return;
    const subagents: { id: string; title: string }[] = [];
    const walk = (id: string) => {
      for (const child of store.children(id)) {
        // A forked subagent runs its own query: it is marked (and resumes) by itself.
        if (ownsQuery(child)) continue;
        if (LIVE.includes(child.status)) subagents.push({ id: child.id, title: child.title });
        walk(child.id);
      }
    };
    walk(session.id);
    const mark: RestartMark = {
      kind: session.status === "waiting" ? "waiting" : "cut-off",
      at: now(),
      subagents,
    };
    store.setRestartMark(session.id, mark);
  }

  /** The resume pass: the switch off drops the marks; on, the marked sessions queue up. */
  function beginResume() {
    const marked = store.restartMarks();
    if (marked.length === 0) return;
    if (!store.restartResume()) {
      store.clearRestartMarks();
      return;
    }
    const sessions = marked.flatMap(({ id }) => {
      const s = removed.has(id) ? undefined : store.getSession(id);
      return s ? [{ id: s.id, title: s.title, projectId: s.projectId }] : [];
    });
    if (sessions.length === 0) return;
    restart.queue = sessions.map((s) => s.id);
    console.log(`dev-hub: resuming ${sessions.length} session(s) cut off by the restart`);
    emit({ type: "sessions.resumed", sessions });
    resumeNext();
  }

  /** Starts queued resumes while fewer than RESUME_AT_ONCE run; holds those over a usage limit. */
  function resumeNext() {
    let heldUntil = 0;
    for (const id of restart.queue) {
      if (restart.turning.size >= RESUME_AT_ONCE) break;
      const session = removed.has(id) ? undefined : store.getSession(id);
      const mark = store.getRestartMark(id);
      if (!session || !mark) {
        restart.queue = restart.queue.filter((q) => q !== id);
        continue;
      }
      const until = limitHeldUntil(session);
      if (until > Date.now()) {
        heldUntil = Math.max(heldUntil, until);
        continue;
      }
      restart.queue = restart.queue.filter((q) => q !== id);
      restart.turning.add(id);
      self.send(id, resumeNotice(mark), [], "dev-hub").catch((error: unknown) => {
        console.error(`dev-hub: couldn't resume session "${session.title}"`, error);
        store.setRestartMark(id, null);
        const why = error instanceof Error ? error.message : String(error);
        putItem(id, {
          id: randomUUID(),
          at: now(),
          kind: "system",
          text: `dev-hub couldn't resume this session after the restart: ${why}`,
        });
        restart.turning.delete(id);
        resumeNext();
      });
    }
    // A second past the reset, so the window has turned over. setTimeout holds ~24 days.
    if (restart.hold) {
      clearTimeout(restart.hold);
      restart.timers.delete(restart.hold);
      restart.hold = undefined;
    }
    if (heldUntil > 0) {
      restart.hold = later(
        () => {
          restart.hold = undefined;
          resumeNext();
        },
        Math.min(heldUntil - Date.now() + 1000, 2 ** 31 - 1),
      );
    }
  }

  /** The latest reset ahead of a rejected plan window of the session's provider, or 0. */
  function limitHeldUntil(session: SessionSummary): number {
    const provider = providerFor(session).provider;
    if (!provider) return 0;
    const { fiveHour, sevenDay } = currentLimits(provider.limits, Date.now());
    return Math.max(
      0,
      ...[fiveHour, sevenDay]
        .filter((w) => w?.status === "rejected" && w.resetsAt)
        .map((w) => Date.parse(w!.resetsAt!)),
    );
  }

  return self;
}

/** The notice a resumed session gets from dev-hub (docs/specs/restart-resume.md 4). */
export function resumeNotice(mark: RestartMark): string {
  const head =
    mark.kind === "waiting"
      ? "[dev-hub restarted] Your question or permission request was denied when dev-hub " +
        "stopped. Go on where you stopped; ask again if you still need it."
      : "[dev-hub restarted] Your turn was cut off when dev-hub stopped. Go on where you stopped.";
  if (mark.subagents.length === 0) return head;
  const subs = mark.subagents.map((s) => `"${s.title}" (session ${s.id})`).join(", ");
  return `${head} These subagents stopped with it: ${subs}. Run their work again if you still need it.`;
}

export type Host = ReturnType<typeof createHost>;

/** The host serving a verb call (one per hub). */
export type HostOf = (ctx: VerbContext) => Host;
