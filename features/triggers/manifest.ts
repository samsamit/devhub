// Triggers (D28, docs/specs/triggers.md): rules the person writes. When an item
// (a ticket) comes to match some conditions, and has matched for a set time,
// dev-hub does actions on it: stops its sessions, comments, tells the person or
// the lead. A trigger acts with the person's rights, so it runs only while it is
// what the person approved (ADR 0014). `createTriggersFeature` takes the clock in tests.

import { defineFeature, type Clock } from "@dev-hub/core";
import { createEngine } from "./engine.ts";
import { migrations } from "./store.ts";
import { catalogue } from "./verbs/catalogue.ts";
import { setCommand } from "./verbs/command.ts";
import { create } from "./verbs/create.ts";
import { dismiss, remove } from "./verbs/delete.ts";
import { get, list, runs } from "./verbs/read.ts";
import { test } from "./verbs/test.ts";
import { setOn, update } from "./verbs/update.ts";

export function createTriggersFeature(options: { clock?: Clock } = {}) {
  const engine = createEngine(options.clock);
  const feature = defineFeature({
    name: "triggers",
    description:
      "Triggers: rules that act on items (tickets, top-level sessions, pull requests, workspaces) by themselves. A trigger is a name, a project (or " +
      "all projects, the user's choice), conditions over an item's subjects (as the board's " +
      "filters: a ticket's state, category, field values, whether its sessions need the " +
      "user or failed, and what its state and category were before), a held-for time and " +
      "actions. When a ticket has matched its conditions for the held-for time, dev-hub does " +
      "the actions, once each time it starts matching: tell the user (Needs you), tell the " +
      "lead in its next wake, comment on the ticket as 'Trigger: <name>', or stop the ticket's " +
      "sessions or archive them (never mid-turn, never the lead's or a room's), move the ticket to a state, " +
      "or start a session with a prompt (default or plan mode; a looser mode is the user's alone), or, " +
      "on a workspace, remove it (the user's own action: only merged worktrees by default, the branch stays), or run the user's own pinned script with the item on its standard input (the user's own action; the user sets the command with triggers.setCommand). Read triggers.catalogue first, " +
      "then create one with triggers.create: it starts off. A trigger acts with the user's " +
      "rights, so only the user switches it on (triggers.setOn, with the hash they were " +
      "shown), and it runs only while it is exactly what they approved and what its " +
      "conditions mean in the project is unchanged (an agent's hub.customise of the " +
      "project's states pauses it); an agent edits only a trigger that is off. Try one " +
      "with triggers.test, see what it did with triggers.runs. Loops are cut at 3 steps, a " +
      "busy hour is paced (20 runs per trigger, 100 actions in all), and nothing is replayed " +
      "after dev-hub was stopped. Deleting (triggers.delete) is the user's.",
    summary:
      "Rules that act on tickets and sessions by themselves: stop or archive sessions, start one, move a ticket, comment, tell you.",
    requires: ["projects", "sessions", "tickets"],
    verbs: [
      catalogue,
      list,
      get,
      runs,
      test(engine),
      create(engine),
      update(engine),
      setOn(engine),
      setCommand(engine),
      dismiss,
      remove(engine),
    ],
    migrations,
    start: (ctx) => engine.start(ctx),
    stop: () => engine.stop(),
    on: engine.on,
  });
  // The engine rides along for tests, which wait for its queue; nothing else reads it.
  return Object.assign(feature, { engine });
}

export default createTriggersFeature();
