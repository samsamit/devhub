// Setting proposals (T-58, docs/specs/setting-proposals.md, ADR 0016): an
// agent proposes a change to a setting only the person may make, and the
// person's approval makes exactly those calls as the person. A verb is
// proposable when it declares `proposable` (core); this feature names none.

import { defineFeature } from "@dev-hub/core";
import { migrations } from "./store.ts";
import { expireDue, type SettingsRuntime } from "./proposals.ts";
import { approve, decline } from "./verbs/decide.ts";
import { proposable, proposal, proposals } from "./verbs/list.ts";
import { propose, revise, withdraw } from "./verbs/propose.ts";

/** How often waiting proposals are checked for expiry. */
const SWEEP_MS = 10 * 60 * 1000;

export function createSettingsFeature(options: { now?: () => number; sweep?: boolean } = {}) {
  const rt: SettingsRuntime = { now: options.now ?? Date.now, applying: new Set() };
  let timer: ReturnType<typeof setInterval> | undefined;
  return defineFeature({
    name: "settings",
    description:
      "Setting proposals: some settings are the person's alone (a project's workspace " +
      "command, a schedule's looser permission mode, an agent's tool switches, the start " +
      "mode, which projects the lead sees). When one should change, propose it with " +
      "settings.propose: the calls of proposable verbs (settings.proposable lists them " +
      "with their inputs) and your reason. The person sees each value now and as proposed " +
      "and approves, edits or declines; their approval makes exactly those calls as them, " +
      "and you hear the outcome as a message. Agents never approve. Follow proposals with " +
      "settings.proposals; revise or withdraw your own while they wait.",
    summary: "Agents propose changes to your settings; you approve them with one click.",
    verbs: [
      proposable,
      propose(rt),
      revise(rt),
      withdraw(rt),
      proposals(rt),
      proposal(rt),
      approve(rt),
      decline(rt),
    ],
    migrations,
    start: async (ctx) => {
      rt.home = ctx;
      const sweep = () => {
        try {
          expireDue(rt, ctx);
        } catch (error) {
          console.error("dev-hub: settings couldn't expire proposals", error);
        }
      };
      sweep();
      if (options.sweep === false) return;
      timer = setInterval(sweep, SWEEP_MS);
      timer.unref?.();
    },
    stop: () => {
      if (timer) clearInterval(timer);
      timer = undefined;
      rt.home = undefined;
    },
  });
}

export default createSettingsFeature();
