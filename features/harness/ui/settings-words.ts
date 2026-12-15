// The Claude settings view's words: the sections settings show in (by what
// people come to ask, not by how the files store them), plain names and hints
// for the common keys, what each permission mode means, and the summary on
// top. Claude Code's own key stays beside each plain name, so the file is
// easy to find.

import { formatValue, MODE_NAME, SCOPE_LABEL } from "./format.ts";
import type { Scope, Setting } from "./types.ts";

export type SectionId = "permissions" | "general" | "hooks" | "mcp" | "env";

const MCP_KEYS = new Set([
  "enableAllProjectMcpServers",
  "enabledMcpjsonServers",
  "disabledMcpjsonServers",
  "allowedMcpServers",
  "deniedMcpServers",
  "enabledPlugins",
  "extraKnownMarketplaces",
]);

/** The page's sections, in the order they show. */
export const SECTIONS: { id: SectionId; title: string; hint: string | null }[] = [
  {
    id: "permissions",
    title: "Permissions",
    hint: "What sessions may do without asking. Rules from every file join; a deny rule wins over ask and allow.",
  },
  { id: "general", title: "Model and other settings", hint: null },
  {
    id: "hooks",
    title: "Hooks",
    hint: "Commands Claude Code runs on session events. Hooks from every file all run.",
  },
  {
    id: "mcp",
    title: "MCP servers and plugins",
    hint: "Which MCP servers and plugins sessions may use. The servers themselves are set in .mcp.json and ~/.claude.json, not here.",
  },
  {
    id: "env",
    title: "Environment variables",
    hint: "Set in every session Claude Code starts here. Values stay hidden, as they can hold secrets.",
  },
];

/** The section a setting shows in. */
export function sectionOf(key: string): SectionId {
  if (key.startsWith("permissions.")) return "permissions";
  if (key.startsWith("hooks.")) return "hooks";
  if (key.startsWith("env.")) return "env";
  if (MCP_KEYS.has(key.split(".")[0]!)) return "mcp";
  return "general";
}

/** Keys that lead their section, in this order; the rest follow by key. */
const LEADING = [
  "permissions.defaultMode",
  "permissions.allow",
  "permissions.ask",
  "permissions.deny",
  "permissions.additionalDirectories",
  "model",
];

/** `settings` in reading order within their sections. */
export function inReadingOrder(settings: Setting[]): Setting[] {
  const rank = (key: string) => {
    const i = LEADING.indexOf(key);
    return i === -1 ? LEADING.length : i;
  };
  return settings.toSorted((a, b) => rank(a.key) - rank(b.key) || a.key.localeCompare(b.key));
}

/** Plain names for common keys, in Claude Code's own words. */
const NAME: Record<string, string> = {
  model: "Model",
  "permissions.defaultMode": "Default permission mode",
  "permissions.allow": "Allow",
  "permissions.ask": "Ask",
  "permissions.deny": "Deny",
  "permissions.additionalDirectories": "Additional directories",
  "permissions.disableBypassPermissionsMode": "Bypass permissions mode",
  alwaysThinkingEnabled: "Extended thinking",
  cleanupPeriodDays: "Keep sessions for (days)",
  includeCoAuthoredBy: "Co-authored-by line",
  outputStyle: "Output style",
  apiKeyHelper: "API key helper",
  enableAllProjectMcpServers: "Every project MCP server",
  enabledMcpjsonServers: "MCP servers on",
  disabledMcpjsonServers: "MCP servers off",
};

/** Plain hints for keys whose schema text is written for the schema, not for people. */
const HINT: Record<string, string> = {
  model: "The model sessions start with; a session can switch.",
  "permissions.allow": "Tool uses that run without asking.",
  "permissions.ask": "Tool uses that always ask first, even when a rule allows them.",
  "permissions.deny": "Tool uses that are refused, whatever else allows them.",
  "permissions.additionalDirectories":
    "Folders outside the project Claude may read; edits there follow the mode and rules.",
};

/** Hook events by what they mean; others show Claude Code's name alone. */
const HOOK_EVENT: Record<string, string> = {
  PreToolUse: "Before a tool runs",
  PostToolUse: "After a tool runs",
  PostToolUseFailure: "After a tool fails",
  PermissionRequest: "When Claude asks for permission",
  Notification: "When Claude sends a notification",
  UserPromptSubmit: "When you send a message",
  Stop: "When Claude finishes its turn",
  SubagentStart: "When a subagent starts",
  SubagentStop: "When a subagent finishes",
  PreCompact: "Before the conversation is compacted",
  SessionStart: "When a session starts",
  SessionEnd: "When a session ends",
};

