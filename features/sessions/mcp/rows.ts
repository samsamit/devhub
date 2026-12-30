// MCP servers as dev-hub shows them (docs/specs/mcp-servers.md 3): one row per
// server Claude Code lists, from the SDK's status. Pure: the part that decides
// what may leave the process. A server's config (args, URL, env values,
// headers) is never in a row; the target is the command's name or the URL's
// origin, and an error line has every such value cut out of it first.

import type { McpServerStatus } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

export const MCP_STATUSES = ["connected", "failed", "needs-auth", "pending", "disabled"] as const;
export const REMOVABLE_SCOPES = ["user", "project", "local"] as const;
/** An error line's longest length, in characters. */
export const ERROR_LIMIT = 300;
const CUT = "…";

export const McpFlow = z.object({
  id: z.string().describe("The sign-in's id, for sessions.mcpSignInCallback and mcpSignInCancel."),
  state: z
    .enum(["waiting", "done", "failed", "expired"])
    .describe(
      "waiting: the person is to sign in in the browser; done; failed; expired (10 minutes).",
    ),
  reason: z
    .string()
    .nullable()
    .describe("Why it failed or expired, one short line; never an address."),
});
export type McpFlow = z.infer<typeof McpFlow>;

export const McpServerRow = z.object({
  name: z.string().describe("The server's name as configured."),
  scope: z
    .string()
    .describe(
      "Where the server comes from: user, project, local, plugin, claudeai, managed... (Claude " +
        "Code's own word).",
    ),
  status: z
    .enum(MCP_STATUSES)
    .describe(
      "connected, failed, needs-auth (it needs the person to sign in), pending (still " +
        "starting when the check ended) or disabled (switched off for this project).",
    ),
  error: z
    .string()
    .nullable()
    .describe(
      "Why it failed, one line cut to 300 characters, its command, URL and values left out.",
    ),
  transport: z.enum(["stdio", "http", "sse", "claudeai", "other"]).describe("How it is reached."),
  target: z
    .string()
    .nullable()
    .describe("A stdio server's command name, or a remote server's origin (no path or query)."),
  toolCount: z.number().int().describe("How many tools it offers (0 until it is connected)."),
  removable: z
    .enum(REMOVABLE_SCOPES)
    .nullable()
    .describe(
      "The scope a `claude mcp remove` would use; null for plugin, claude.ai or managed ones.",
    ),
  signIn: z
    .enum(["http", "sse"])
    .nullable()
    .describe("Set for a remote server that can need an OAuth sign-in."),
  flow: McpFlow.nullable().describe("The server's sign-in under way or just ended, if any."),
});
export type McpServerRow = z.infer<typeof McpServerRow>;

export const McpList = z.object({
  checkedAt: z.string().describe("When Claude Code was last asked (ISO time)."),
  servers: z.array(McpServerRow).describe("The servers, in Claude Code's order."),
  signInAvailable: z
    .boolean()
    .describe(
      "Whether this Claude Code can sign in to a server from dev-hub; false: the person runs " +
        "`claude mcp login <name>` in a terminal.",
    ),
});
export type McpList = z.infer<typeof McpList>;

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
const values = (value: unknown): string[] =>
  Object.values(asRecord(value)).filter((v): v is string => typeof v === "string");

/** A stdio command's file name, without its folders. */
const baseName = (command: string) => command.split(/[\\/]/).filter(Boolean).at(-1) ?? command;

