// The MCP lists' store change and the provider picker's rule.

import { emptyState } from "@dev-hub/core/client";
import { expect, it } from "vite-plus/test";
import type { ProviderSummary } from "../providers.ts";
import { applyMcpEvent, buildConfig, listKey, pickerProviders, shownProvider } from "./mcp-view.ts";

const list = (servers: string[]) => ({
  checkedAt: "2026-12-18T10:00:00Z",
  servers: servers.map((name) => ({ name }) as never),
});

it("keeps each provider's and place's list apart and replaces one on its event", () => {
  let state = applyMcpEvent(emptyState, {
    type: "sessions.mcpListed",
    providerId: "own",
    projectId: null,
    list: list(["a"]),
  } as never);
  state = applyMcpEvent(state, {
    type: "sessions.mcpListed",
    providerId: "own",
    projectId: "p1",
    list: list(["b"]),
  } as never);
  const user = state.items.get(listKey("own", null));
  state = applyMcpEvent(state, {
    type: "sessions.mcpListed",
    providerId: "own",
    projectId: "p1",
    list: list(["c"]),
  } as never);
  expect(state.ids).toHaveLength(2);
  expect(state.items.get(listKey("own", "p1"))?.list.servers[0].name).toBe("c");
  expect(state.items.get(listKey("own", null))).toBe(user);
  expect(applyMcpEvent(state, { type: "other" })).toBe(state);
});

it("offers a picker only for two or more config folders, one provider each", () => {
  const p = (id: string, folder: string, def = false) =>
    ({ id, name: id, folder, default: def }) as ProviderSummary;
  expect(pickerProviders([p("a", "~/.claude", true), p("b", "~/.claude")])).toBeNull();
  const two = [p("a", "~/.claude", true), p("b", "~/.claude"), p("c", "~/.work")];
  expect(pickerProviders(two)?.map((x) => x.id)).toEqual(["a", "c"]);
  expect(shownProvider(two, "c")?.id).toBe("c");
  expect(shownProvider(two, "gone")?.id).toBe("a");
});

it("ignores a list read earlier than the one held", () => {
  const event = (checkedAt: string, name: string) =>
    ({
      type: "sessions.mcpListed",
      providerId: "own",
      projectId: null,
      list: { checkedAt, servers: [{ name }] },
    }) as never;
  let state = applyMcpEvent(emptyState, event("2026-12-18T10:00:05Z", "new"));
  state = applyMcpEvent(state, event("2026-12-18T10:00:01Z", "old"));
  expect(state.items.get(listKey("own", null))?.list.servers[0].name).toBe("new");
});

it("builds the server's JSON from the dialog's fields", () => {
  const base = { command: "", args: "", url: "", pairs: [] };
  expect(
    JSON.parse(
      buildConfig({
        ...base,
        transport: "stdio",
        command: " node ",
        args: "a\n\n b ",
        pairs: [
          { key: "K", value: "v" },
          { key: " ", value: "x" },
        ],
      }),
    ),
  ).toEqual({ command: "node", args: ["a", "b"], env: { K: "v" } });
  expect(
    JSON.parse(buildConfig({ ...base, transport: "sse", url: " https://x.example/s ", pairs: [] })),
  ).toEqual({ type: "sse", url: "https://x.example/s" });
});
