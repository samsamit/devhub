// An agent's make-up page in the browser ("what is this agent"): the shell
// owns the view; a feature opens it for its own agent with `openAgentMakeup`
// and never builds one of its own.

import type { PaneId, ViewRef } from "./feature-ui.ts";
import { openView } from "./layout.ts";

/** The shell's view kind for one agent's make-up; its `agent` param is the agent's key. */
export const AGENT_MAKEUP_VIEW = "hub.agent";

export const agentMakeupView = (agent: string): ViewRef => ({
  kind: AGENT_MAKEUP_VIEW,
  params: { agent },
});

/** Shows what an agent is made of (`hub.agentMakeup`), read-only, in a pane. */
export function openAgentMakeup(agent: string, pane: PaneId = "center"): void {
  openView(agentMakeupView(agent), pane);
}
