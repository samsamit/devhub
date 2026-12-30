// The MCP verbs of sessions (docs/specs/mcp-servers.md 3): the list of the MCP
// servers Claude Code sees, per project or user-wide, switching one for a
// project and connecting one again.

import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import type { HostOf } from "../host.ts";
import { SCOPES, SERVER_NAME } from "./config.ts";
import { McpList } from "./rows.ts";
import { mcpOf } from "./service.ts";

const providerId = z
  .string()
  .min(1)
  .optional()
  .describe(
    "The provider whose config folder is read (sessions.providers); default: the default one.",
  );
const project = z.string().min(1).describe("The project (an id from projects.list).");
const maybeProject = project
  .optional()
  .describe("The project; left out, the user-wide list (the user's own servers, no project's).");

export const mcpServers = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.mcpServers",
    // User-wide servers (the user's own ~/.claude) reach past any one project.
    scope: { project: "projectId", beyond: (input) => !input.projectId },
    risk: "read",
    description:
      "Lists the MCP servers Claude Code sees for a project (or user-wide, with no project): " +
      "each one's name, where it comes from (user, project, local, plugin, claudeai, managed), " +
      "status (connected, failed, needs-auth, pending, disabled), a short error, how it is " +
      "reached, its command name or address origin, tool count, and whether it can be removed " +
      "or signed in to. Each row also tells a sign-in under way (`flow`). Never its arguments, environment, headers or address details. Reads " +
      "dev-hub's cache; the person's refresh (or no cache yet) asks Claude Code again, which " +
      "starts the servers. From an agent it answers from the cache alone: `servers` is null " +
      "when nobody has opened the list yet. Turning a server off is per project " +
      "(sessions.mcpSetEnabled, the user's alone).",
    input: z.object({
      providerId,
      projectId: maybeProject,
      refresh: z
        .boolean()
        .optional()
        .describe("Ask Claude Code again instead of using the cache (the person's call only)."),
    }),
    output: z.object({
      checkedAt: McpList.shape.checkedAt
        .nullable()
        .describe("When it was last read; null with no cache."),
      signInAvailable: McpList.shape.signInAvailable
        .nullable()
        .describe("Whether dev-hub can sign in to a server here; null with no cache."),
      servers: McpList.shape.servers
        .nullable()
        .describe("The servers; null when an agent asks and there is no cache."),
    }),
    run: async ({ providerId, projectId, refresh }, ctx) => {
      const list = await mcpOf(hostOf(ctx).mcp).list(
        providerId,
        projectId ?? null,
        refresh ?? false,
        ctx.caller === "agent",
      );
      return {
        checkedAt: list?.checkedAt ?? null,
        servers: list?.servers ?? null,
        signInAvailable: list?.signInAvailable ?? null,
      };
    },
  });

export const mcpSetEnabled = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.mcpSetEnabled",
    scope: { project: "projectId" },
    risk: "approve",
    agents: false,
    description:
      "Switches an MCP server on or off for one project, as Claude Code keeps it (per project, " +
      "user-scope servers too; there is no user-wide switch). Saved in the provider's Claude " +
      "config folder, so it holds for new sessions; running sessions in the project pick it up " +
      "at once, except those that run on dev-hub's tools alone (profile sessions). Turning a " +
      "server on lets agents use its tools, so it is the user's alone. Returns the list as it " +
      "is now.",
    input: z.object({
      providerId,
      projectId: project,
      server: z.string().min(1).describe("The server's name, from sessions.mcpServers."),
      enabled: z.boolean().describe("true: on; false: off."),
    }),
    output: McpList,
    run: async ({ providerId, projectId, server, enabled }, ctx) =>
      await mcpOf(hostOf(ctx).mcp).setEnabled(providerId, projectId, server, enabled),
  });

export const mcpReconnect = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.mcpReconnect",
    scope: { project: "projectId", beyond: (input) => !input.projectId },
    risk: "write",
    agents: false,
    description:
      "Connects an MCP server again (a failed one, or one that needed a sign-in), in the " +
      "running sessions of the project or, with no project, of every project, then reads the " +
      "list afresh. Refused for a server that is switched off. Returns the list as it is now.",
    input: z.object({
      providerId,
      projectId: maybeProject,
      server: z.string().min(1).describe("The server's name, from sessions.mcpServers."),
    }),
    output: McpList,
    run: async ({ providerId, projectId, server }, ctx) =>
      await mcpOf(hostOf(ctx).mcp).reconnect(providerId, projectId ?? null, server),
  });

const signScope = {
  project: "projectId",
  beyond: (input: { projectId?: string }) => !input.projectId,
};

