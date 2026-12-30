// Test helpers: a fake Agent SDK `query` the tests drive by hand, and
// builders for the SDK messages the host reads. Only tests and the stress
// scenario (app/stress.ts) import this file.

import type {
  AccountInfo,
  CanUseTool,
  ModelInfo,
  Options,
  SlashCommand,
  PermissionResult,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { EFFORTS } from "./chat.ts";
import type { QueryFn } from "./host.ts";

export type FakeUsage = {
  rate_limits_available: boolean;
  rate_limits: Record<string, unknown> | null;
};

export type FakeRun = {
  options: Options;
  /** User messages the host has sent so far. */
  sent: SDKUserMessage[];
  closed: boolean;
  /** While set, close() ends the message stream only once this settles (a slow exit). */
  closing?: Promise<void>;
  /** Task (subagent) ids the host stopped with stopTask. */
  stoppedTasks: string[];
  /**
   * The MCP servers the host added with setMcpServers, as the CLI would hold
   * them now: a call replaces what earlier calls set.
   */
  mcpServers: Record<string, unknown>;
  /** Control calls the host made: interrupt, setModel, applyFlagSettings, setMcpServers..., in order. */
  controls: { name: string; arg?: unknown }[];
  /** Control calls that fail, by name (e.g. "applyFlagSettings", or "setMcpServers:remove"). */
  refuse: Set<string>;
  /** Delivers an SDK message to the host. */
  push: (message: SDKMessage) => void;
  /** Makes the query fail with this error. */
  fail: (error: Error) => void;
  /** Answers initializationResult() with the catalog and this account (or fails it). */
  initialize: (account: AccountInfo | Error) => void;
  /** What getSettings() reports as applied (default: Sonnet 5.5 at high effort). */
  applied?: { model?: string | null; effort?: string | null };
  /** What the SDK's usage request answers; it fails while unset. */
  usage?: FakeUsage | Promise<FakeUsage>;
  /** The options of each usage request the host made (kept apart from `controls`). */
  usageAsked: unknown[];
  /** What getContextUsage() answers; it fails while unset. */
  contextUsage?: { totalTokens: number; maxTokens: number };
  /** Servers setMcpServers reports it couldn't connect (it still resolves). */
  mcpErrors?: Record<string, string>;
  /**
   * Decides a tool call in the order the CLI does (Agent SDK permissions doc):
   * PreToolUse hooks (a deny wins in every mode, then an allow), bypassPermissions,
   * `allowedTools`, dontAsk's denial, then `canUseTool` ("asks" while it waits
   * for the user). `mcpServer` is the provenance the CLI reports. Modelled for
   * MCP tools only; plan, acceptEdits and auto are taken as default for them.
   */
  use: (
    toolName: string,
    input: Record<string, unknown>,
    mcpServer?: { name: string; source: string },
  ) => Promise<"allowed" | "denied" | "asks">;
  /**
   * Whether the PreToolUse hooks alone let the tool run unasked, in every mode
   * (from dev-hub's own server unless told otherwise): how dev-hub pre-allows.
   */
  allows: (toolName: string, mcpServer?: { name: string; source: string }) => Promise<boolean>;
  /** Asks the host for permission the way the CLI does. */
  ask: (
    toolName: string,
    input: Record<string, unknown>,
    extra?: { agentID?: string },
  ) => Promise<PermissionResult>;
};

/** What the fake Claude Code reports at start-up: two commands and two models. */
export const fakeCatalog = {
  commands: [
    { name: "review", description: "Review the diff", argumentHint: "", builtin: true },
    { name: "deploy", description: "Ship it (project skill)", argumentHint: "<env>" },
  ],
  models: [
    {
      value: "sonnet",
      resolvedModel: "claude-sonnet-5-5",
      displayName: "Sonnet",
      description: "Everyday model",
      supportsEffort: true,
      supportedEffortLevels: [...EFFORTS],
    },
    { value: "haiku", displayName: "Haiku", description: "Fastest", supportsEffort: false },
  ],
} as unknown as { commands: SlashCommand[]; models: ModelInfo[] };

/**
 * `account`: every run answers initializationResult() at once with it; without
 * it, a test answers each run by hand with `run.initialize`.
 */
export function createFakeQuery(catalog = fakeCatalog, account?: AccountInfo) {
  const runs: FakeRun[] = [];
  /** While set, setMcpServers answers only once this settles (to test what waits for it). */
  const hold: { mcp?: Promise<void> } = {};
  /**
   * What getSettings() reports for runs without their own `applied`, and what
   * the usage request answers for runs without their own `usage` (by the
   * run's options, so each provider can answer its own: the demo's readings).
   */
  const settings: {
    applied?: FakeRun["applied"];
    usage?: (options: FakeRun["options"]) => FakeRun["usage"];
    /**
     * The commands reloadSkills() answers with, by name (default: those not
     * Claude Code's own); null: the CLI fails the request.
     */
    skills?: string[] | null;
  } = {};
  const query: QueryFn = ({ prompt, options }) => {
    const queue: (SDKMessage | Error | null)[] = [];
    let wake: (() => void) | undefined;
    const deliver = (item: SDKMessage | Error | null) => {
      queue.push(item);
      wake?.();
    };
    let initialize!: (account: AccountInfo | Error) => void;
    const initialized = new Promise<typeof catalog & { account: AccountInfo }>(
      (resolve, reject) => {
        initialize = (answer) =>
          answer instanceof Error ? reject(answer) : resolve({ ...catalog, account: answer });
      },
    );
    initialized.catch(() => undefined);
    if (account) initialize(account);
    const run: FakeRun = {
      use: (...args) => use(...args),
      allows: async () => false,
      initialize,
      options,
      sent: [],
      closed: false,
      stoppedTasks: [],
      usageAsked: [],
      mcpServers: {},
      controls: [],
      refuse: new Set(),
      push: deliver,
      fail: deliver,
      ask: (toolName, input, extra) =>
        (options.canUseTool as CanUseTool)(toolName, input, {
          signal: new AbortController().signal,
          toolUseID: `toolu_${toolName}`,
          requestId: "cli-request",
          ...extra,
        }) as Promise<PermissionResult>,
    };
    let mode = options.permissionMode ?? "default";
    /** The PreToolUse hooks' decision: a deny wins over an allow; undefined when none decides. */
    const hooksDecide = async (
      toolName: string,
      input: Record<string, unknown>,
      mcpServer?: { name: string; source: string },
    ): Promise<"allow" | "deny" | undefined> => {
      let allowed = false;
      for (const matcher of options.hooks?.PreToolUse ?? []) {
        // The CLI tests a matcher as an unanchored regex (checked on Claude Code 2.1.331).
        if (matcher.matcher && !new RegExp(matcher.matcher).test(toolName)) continue;
        for (const hook of matcher.hooks) {
          const hookInput = {
            hook_event_name: "PreToolUse",
            session_id: "s",
            transcript_path: "",
            cwd: options.cwd ?? "",
            tool_name: toolName,
            tool_input: input,
            tool_use_id: `toolu_${toolName}`,
            ...(mcpServer ? { mcp_server: mcpServer } : {}),
          } as const;
          const out = await hook(hookInput, `toolu_${toolName}`, {
            signal: new AbortController().signal,
          });
          const specific = "hookSpecificOutput" in out ? out.hookSpecificOutput : undefined;
          if (specific && "permissionDecision" in specific) {
            if (specific.permissionDecision === "deny") return "deny";
            if (specific.permissionDecision === "allow") allowed = true;
          }
        }
      }
      return allowed ? "allow" : undefined;
    };
    run.allows = async (toolName, mcpServer = { name: "devhub", source: "sdk" }) =>
      (await hooksDecide(toolName, {}, mcpServer)) === "allow";
    const use: FakeRun["use"] = async (toolName, input, mcpServer) => {
      const hooks = await hooksDecide(toolName, input, mcpServer);
      if (hooks === "deny") return "denied";
      if (hooks === "allow") return "allowed";
      if (mode === "bypassPermissions") return "allowed";
      if (options.allowedTools?.includes(toolName)) return "allowed";
      if (mode === "dontAsk") return "denied";
      const asked = (options.canUseTool as CanUseTool)(toolName, input, {
        signal: new AbortController().signal,
        toolUseID: `toolu_${toolName}`,
        requestId: "cli-request",
        ...(mcpServer ? { mcpServer } : {}),
      }).then((r) => (r?.behavior === "allow" ? "allowed" : "denied"));
      return Promise.race([asked, new Promise<"asks">((r) => setTimeout(() => r("asks"), 0))]);
    };
    runs.push(run);
    void (async () => {
      for await (const message of prompt) run.sent.push(message);
    })();
    async function* messages(): AsyncGenerator<SDKMessage> {
      while (true) {
        const next = queue.shift();
        if (next === undefined) {
          await new Promise<void>((resolve) => (wake = resolve));
          continue;
        }
        if (next === null) return;
        if (next instanceof Error) throw next;
        yield next;
      }
    }
    return Object.assign(messages(), {
      close() {
        run.closed = true;
        if (run.closing) void run.closing.then(() => deliver(null));
        else deliver(null);
      },
      async stopTask(taskId: string) {
        if (run.refuse.has("stopTask")) throw new Error("no such task");
        run.stoppedTasks.push(taskId);
      },
      async interrupt() {
        run.controls.push({ name: "interrupt" });
      },
      async setModel(model?: string) {
        if (run.refuse.has("setModel")) throw new Error("no such model");
        run.controls.push({ name: "setModel", arg: model });
      },
      async applyFlagSettings(settings: Record<string, unknown>) {
        if (run.refuse.has("applyFlagSettings")) throw new Error("bad settings");
        run.controls.push({ name: "applyFlagSettings", arg: settings });
      },
      async setPermissionMode(next: string) {
        if (run.refuse.has("setPermissionMode")) throw new Error("mode not available");
        run.controls.push({ name: "setPermissionMode", arg: next });
        mode = next as typeof mode;
      },
      async setMcpServers(servers: Record<string, unknown>) {
        await hold.mcp;
        if (run.refuse.has("setMcpServers")) throw new Error("the server didn't attach");
        // "setMcpServers:remove": only a call that removes every server (`{}`) fails.
        if (Object.keys(servers).length === 0 && run.refuse.has("setMcpServers:remove"))
          throw new Error("the server didn't go");
        run.controls.push({ name: "setMcpServers", arg: Object.keys(servers) });
        run.mcpServers = servers;
        return { added: Object.keys(servers), removed: [], errors: run.mcpErrors ?? {} };
      },
      initializationResult: () => initialized,
      supportedCommands: async () => catalog.commands,
      async reloadSkills() {
        run.controls.push({ name: "reloadSkills" });
        const names = settings.skills;
        if (names === null) throw new Error("no such request");
        return {
          skills: catalog.commands.filter((c) =>
            names ? names.includes(c.name) : c.builtin !== true,
          ),
        };
      },
      async getSettings() {
        if (run.refuse.has("getSettings")) throw new Error("no settings");
        return {
          applied: run.applied ??
            settings.applied ?? { model: "claude-sonnet-5-5", effort: "high" },
        };
      },
      async usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET(opts?: {
        skipBehaviors?: boolean;
      }) {
        run.usageAsked.push(opts);
        const usage = run.usage ?? settings.usage?.(options);
        if (!usage) throw new Error("no usage");
        return usage;
      },
      async getContextUsage() {
        if (!run.contextUsage) throw new Error("no context usage");
        return run.contextUsage;
      },
    });
  };
  return { query, runs, hold, settings };
}

const msg = (value: Record<string, unknown>) => value as unknown as SDKMessage;

export const sdk = {
  init: (sessionId: string) => msg({ type: "system", subtype: "init", session_id: sessionId }),

  streamStart: (messageId: string, parent: string | null = null) =>
    msg({
      type: "stream_event",
      parent_tool_use_id: parent,
      event: { type: "message_start", message: { id: messageId } },
    }),

  blockStart: (index: number, type: "text" | "thinking", parent: string | null = null) =>
    msg({
      type: "stream_event",
      parent_tool_use_id: parent,
      event: {
        type: "content_block_start",
        index,
        content_block: type === "text" ? { type, text: "" } : { type, thinking: "" },
      },
    }),

  blockStop: (index: number, parent: string | null = null) =>
    msg({
      type: "stream_event",
      parent_tool_use_id: parent,
      event: { type: "content_block_stop", index },
    }),

  delta: (index: number, text: string, kind: "text" | "thinking" = "text") =>
    msg({
      type: "stream_event",
      parent_tool_use_id: null,
      event: {
        type: "content_block_delta",
        index,
        delta:
          kind === "text"
            ? { type: "text_delta", text }
            : { type: "thinking_delta", thinking: text },
      },
    }),

  assistant: (
    messageId: string,
    content: Record<string, unknown>[],
    extra: {
      parent?: string;
      agentId?: string;
      uuid?: string;
      error?: string;
      /** The API call's model and usage (token-use.ts reads them). */
      model?: string;
      usage?: Record<string, unknown>;
    } = {},
  ) =>
    msg({
      type: "assistant",
      uuid: extra.uuid ?? `uuid-${messageId}-${content.length}`,
      parent_tool_use_id: extra.parent ?? null,
      agent_id: extra.agentId,
      message: { id: messageId, content, model: extra.model, usage: extra.usage },
      ...(extra.error ? { error: extra.error } : {}),
    }),

  text: (text: string) => ({ type: "text", text }),
  thinking: (thinking: string) => ({ type: "thinking", thinking }),
  toolUse: (id: string, name: string, input: Record<string, unknown>) => ({
    type: "tool_use",
    id,
    name,
    input,
  }),

  toolResult: (
    toolUseId: string,
    content: unknown,
    extra: { isError?: boolean; parent?: string; toolUseResult?: unknown } = {},
  ) =>
    msg({
      type: "user",
      uuid: `result-${toolUseId}`,
      parent_tool_use_id: extra.parent ?? null,
      tool_use_result: extra.toolUseResult,
      message: {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: toolUseId, content, is_error: extra.isError },
        ],
      },
    }),

  userText: (text: string, parent: string | null, uuid = `user-${text}`) =>
    msg({
      type: "user",
      uuid,
      parent_tool_use_id: parent,
      message: { role: "user", content: text },
    }),

  taskStarted: (taskId: string, toolUseId: string, backgrounded: boolean) =>
    msg({
      type: "system",
      subtype: "task_started",
      task_id: taskId,
      tool_use_id: toolUseId,
      description: "task",
      is_backgrounded: backgrounded,
    }),

  taskNotification: (taskId: string, toolUseId: string, status: string) =>
    msg({
      type: "system",
      subtype: "task_notification",
      task_id: taskId,
      tool_use_id: toolUseId,
      status,
      output_file: "",
      summary: "",
    }),

  /**
   * A subagent's progress. Claude Code sends one per tool call, `description`
   * saying what the call does; with agentProgressSummaries on, also one about
   * every 30 s whose `summary` (and `description`) is a written line.
   */
  taskProgress: (
    taskId: string,
    toolUseId: string,
    progress: {
      description: string;
      summary?: string;
      lastToolName?: string;
      usage?: { total_tokens: number; tool_uses: number; duration_ms: number };
    },
  ) =>
    msg({
      type: "system",
      subtype: "task_progress",
      task_id: taskId,
      tool_use_id: toolUseId,
      description: progress.description,
      usage: progress.usage ?? { total_tokens: 6000, tool_uses: 1, duration_ms: 900 },
      ...(progress.summary ? { summary: progress.summary } : {}),
      ...(progress.lastToolName ? { last_tool_name: progress.lastToolName } : {}),
    }),

  /** Claude Code's sentence for one batch of tool calls (CLAUDE_CODE_EMIT_TOOL_USE_SUMMARIES). */
  toolUseSummary: (summary: string, toolUseIds: string[], uuid = `sum-${toolUseIds[0]}`) =>
    msg({ type: "tool_use_summary", summary, preceding_tool_use_ids: toolUseIds, uuid }),

  rateLimit: (info: Record<string, unknown>) =>
    msg({ type: "rate_limit_event", uuid: "rl", session_id: "s", rate_limit_info: info }),

  /**
   * A turn a usage limit stopped, as the SDK's types describe it (auto-switch
   * spec 4.1): the window reached (`resetsAt` in Unix seconds), Claude Code's
   * synthetic API-error message, and an error result. `rejected: false` is a
   * server-side 429 after its retries, with no window reached.
   */
  limitStopped: (
    uuid: string,
    { window = "five_hour", resetsAt = 4_102_496_400, rejected = true } = {},
  ): SDKMessage[] => [
    ...(rejected
      ? [
          msg({
            type: "rate_limit_event",
            uuid: `rl-${uuid}`,
            session_id: "s",
            rate_limit_info: {
              status: "rejected",
              rateLimitType: window,
              utilization: 1,
              resetsAt,
            },
          }),
        ]
      : []),
    msg({
      type: "assistant",
      uuid: `limit-${uuid}`,
      parent_tool_use_id: null,
      message: { id: `limit-${uuid}`, content: [{ type: "text", text: "You've hit your limit" }] },
      error: "rate_limit",
    }),
    msg({
      type: "result",
      subtype: "success",
      uuid,
      is_error: true,
      duration_ms: 1200,
      total_cost_usd: 0,
    }),
  ],

  result: (uuid = "result-1", isError = false, modelUsage?: Record<string, unknown>) =>
    msg({
      type: "result",
      subtype: isError ? "error_during_execution" : "success",
      uuid,
      is_error: isError,
      duration_ms: 1200,
      total_cost_usd: 0.01,
      ...(modelUsage ? { modelUsage } : {}),
    }),
};
