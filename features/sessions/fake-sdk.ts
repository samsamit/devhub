// Test helpers: a fake Agent SDK `query` the tests drive by hand, and
// builders for the SDK messages the host reads. Only tests and the stress
// scenario (app/stress.ts) import this file.

import type {
  AccountInfo,
  CanUseTool,
  McpServerStatus,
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
  /** The servers this run has switched off (its own state, from what was saved at its start). */
  mcpDisabled: Set<string>;
  /** A session's own view of the sign-ins, from its start and its reconnects; a probe reads the shared one. */
  mcpAuth: Map<string, boolean>;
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

/** An MCP server the fake Claude Code holds: its status as `mcpServerStatus` reports it once settled. */
export type FakeMcpServer = Omit<McpServerStatus, "status"> & {
  status?: McpServerStatus["status"];
};

/**
 * The fake's MCP world, shared by every run like the config folder it stands
 * for: the servers, how many status calls answer "pending" first (a run's own
 * count), and the disabled names Claude Code saves per project folder.
 */
export type FakeMcp = {
  servers: FakeMcpServer[];
  pendingCalls: number;
  disabled: Map<string, Set<string>>;
  /** Servers whose switching on fails after it was saved (they can't start). */
  connectFails: Set<string>;
  /** Every switch fails before it is saved. */
  refuseToggle: boolean;
  /** Reconnecting fails with this message. */
  refuseReconnect: string | null;
  /** The status request never answers. */
  hang: boolean;
  /**
   * The sign-in state per server (true: signed in, false: signed out), kept in the config
   * folder like the real token: a probe sees it at once, a session only after it reconnects.
   */
  auth: Map<string, boolean>;
  /** The Claude Code has no sign-in methods (they are untyped in the SDK). */
  noAuthMethods: boolean;
  /** `mcpAuthenticate` says the person has nothing to do (already signed in). */
  authNeedsNoAction: boolean;
  /** The address `mcpAuthenticate` gives. */
  authUrl: string;
  /** Handing over a pasted address fails with an error that holds it, as a careless one could. */
  submitFails: boolean;
  /** The status request fails with this message. */
  breakStatus: string | null;
  /** The person finished the sign-in in the browser: the server connects. */
  completeSignIn: (name: string) => void;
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
  const mcp: FakeMcp = {
    servers: [],
    pendingCalls: 0,
    disabled: new Map(),
    connectFails: new Set(),
    refuseToggle: false,
    refuseReconnect: null,
    hang: false,
    auth: new Map(),
    noAuthMethods: false,
    authNeedsNoAction: false,
    authUrl: "http://127.0.0.1:9/acme-sign-in",
    submitFails: false,
    breakStatus: null,
    completeSignIn: (name) => void mcp.auth.set(name, true),
  };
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
    /** The version and models of the `claude` runs start from now on (an update between runs). */
    version?: string;
    models?: ModelInfo[];
  } = {};
  const query: QueryFn = ({ prompt, options }) => {
    const queue: (SDKMessage | Error | null)[] = [];
    let wake: (() => void) | undefined;
    const deliver = (item: SDKMessage | Error | null) => {
      queue.push(item);
      wake?.();
    };
    let initialize!: (account: AccountInfo | Error) => void;
    // Fixed when the process starts, as Claude Code's own answer is.
    const own = {
      ...catalog,
      ...(settings.models ? { models: settings.models } : {}),
      ...(settings.version ? { claude_code_version: settings.version } : {}),
    };
    const initialized = new Promise<typeof own & { account: AccountInfo }>((resolve, reject) => {
      initialize = (answer) =>
        answer instanceof Error ? reject(answer) : resolve({ ...own, account: answer });
    });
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
      mcpDisabled: new Set(mcp.disabled.get(options.cwd ?? "") ?? []),
      mcpAuth: new Map(mcp.auth),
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
    let statusCalls = 0;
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
      async mcpServerStatus() {
        if (mcp.hang) await new Promise<never>(() => {});
        if (mcp.breakStatus) throw new Error(mcp.breakStatus);
        const settled = (statusCalls += 1) > mcp.pendingCalls;
        const auth = options.persistSession === false ? mcp.auth : run.mcpAuth;
        return mcp.servers.map((server) => {
          const signed = auth.get(server.name);
          return {
            ...server,
            status: run.mcpDisabled.has(server.name)
              ? ("disabled" as const)
              : !settled
                ? ("pending" as const)
                : signed === undefined
                  ? (server.status ?? "connected")
                  : signed
                    ? ("connected" as const)
                    : ("needs-auth" as const),
          };
        });
      },
      async toggleMcpServer(name: string, enabled: boolean) {
        if (mcp.refuseToggle) throw new Error("not now");
        run.controls.push({ name: "toggleMcpServer", arg: [name, enabled] });
        if (enabled) run.mcpDisabled.delete(name);
        else run.mcpDisabled.add(name);
        mcp.disabled.set(options.cwd ?? "", new Set(run.mcpDisabled));
        // Switching on connects the server: one that can't start fails the request, saved or not.
        if (enabled && mcp.connectFails.has(name)) throw new Error("spawn failed");
      },
      async reconnectMcpServer(name: string) {
        if (mcp.refuseReconnect) throw new Error(mcp.refuseReconnect);
        if (run.mcpDisabled.has(name)) throw new Error(`enable ${name} before reconnecting`);
        run.controls.push({ name: "reconnectMcpServer", arg: name });
        const signed = mcp.auth.get(name);
        if (signed !== undefined) run.mcpAuth.set(name, signed);
      },
      ...(mcp.noAuthMethods
        ? {}
        : {
            async mcpAuthenticate(name: string) {
              run.controls.push({ name: "mcpAuthenticate", arg: name });
              if (mcp.authNeedsNoAction) mcp.completeSignIn(name);
              return {
                authUrl: mcp.authUrl,
                requiresUserAction: !mcp.authNeedsNoAction,
                callbackExpected: true,
                callbackPort: 9,
              };
            },
            async mcpSubmitOAuthCallbackUrl(name: string, url: string) {
              if (mcp.submitFails) throw new Error(`could not use ${url}`);
              run.controls.push({ name: "mcpSubmitOAuthCallbackUrl", arg: [name, url] });
              mcp.completeSignIn(name);
            },
            async mcpClearAuth(name: string) {
              run.controls.push({ name: "mcpClearAuth", arg: name });
              mcp.auth.set(name, false);
            },
          }),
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
  return { query, runs, hold, settings, mcp };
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
