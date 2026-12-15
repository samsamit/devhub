import { expect, it } from "vite-plus/test";
import type { AgentTools } from "../agent-tools.ts";
import { applyAgentTools } from "./agent-tools.ts";
import { emptyState } from "./store.ts";

const item = (agent: string, on: boolean): AgentTools => ({
  agent,
  defaults: "all",
  writes: [],
  features: [{ feature: "notes", read: null, write: on }],
});

it("replaces only the changed agent's item, keeping the others' identity", () => {
  const lead = item("lead", true);
  const role = item("lib:x", true);
  let state = applyAgentTools(emptyState, { type: "hub.agentToolsChanged", agent: lead });
  state = applyAgentTools(state, { type: "hub.agentToolsChanged", agent: role });
  const off = item("lead", false);
  const next = applyAgentTools(state, { type: "hub.agentToolsChanged", agent: off });
  expect(next.items.get("lead")).toBe(off);
  expect(next.items.get("lib:x")).toBe(role);
  expect(next.ids).toEqual(["lead", "lib:x"]);
  expect(applyAgentTools(next, { type: "hub.features", features: [] })).toBe(next);
});
