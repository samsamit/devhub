// The MCP servers in the browser as pure pieces (docs/specs/mcp-servers.md 4):
// the store's one `apply` for `sessions.mcpListed`, which providers the picker
// offers, and what a row says. No React here: the test seam.

import { upsert, type ItemState } from "@dev-hub/core/client";
import type { ProviderSummary } from "../providers.ts";
import type { McpList, McpServerRow } from "../mcp/rows.ts";

/** One list: a provider's config folder read for a project, or user-wide. */
export type McpEntry = { id: string; providerId: string; projectId: string | null; list: McpList };

export const listKey = (providerId: string, projectId: string | null) =>
  `${providerId}\u0000${projectId ?? ""}`;

export type McpListedEvent = {
  type: "sessions.mcpListed";
  providerId: string;
  projectId: string | null;
  list: McpList;
};

/** The store's one change: a listed event replaces its list. */
export function applyMcpEvent(
  state: ItemState<McpEntry>,
  event: { type: string },
): ItemState<McpEntry> {
  if (event.type !== "sessions.mcpListed") return state;
  const { providerId, projectId, list } = event as McpListedEvent;
  const id = listKey(providerId, projectId);
  // A list that was read earlier than the one held (an answer that came late) is ignored.
  const held = state.items.get(id);
  if (held && Date.parse(held.list.checkedAt) > Date.parse(list.checkedAt)) return state;
  return upsert(state, id, { id, providerId, projectId, list });
}

/**
 * The providers to offer, one per config folder (those that share one show the
 * same servers), or null when there is nothing to choose: fewer than two folders.
 */
export function pickerProviders(providers: readonly ProviderSummary[]): ProviderSummary[] | null {
  const byFolder = new Map<string, ProviderSummary>();
  for (const p of providers) {
    const have = byFolder.get(p.folder);
    if (!have || (p.default && !have.default)) byFolder.set(p.folder, p);
  }
  return byFolder.size >= 2 ? [...byFolder.values()] : null;
}

/** The provider whose list shows: the chosen one's folder, else the default's, else the first. */
export function shownProvider(
  providers: readonly ProviderSummary[],
  chosen: string | undefined,
): ProviderSummary | undefined {
  const picked = providers.find((p) => p.id === chosen);
  return picked ?? providers.find((p) => p.default) ?? providers[0];
}

export const STATUS_WORD: Record<McpServerRow["status"], string> = {
  connected: "Connected",
  failed: "Failed",
  "needs-auth": "Needs sign-in",
  pending: "Starting",
  disabled: "Off",
};

export const STATUS_TONE: Record<McpServerRow["status"], string> = {
  connected: "bg-status-success-soft text-status-success",
  failed: "bg-status-danger-soft text-status-danger",
  "needs-auth": "bg-status-warning-soft text-status-warning",
  pending: "bg-status-info-soft text-status-info",
  disabled: "bg-status-neutral-soft text-status-neutral",
};

const SCOPE_WORD: Record<string, string> = {
  user: "User",
  project: "Project",
  local: "Local",
  plugin: "Plugin",
  claudeai: "claude.ai",
  managed: "Managed",
};
export const scopeWord = (scope: string) => SCOPE_WORD[scope] ?? scope;

/** A server a reconnect can help: it failed, or waits for a sign-in the row has no button for. */
export const canReconnect = (row: McpServerRow) =>
  row.status === "failed" ||
  // A server that waits for a sign-in has Sign in instead (a connector signs in in claude.ai).
  (row.status === "needs-auth" && row.signIn === null && row.transport !== "claudeai");

/** What the person runs in a terminal to sign in, for a provider with its own config folder or not. */
export const loginCommand = (name: string, folder: string | null) =>
  `${folder ? `CLAUDE_CONFIG_DIR=${folder} ` : ""}claude mcp login ${name}`;

export type McpDraft = {
  transport: "stdio" | "http" | "sse";
  command: string;
  /** One argument per line. */
  args: string;
  url: string;
  /** Env (stdio) or headers (http and sse). */
  pairs: { key: string; value: string }[];
};

/** What is wrong with the name/value rows: a value with no name, or one name twice. */
export function pairProblem(pairs: { key: string; value: string }[]): {
  message: string;
  rows: number[];
} | null {
  const bad = new Set<number>();
  const seen = new Map<string, number>();
  pairs.forEach((p, i) => {
    const key = p.key.trim();
    if (key === "") {
      if (p.value !== "") bad.add(i);
      return;
    }
    const first = seen.get(key);
    if (first !== undefined) {
      bad.add(first);
      bad.add(i);
    } else seen.set(key, i);
  });
  return bad.size === 0
    ? null
    : {
        message: "Give each value a name; names must differ.",
        rows: [...bad].sort((a, b) => a - b),
      };
}

/** The server's JSON as `claude mcp add-json` reads it, from the dialog's fields. */
export function buildConfig(d: McpDraft): string {
  const pairs = Object.fromEntries(
    d.pairs.filter((p) => p.key.trim() !== "").map((p) => [p.key.trim(), p.value]),
  );
  const has = Object.keys(pairs).length > 0;
  if (d.transport === "stdio") {
    const args = d.args
      .split("\n")
      .map((a) => a.trim())
      .filter(Boolean);
    return JSON.stringify({
      command: d.command.trim(),
      ...(args.length > 0 ? { args } : {}),
      ...(has ? { env: pairs } : {}),
    });
  }
  return JSON.stringify({
    type: d.transport,
    url: d.url.trim(),
    ...(has ? { headers: pairs } : {}),
  });
}

/** Where `claude mcp remove` deletes a server from, for the confirmation. */
export const WHERE: Record<"user" | "project" | "local", string> = {
  user: "your user config",
  local: "this project's local config",
  project: "the project's .mcp.json (shared through git)",
};
