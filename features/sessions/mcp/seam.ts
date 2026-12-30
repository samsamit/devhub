// What the MCP module (docs/specs/mcp-servers.md) takes from the sessions
// host: a probe that holds the user's MCP config open, and the live sessions
// on a config folder. The host implements it (host.ts `mcpHost`); the module
// never sees a provider's launch or a session's query beyond these.

import type { McpServerStatus } from "@anthropic-ai/claude-agent-sdk";
import type { HubEvent } from "@dev-hub/core";

/** The MCP control requests of a query, all present. */
export type McpQuery = {
  mcpServerStatus(): Promise<McpServerStatus[]>;
  toggleMcpServer(serverName: string, enabled: boolean): Promise<void>;
  reconnectMcpServer(serverName: string): Promise<void>;
  /**
   * The OAuth sign-in. Not in the SDK's types (they are in its runtime): absent on a Claude
   * Code or SDK without them, and then the person signs in in a terminal.
   */
  mcpAuthenticate?(serverName: string): Promise<unknown>;
  mcpSubmitOAuthCallbackUrl?(serverName: string, callbackUrl: string): Promise<unknown>;
  mcpClearAuth?(serverName: string): Promise<unknown>;
};

export type McpHost = {
  /**
   * The provider a list is for (the default when none is named) and every
   * provider on its config folder; `folder` keys the cache.
   */
  place(providerId?: string): { providerId: string; folder: string; sharing: string[] };
  /**
   * Runs `use` on a short `claude` with the user's MCP config in the project's folder or,
   * with no project, in an empty folder of dev-hub's (user-wide). Closed after, and by stopAll.
   */
  probe<T>(
    providerId: string,
    projectId: string | null,
    use: (query: McpQuery, signal: AbortSignal) => Promise<T>,
    /** `holdMs`: keep it open this long (a sign-in waits for the person) instead of the usual wait; `signal`: aborting it closes the probe at once. */
    hold?: { holdMs: number; signal?: AbortSignal },
  ): Promise<T>;
  /**
   * Applies `action` to each live session on the config folder that holds the user's MCP
   * servers (not stopping, not on dev-hub's server alone) and is in the project (none:
   * every project). A session's failure is logged by its id and never thrown.
   */
  each(
    folder: string,
    projectId: string | null,
    action: (query: McpQuery) => Promise<void>,
  ): Promise<void>;
  /**
   * Runs the provider's `claude` with `args` (and `stdin`, written then closed) in the project's
   * folder or, with no project, dev-hub's empty one, in a cut environment: the provider's folder
   * and values, not dev-hub's. True when it ended with code 0. Its output is never passed on:
   * it can echo the config.
   */
  command(
    providerId: string,
    projectId: string | null,
    args: readonly string[],
    stdin?: string,
  ): Promise<boolean>;
  /** The environment a provider's `claude` starts with, for what its servers' config expands from. */
  env(providerId: string): Record<string, string | undefined>;
  emit(event: HubEvent): void;
  /** Gaps and limits of a probe's wait for servers to settle; tests shorten them. */
  pollMs: number;
  waitMs: number;
  /** How long a sign-in waits for the person, and how often it looks at the server meanwhile. */
  flowMs: number;
  flowPollMs: number;
};