function originOf(url: unknown): string | null {
  if (typeof url !== "string") return null;
  try {
    const { origin } = new URL(url);
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
}

function transportOf(config: Record<string, unknown>): McpServerRow["transport"] {
  const type = config.type;
  if (type === "http" || type === "sse") return type;
  if (type === "claudeai-proxy") return "claudeai";
  if (type === undefined || type === "stdio")
    return typeof config.command === "string" ? "stdio" : "other";
  return "other";
}

type Env = Record<string, string | undefined>;

/** `${NAME}` and `${NAME:-default}` in a config value, as Claude Code expands them. */
const TEMPLATE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;

/** What a value becomes once its templates are expanded from `env`, and what they expand to. */
function expansions(value: string, env: Env): string[] {
  if (!value.includes("${")) return [];
  const parts: string[] = [];
  const whole = value.replace(TEMPLATE, (_, name: string, fallback?: string) => {
    const got = env[name] ?? process.env[name] ?? fallback ?? "";
    parts.push(got);
    return got;
  });
  return [whole, ...parts];
}

/**
 * Every value of a config that could carry a secret or a private path: args, URL (whole, path,
 * user and password, query values), env values and headers (whole and by word), each also as its
 * `${VAR}` templates expand.
 */
function sensitive(config: Record<string, unknown>, env: Env): string[] {
  const found = new Set<string>();
  const add = (value: string) => {
    // A value shorter than three characters is no secret, and cutting it would mangle the text.
    if (value.length >= 3) found.add(value);
    const at = value.indexOf("=");
    if (at > 0 && value.length - at - 1 >= 3) found.add(value.slice(at + 1));
  };
  const addAll = (value: string) => {
    add(value);
    for (const expanded of expansions(value, env)) add(expanded);
  };
  for (const value of [...strings(config.args), ...values(config.env)]) addAll(value);
  for (const value of values(config.headers)) {
    addAll(value);
    for (const word of value.split(/\s+/)) addAll(word);
  }
  if (typeof config.url === "string") {
    for (const url of [config.url, ...expansions(config.url, env)]) {
      add(url);
      try {
        const parsed = new URL(url);
        for (const part of [
          parsed.href,
          parsed.pathname,
          parsed.search.replace(/^\?/, ""),
          parsed.username,
          parsed.password,
          parsed.username && `${parsed.username}:${parsed.password}`,
        ]) {
          if (part) add(part);
        }
        for (const value of parsed.searchParams.values()) add(value);
      } catch {
        // Not a URL: the whole string was added above.
      }
    }
  }
  return [...found];
}

/**
 * An error text with every config value of its server replaced by "…", its command reduced to
 * the file's name, on one line and cut to the limit.
 */
export function scrubError(error: string, config: unknown, env: Env = {}): string {
  const given = asRecord(config);
  let text = error;
  if (typeof given.command === "string" && baseName(given.command) !== given.command) {
    text = text.split(given.command).join(baseName(given.command));
  }
  for (const value of sensitive(given, env).toSorted((a, b) => b.length - a.length)) {
    text = text.split(value).join(CUT);
  }
  text = text.replace(/\s+/g, " ").trim();
  return text.length > ERROR_LIMIT ? `${text.slice(0, ERROR_LIMIT - 1)}${CUT}` : text;
}

/** The row for one status, or null for dev-hub's own in-process server, which is never listed. */
export function toRow(status: McpServerStatus, env: Env = {}): McpServerRow | null {
  if (status.source === "sdk") return null;
  const config = asRecord(status.config);
  const transport = transportOf(config);
  const scope = status.source ?? status.scope ?? "unknown";
  return {
    name: status.name,
    scope,
    status: status.status,
    error: status.error ? scrubError(status.error, status.config, env) : null,
    transport,
    target:
      transport === "stdio"
        ? typeof config.command === "string"
          ? baseName(config.command)
          : null
        : originOf(config.url),
    toolCount: status.tools?.length ?? 0,
    removable: (REMOVABLE_SCOPES as readonly string[]).includes(scope)
      ? (scope as McpServerRow["removable"])
      : null,
    signIn: transport === "http" || transport === "sse" ? transport : null,
    flow: null,
  };
}

export const rowsOf = (statuses: readonly McpServerStatus[], env: Env = {}): McpServerRow[] =>
  statuses.flatMap((s) => toRow(s, env) ?? []);