/**
 * How a setting is named on its row: a plain name (mono when it is a name
 * from the file itself, such as a variable or a plugin), and Claude Code's key
 * beside it when the name isn't the key.
 */
export function nameOf(key: string): { name: string; mono: boolean; code: string | null } {
  const known = NAME[key];
  if (known) return { name: known, mono: false, code: key };
  const [head = "", ...rest] = key.split(".");
  const tail = rest.join(".");
  if (head === "env" && tail) return { name: tail, mono: true, code: null };
  if (head === "hooks" && tail) {
    const plain = HOOK_EVENT[tail];
    return plain
      ? { name: plain, mono: false, code: tail }
      : { name: tail, mono: true, code: null };
  }
  if (head === "enabledPlugins" && tail) return { name: tail, mono: true, code: head };
  return { name: key, mono: true, code: null };
}

/** What each permission mode means, as a clause (the session composer's wording). */
const MODE_MEANING: Record<string, string> = {
  default: "it asks before editing files or running commands",
  acceptEdits: "it edits files without asking and asks before other commands",
  plan: "it reads and plans, and changes nothing until you approve",
  auto: "a classifier approves or refuses each tool use, and it asks when unsure",
  dontAsk: "it never asks and refuses anything not allowed by a rule",
  bypassPermissions: "it runs every tool call without asking",
};

/**
 * Where `permissions.defaultMode` applies: dev-hub gives every session its
 * own mode (picked in its composer), so this setting only sets where `claude`
 * in a terminal starts.
 */
const MODE_SCOPE =
  "Where claude in a terminal starts; a dev-hub session takes the mode picked in its composer.";

/**
 * A row's hint: a plain one for common keys, where the permission mode
 * applies and what it means, else Claude's schema text with its "DEPRECATED."
 * lead turned into a flag. Variables, hooks and plugins get none: their
 * section says it once.
 */
export function hintOf(setting: Setting): { text: string | null; deprecated: boolean } {
  const { key } = setting;
  if (key === "permissions.defaultMode") {
    const mode = typeof setting.value === "string" ? MODE_MEANING[setting.value] : undefined;
    return { text: mode ? `${MODE_SCOPE} In this mode ${mode}.` : MODE_SCOPE, deprecated: false };
  }
  if (HINT[key]) return { text: HINT[key], deprecated: false };
  if (/^(env|hooks|enabledPlugins)\./.test(key)) return { text: null, deprecated: false };
  const text = setting.description;
  const lead = text ? /^DEPRECATED\b[.:]?\s*/i.exec(text) : null;
  if (!text || !lead) return { text, deprecated: false };
  return { text: text.slice(lead[0].length) || null, deprecated: true };
}

/** A list setting's items in force: those Claude Code doesn't ignore. */
export const inForce = (setting: Setting) => setting.entries.filter((e) => e.ignored === null);

/**
 * The summary on top: the model, the permission rules every session follows,
 * and the mode `claude` in a terminal starts in (dev-hub sessions pick their
 * own).
 */
export type Summary = {
  model: { text: string; from: Scope | null };
  rules: string;
  terminalMode: { name: string; from: Scope | null };
};

const RULE_WORDS = { allow: "run without asking", ask: "always ask", deny: "refused" } as const;

export function summarize(settings: Setting[]): Summary {
  const byKey = new Map(settings.map((s) => [s.key, s]));
  const model = byKey.get("model");
  const mode = byKey.get("permissions.defaultMode");
  const modeValue = typeof mode?.value === "string" ? mode.value : "default";
  const rules = (["allow", "ask", "deny"] as const).flatMap((kind) => {
    const s = byKey.get(`permissions.${kind}`);
    const n = s?.kind === "list" ? inForce(s).length : 0;
    return n > 0 ? [`${n} ${kind} (${RULE_WORDS[kind]})`] : [];
  });
  return {
    model: model
      ? { text: formatValue(model.value), from: model.from?.scope ?? null }
      : { text: "Claude Code's default model", from: null },
    rules:
      rules.length > 0
        ? `Permission rules for every session: ${rules.join(", ")}.`
        : "No permission rules: each tool use follows the session's permission mode.",
    terminalMode: { name: MODE_NAME[modeValue] ?? modeValue, from: mode?.from?.scope ?? null },
  };
}

/** The files' order, highest first, as one sentence. */
export const PRECEDENCE = `Where two files set the same value, the higher one wins: ${(
  ["managed", "local", "project", "user"] as const
)
  .map((s) => SCOPE_LABEL[s])
  .join(", then ")}.`;
