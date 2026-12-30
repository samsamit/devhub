// `devhub mcp`: a stdio MCP server that offers dev-hub's verbs as tools (P4)
// by proxying to the running dev-hub's HTTP API. Agents never approve (D17):
// approve verbs and `agents: false` ones are never listed, and the server refuses them.
//
// Add it to Claude Code: claude mcp add devhub -- node /path/to/dev-hub/cli/main.ts mcp

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import type { VerbInfo } from "@dev-hub/core/server";
import type { HubClient } from "./client.ts";

/** `sessions.list` → `sessions_list`: MCP clients don't all accept dots in tool names. */
export const toolName = (verb: string) => verb.replace(/\./g, "_");

/** The verbs an agent may get as tools: everything but approve and `agents: false` verbs. */
export const agentVerbs = (verbs: readonly VerbInfo[]) => verbs.filter((v) => v.agents);

export function verbTool(verb: VerbInfo): Tool {
  const { $schema: _, ...schema } = verb.input as Record<string, unknown>;
  return {
    name: toolName(verb.name),
    description: verb.description,
    inputSchema: { type: "object", ...schema } as Tool["inputSchema"],
    annotations: { readOnlyHint: verb.risk === "read" },
  };
}

const text = (value: unknown, isError = false): CallToolResult => ({
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }],
  ...(isError ? { isError: true } : {}),
});

export function createMcpServer(client: HubClient): Server {
  const server = new Server(
    { name: "devhub", version: "0.1.0" },
    {
      capabilities: { tools: {} },
      instructions:
        "dev-hub's verbs as tools: projects, Claude Code sessions and the dev-hub window. " +
        "hub_openView shows a view (e.g. kind session, params {id}) to the user in dev-hub. " +
        "Answering permission prompts is left to the user and is not offered here.",
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    // Read fresh on each request, as features can be switched while dev-hub runs; a client
    // that keeps the list from connect sees a switched-off tool answer "no dev-hub tool".
    tools: agentVerbs(await client.verbs()).map(verbTool),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const verb = agentVerbs(await client.verbs()).find(
      (v) => toolName(v.name) === request.params.name,
    );
    if (!verb) return text(`no dev-hub tool "${request.params.name}"`, true);
    // As an agent, as every call without a paired browser's token: the server refuses
    // approve verbs too, and verbs may refuse more.
    // An agent reads the verb's short reply, where it has one.
    const result = await client.call(verb.name, request.params.arguments ?? {}, {
      reply: "agent",
    });
    return result.ok ? text(result.output) : text(result.error, true);
  });

  return server;
}

/** Serves on stdin/stdout until the client goes away. */
export async function serveMcp(client: HubClient): Promise<void> {
  const server = createMcpServer(client);
  const closed = new Promise<void>((resolve) => (server.onclose = resolve));
  await server.connect(new StdioServerTransport());
  // The client closing our stdin is the end of the conversation.
  process.stdin.once("end", () => void server.close());
  await closed;
}
