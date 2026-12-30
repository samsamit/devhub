// dev-hub's own / commands in a session's composer (T-106): /mcp opens the
// MCP servers settings instead of going to Claude Code.

import {
  emptyState,
  getSettings,
  projectSettingsItem,
  SETTINGS_PROJECT_SETTINGS,
  upsert,
} from "@dev-hub/core/client";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { CommandOption } from "./composer.ts";
import { projectNamesStore } from "./data.ts";
import { runHubCommand, withHubCommands } from "./hub-commands.ts";
import { MCP_PART, MCP_SETTINGS } from "./McpServers.tsx";

const list = vi.hoisted(() => ({ ready: true }));
vi.mock("./data.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listReady: () => list.ready,
}));

beforeEach(() => {
  list.ready = true;
  projectNamesStore.reset(upsert(emptyState, "p1", { id: "p1", name: "acme", path: "/w/acme" }));
});

const projectPage = {
  open: true,
  page: SETTINGS_PROJECT_SETTINGS,
  item: projectSettingsItem("p1", MCP_PART),
};

describe("withHubCommands", () => {
  it("offers /mcp first as dev-hub's own, in place of any /mcp Claude Code lists", () => {
    const compact: CommandOption = {
      name: "compact",
      description: "Compact the conversation",
      argumentHint: "",
      builtin: true,
      skill: false,
    };
    const claudes = { ...compact, name: "mcp", description: "Manage MCP servers" };
    const commands = withHubCommands([compact, claudes]);
    expect(commands.map((c) => c.name)).toEqual(["mcp", "compact"]);
    expect(commands[0]!.description).not.toBe(claudes.description);
  });
});

describe("runHubCommand", () => {
  it("opens the chat's project's MCP servers and leaves what followed /mcp", () => {
    expect(runHubCommand("  /mcp  ", "p1")).toBe("");
    expect(getSettings()).toEqual(projectPage);
    expect(runHubCommand("/mcp acme-tools", "p1")).toBe("acme-tools");
    expect(runHubCommand("/mcp\nmore lines", "p1")).toBe("more lines");
  });

  it("opens the user-wide page when the chat has no project dev-hub lists (the lead's)", () => {
    expect(runHubCommand("/mcp", "hidden-folder")).toBe("");
    expect(getSettings()).toMatchObject({ open: true, page: MCP_SETTINGS });
    runHubCommand("/mcp", "p1");
    expect(runHubCommand("/mcp", null)).toBe("");
    expect(getSettings()).toMatchObject({ open: true, page: MCP_SETTINGS });
  });

  it("opens the project's page while the project list still loads", () => {
    list.ready = false;
    projectNamesStore.reset(emptyState);
    runHubCommand("/mcp", "p1");
    expect(getSettings()).toEqual(projectPage);
  });

  it("leaves everything else to Claude Code", () => {
    for (const text of ["/mcpx", "/compact", "use /mcp", "mcp", ""]) {
      expect(runHubCommand(text, null)).toBeNull();
    }
  });
});
