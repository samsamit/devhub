// triggers.test (spec 13): a dry run of a stored or draft trigger: which items
// match now, how long each has matched, when each is due and what each action
// would do. It reads through the same verbs as the engine and changes nothing.

import { commandLineText, type TryResult, type VerbContext } from "@dev-hub/core";
import { planOf, removalPlan, valuesFor } from "./actions.ts";
import type { Action, CommandState } from "./contract.ts";
import {
  itemsOf,
  projectEnv,
  projectsOf,
  readProject,
  subjectsOf,
  valuesOfItem,
  type Item,
} from "./env.ts";
import { advance, matches, matchedSinceOf, type SessionLite, type Who } from "./facts.ts";
import { fill } from "./placeholders.ts";
import { createStore, type Stored } from "./store.ts";
import { commandStates } from "./verbs/command.ts";

export type Candidate = {
  itemId: string;
  projectId: string;
  label: string;
  matchedSince: string;
  matchedForMin: number;
  dueAt: string;
  due: boolean;
  wouldDo: string[];
};

const LISTED = 50;
const SHOWN = 10;

function would(
  a: Action,
  t: Pick<Stored, "name" | "actions">,
  item: Item,
  projectName: string,
  sessions: readonly SessionLite[],
  who: Who | undefined,
  pins: ReadonlyMap<string, CommandState>,
): string {
  const values = valuesFor({ trigger: t as Stored, item, projectName });
  switch (a.type) {
    case "notify":
      return `Tell you: ${fill(a.text, values, 1_500)}`;
    case "reportToLead":
      return `Tell the lead: ${fill(a.text, values, 1_500)}`;
    case "comment":
      return `Comment as "Trigger: ${t.name}": ${fill(a.text, values, 1_500)}`;
    case "startSession":
      return (
        (a.as === "room"
          ? "Start a room on the ticket, its members in your start mode: "
          : `Start a session in ${a.permissionMode} mode${a.bindTicket ? " on the ticket" : ""}: `) +
        fill(a.prompt, values, 300)
      );
    case "moveTicket":
      return item.ticket
        ? item.ticket.state === a.state
          ? `Leave ${item.ticket.key} (already in ${a.state})`
          : `Move ${item.ticket.key} from ${item.ticket.state} to ${a.state}`
        : "Nothing to move: the item has no ticket";
    case "removeWorkspace": {
      const w = item.workspace;
      if (!w) return "Nothing to remove: the item has no workspace";
      const why = removalPlan(w, a);
      if (why) return `Would skip it: ${why}`;
      if (w.changes) {
        return (
          `Would ask you first: ${w.changes} file${w.changes === 1 ? " has" : "s have"} ` +
          "uncommitted changes (Remove anyway or Keep in Needs you)"
        );
      }
      return (
        `Remove ${w.kind === "worktree" ? "worktree" : "workspace"} ${w.path}` +
        ` (${w.branch ? `branch ${w.branch} stays; ` : ""}ignored files in it, such as .env, go too)`
      );
    }
    case "script": {
      const c = pins.get(a.id);
      if (c?.state === "pinned") {
        return `Run ${commandLineText(c.command!, c.args)} with the item as JSON on its standard input (at most ${a.timeoutSec} s)`;
      }
      return c?.state === "changed"
        ? `Would not run: the pinned command no longer matches (${c.reason})`
        : "Would not run: no command is set";
    }
    case "stopSessions":
    case "archiveSessions": {
      if (!who) return "Can't tell the lead's and rooms' sessions apart now";
      const plan = planOf(item, sessions, who, a);
      const stop = plan.act.filter((x) => x.stop).length;
      const plural = (n: number) => `${n} session${n === 1 ? "" : "s"}`;
      return (
        (a.type === "archiveSessions"
          ? `Stop ${plural(stop)} and archive ${plan.act.length}`
          : `Stop ${plural(stop)}`) +
        (plan.midTurn.length > 0 ? `, ${plan.midTurn.length} mid-turn tried again later` : "") +
        (plan.waiting.length > 0 ? `, ${plan.waiting.length} waiting for you left alone` : "")
      );
    }
  }
}

const minutes = (ms: number) => Math.max(0, Math.floor(ms / 60_000));
const span = (min: number) =>
  min >= 1440
    ? `${Math.floor(min / 1440)} d`
    : min >= 60
      ? `${Math.floor(min / 60)} h`
      : `${min} min`;

/** The items that match the trigger's conditions now, read from their snapshots as `advance` would leave them. */
export async function dryRun(
  ctx: VerbContext,
  t: Pick<Stored, "projectId" | "kind" | "name" | "conditions" | "heldForMin" | "actions"> & {
    commands?: Stored["commands"];
  },
  now: number,
): Promise<{ items: Candidate[]; total: number; result: TryResult }> {
  const store = createStore(ctx.db);
  const projects = t.projectId
    ? [
        {
          id: t.projectId,
          name: (await projectsOf(ctx)).find((p) => p.id === t.projectId)?.name ?? t.projectId,
        },
      ]
    : await projectsOf(ctx);
  const pins = new Map((await commandStates(t, await projectsOf(ctx))).map((c) => [c.actionId, c]));
  const found: Candidate[] = [];
  for (const project of projects) {
    const data = await readProject(ctx, project.id, [t.kind]);
    const env = await projectEnv(ctx, project.id);
    for (const item of itemsOf(t.kind, project.id, data)) {
      const facts = advance(store.seen(t.kind, item.id)?.facts, valuesOfItem(item, data, env), now);
      if (!matches(t.conditions, subjectsOf(t.kind, env), facts)) continue;
      const since = matchedSinceOf(t.conditions, facts) ?? now;
      const dueAt = since + t.heldForMin * 60_000;
      found.push({
        itemId: item.id,
        projectId: project.id,
        label: item.label,
        matchedSince: new Date(since).toISOString(),
        matchedForMin: minutes(now - since),
        dueAt: new Date(Math.max(dueAt, now)).toISOString(),
        due: dueAt <= now,
        wouldDo: t.actions.map((a) =>
          would(a, t, item, project.name, data.sessions, data.who, pins),
        ),
      });
    }
  }
  const items = found.slice(0, LISTED);
  const due = found.filter((c) => c.due).length;
  return {
    items,
    total: found.length,
    result: {
      summary:
        found.length === 0
          ? "No item matches now"
          : `${found.length} item${found.length === 1 ? " matches" : "s match"} now; ${due} due at once (paced by the limits)`,
      readAt: new Date(now).toISOString(),
      preview: items.slice(0, SHOWN).map((c) => ({
        title: c.label,
        rows: [
          { label: "Matched for", value: span(c.matchedForMin) },
          {
            label: "Due",
            value: c.due ? "at once" : `in ${span(minutes(Date.parse(c.dueAt) - now))}`,
          },
          ...c.wouldDo.map((w, i) => ({ label: `Action ${i + 1}`, value: w.slice(0, 2_000) })),
        ],
      })),
      ...(found.length > SHOWN
        ? {
            problems: [
              {
                message: `${found.length - SHOWN} more match and are not shown`,
                tone: "info" as const,
              },
            ],
          }
        : {}),
    },
  };
}
