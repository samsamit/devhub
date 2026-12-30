// dev-hub's own / commands in a session's composer (T-106). /mcp opens the MCP
// servers settings (docs/specs/mcp-servers.md 4) instead of going to Claude
// Code, whose /mcp is an interactive screen a chat can't show. It runs only at
// the message's start, like Claude Code's commands; what follows it stays in
// the composer, so nothing typed is lost.

import { openSettings, projectSettingsItem, SETTINGS_PROJECT_SETTINGS } from "@dev-hub/core/client";
import type { CommandOption } from "./composer.ts";
import { listReady, projectNamesStore } from "./data.ts";
import { MCP_PART, MCP_SETTINGS } from "./McpServers.tsx";

const MCP_COMMAND: CommandOption = {
  name: "mcp",
  description: "Open the MCP servers settings",
  argumentHint: "",
  builtin: true,
  skill: false,
};

const MCP = /^\s*\/mcp(?:\s+|$)/;

/** The / menu's list with dev-hub's own commands first, in place of Claude Code's of that name. */
export const withHubCommands = (commands: readonly CommandOption[]): CommandOption[] => [
  MCP_COMMAND,
  ...commands.filter((c) => c.name !== MCP_COMMAND.name),
];

/**
 * Runs `text` when it starts with one of dev-hub's own commands and returns
 * what stays in the composer (the text after the command); null for any other
 * message. /mcp opens Project settings → MCP servers for `projectId`, or
 * Settings → MCP servers when the chat has no project dev-hub lists (the lead's
 * hidden folder).
 */
export function runHubCommand(text: string, projectId: string | null): string | null {
  const command = MCP.exec(text);
  if (!command) return null;
  const unlisted =
    !projectId || (listReady() && !projectNamesStore.getState().items.has(projectId));
  if (unlisted) openSettings(MCP_SETTINGS);
  else openSettings(SETTINGS_PROJECT_SETTINGS, projectSettingsItem(projectId, MCP_PART));
  return text.slice(command[0].length);
}