export const mcpSignIn = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.mcpSignIn",
    scope: signScope,
    risk: "write",
    agents: false,
    description:
      "Starts the sign-in to a remote (http or sse) MCP server that needs one, the user's alone. " +
      "Returns the address the user opens in a browser (`authUrl`) and the sign-in's id; dev-hub " +
      "then waits up to 10 minutes for the server to connect and shows the state in the " +
      "server's row (`flow`), reconnecting the running sessions that still see it down. " +
      "`done: true` with no address: it needed nothing from the user. Refused for a stdio " +
      "server and for a claude.ai connector (those sign in in claude.ai). A second sign-in " +
      "for the same server replaces the first.",
    input: z.object({
      providerId,
      projectId: maybeProject,
      server: z.string().min(1).describe("The server's name, from sessions.mcpServers."),
    }),
    output: z.object({
      flowId: z.string().describe("The sign-in's id."),
      authUrl: z.string().nullable().describe("The page to open in a browser; null when done."),
      done: z.boolean().describe("The server is connected already."),
    }),
    run: async ({ providerId, projectId, server }, ctx) =>
      await mcpOf(hostOf(ctx).mcp).signIn(providerId, projectId ?? null, server),
  });

export const mcpSignInCallback = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.mcpSignInCallback",
    scope: "free",
    risk: "write",
    agents: false,
    secret: ["url"],
    description:
      "Gives a waiting sign-in the address the browser landed on, for a browser on another " +
      "machine than dev-hub's (the address carries the sign-in's code, so it is a secret and " +
      "the user's alone). The server then connects and the row says so.",
    input: z.object({
      flowId: z.string().min(1).describe("The sign-in's id, from sessions.mcpSignIn."),
      url: z.string().min(1).describe("The address the browser landed on after signing in."),
    }),
    output: z.object({ ok: z.boolean().describe("Claude Code took the address.") }),
    run: async ({ flowId, url }, ctx) => {
      await mcpOf(hostOf(ctx).mcp).signInCallback(flowId, url);
      return { ok: true };
    },
  });

export const mcpSignInCancel = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.mcpSignInCancel",
    scope: "free",
    risk: "write",
    agents: false,
    description:
      "Gives up a sign-in that waits for the user (the user's alone): dev-hub stops waiting " +
      "and closes the check it held open. Nothing happens for an id that has ended.",
    input: z.object({ flowId: z.string().min(1).describe("The sign-in's id.") }),
    output: z.object({ ok: z.boolean().describe("Always true.") }),
    run: async ({ flowId }, ctx) => {
      mcpOf(hostOf(ctx).mcp).signInCancel(flowId);
      return { ok: true };
    },
  });

export const mcpSignOut = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.mcpSignOut",
    scope: signScope,
    risk: "write",
    agents: false,
    description:
      "Signs out of a remote (http or sse) MCP server (the user's alone): Claude Code forgets " +
      "its saved sign-in, so the server needs one again. Returns the list as it is now.",
    input: z.object({
      providerId,
      projectId: maybeProject,
      server: z.string().min(1).describe("The server's name, from sessions.mcpServers."),
    }),
    output: McpList,
    run: async ({ providerId, projectId, server }, ctx) =>
      await mcpOf(hostOf(ctx).mcp).signOut(providerId, projectId ?? null, server),
  });

const scope = z
  .enum(SCOPES)
  .describe(
    "Where the server is kept: user (every project), project (the repo's .mcp.json, shared " +
      "through git) or local (only you, in one project). Project and local need a project.",
  );
const name = z
  .string()
  .regex(SERVER_NAME, "letters, digits, _ and -, up to 64, not starting with -")
  .describe("The server's name: letters, digits, _ and -, up to 64, not starting with -.");

export const mcpAdd = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.mcpAdd",
    scope: signScope,
    risk: "approve",
    agents: false,
    secret: ["config"],
    description:
      "Adds an MCP server through `claude mcp add-json` (the user's alone: a server runs " +
      "programs or reaches the network for every session). `config` is the server's JSON, " +
      'one string: {"command","args"?,"env"?} for a stdio server, or {"type":"http"|"sse",' +
      '"url","headers"?}; it can hold keys and is a secret, sent to Claude Code on standard ' +
      "input only. The new server reaches new sessions, not running ones. Fails with a fixed " +
      "message (a name already in that scope is the usual reason). Returns the list afresh.",
    input: z.object({
      providerId,
      projectId: maybeProject,
      scope,
      name,
      config: z.string().min(2).describe("The server's JSON, as one string."),
    }),
    output: McpList,
    run: async ({ providerId, projectId, scope, name, config }, ctx) =>
      await mcpOf(hostOf(ctx).mcp).add(providerId, projectId ?? null, scope, name, config),
  });

export const mcpRemove = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.mcpRemove",
    scope: signScope,
    risk: "approve",
    agents: false,
    description:
      "Removes a user, project or local MCP server through `claude mcp remove` (the user's " +
      "alone); a plugin's, claude.ai's or a managed one can't be removed here. Running " +
      "sessions keep the server until they restart. Returns the list afresh.",
    input: z.object({ providerId, projectId: maybeProject, scope, name }),
    output: McpList,
    run: async ({ providerId, projectId, scope, name }, ctx) =>
      await mcpOf(hostOf(ctx).mcp).remove(providerId, projectId ?? null, scope, name),
  });
