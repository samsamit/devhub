// Agents' tool switches in the browser (D13): one store item per agent,
// filled by `hub.agentTools` on first use and kept live by
// `hub.agentToolsChanged`, so the editor subscribes to the agent it shows.
// A feature switched on or off changes what an agent can be given, so the
// items held are read again on `hub.features` and on reconnect.

import { useCallback, useSyncExternalStore } from "react";
import type { AgentTools, AgentToolsEvent } from "../agent-tools.ts";
import type { HubEvent } from "../events.ts";
import { callVerb } from "./call-verb.ts";
import { listenToHub } from "./shared-events.ts";
import { createItemStore, upsert, type ItemState, type ItemStore } from "./store.ts";

/** Applies `hub.agentToolsChanged`: the item it carries replaces the agent's. */
export function applyAgentTools(
  state: ItemState<AgentTools>,
  event: HubEvent,
): ItemState<AgentTools> {
  if (event.type !== "hub.agentToolsChanged") return state;
  const { agent } = event as AgentToolsEvent;
  return upsert(state, agent.agent, agent);
}

export const agentToolsStore: ItemStore<AgentTools> = createItemStore({ apply: applyAgentTools });

const store = agentToolsStore;
let users = 0;
let stopListening: (() => void) | undefined;

/** Reads one agent's item into the store; on a failure the store keeps what it held. */
export async function loadAgentTools(agent: string): Promise<AgentTools> {
  const out = await callVerb<{ agent: AgentTools }>("hub.agentTools", { agent });
  store.dispatch({ type: "hub.agentToolsChanged", agent: out.agent });
  store.flush();
  return out.agent;
}

const reloadAll = () => {
  for (const key of store.getState().ids) loadAgentTools(key).catch(() => {});
};

function use(): () => void {
  if (users++ === 0) {
    stopListening = listenToHub({
      onEvent: (event) => {
        if (event.type === "hub.agentToolsChanged") store.dispatch(event);
        else if (event.type === "hub.features") reloadAll();
      },
      onReconnect: reloadAll,
    });
  }
  return () => {
    if (--users === 0) stopListening?.();
  };
}

/** One agent's switches, live: undefined until `loadAgentTools` has read them. */
export function useAgentTools(agent: string): AgentTools | undefined {
  const subscribe = useCallback(
    (listener: () => void) => {
      const stop = use();
      const off = store.subscribeItem(agent, listener);
      return () => {
        off();
        stop();
      };
    },
    [agent],
  );
  const read = () => store.getState().items.get(agent);
  return useSyncExternalStore(subscribe, read, read);
}
