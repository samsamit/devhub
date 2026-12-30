// The ticket fields workspaces provides (workspaces.md 5, provided-fields.md):
// a ticket's workspace folder and branch, read-only, on every project's tickets
// while workspaces runs, written with tickets.provide from workspaces' own
// context (its `start` hook and `on` handlers). workspaces never imports tickets.

import type { Contribution, VerbContext } from "@dev-hub/core";
import { BRANCH_FIELD, PATH_FIELD, type Workspace } from "./contract.ts";
import { storeOf } from "./workspaces.ts";

const APP_PART = { name: "workspaces.app", label: "Workspace app", type: "drawn" };

export const contributions: Contribution[] = [
  {
    feature: "tickets",
    customisation: "structure",
    records: {
      fields: [
        { name: PATH_FIELD, label: "Workspace", type: "text", options: "" },
        { name: BRANCH_FIELD, label: "Branch", type: "text", options: "" },
      ],
    },
  },
  // A custom workspace's app (workspace-app.md 4): a part for cards and rows, at the card's end
  // by default; nothing shows while the app is stopped or the command reports none.
  {
    feature: "tickets",
    customisation: "card",
    parts: [APP_PART],
    defaults: { rows: [{ part: APP_PART.name, element: "chip" }] },
  },
  { feature: "tickets", customisation: "row", parts: [APP_PART] },
  // The ticket page shows them once the ticket has a workspace; a project's saved page wins.
  {
    feature: "tickets",
    customisation: "page",
    defaults: {
      sections: [PATH_FIELD, BRANCH_FIELD].map((f) => ({
        part: `field.${f}`,
        when: [{ on: `field.${f}`, empty: false }],
      })),
    },
  },
];

const valuesOf = (w: Pick<Workspace, "path" | "branch"> | null) => ({
  [PATH_FIELD]: w?.path ?? null,
  [BRANCH_FIELD]: w?.branch ?? null,
});

/** Writes tickets' values for some of a project's tickets; a failure is logged, never thrown. */
async function provide(
  ctx: VerbContext,
  projectId: string,
  tickets: { ticketId: string; values: Record<string, string | null> }[],
): Promise<void> {
  if (!ctx.call || !ctx.verb?.("tickets.provide") || tickets.length === 0) return;
  for (let i = 0; i < tickets.length; i += 100) {
    try {
      await ctx.call("tickets.provide", { projectId, tickets: tickets.slice(i, i + 100) });
    } catch (error) {
      console.error(`dev-hub: workspaces couldn't write its ticket fields in ${projectId}`, error);
    }
  }
}

export const provideOne = (ctx: VerbContext, w: Workspace) =>
  provide(ctx, w.projectId, [{ ticketId: w.ticketId, values: valuesOf(w) }]);

export const clearOne = (ctx: VerbContext, projectId: string, ticketId: string) =>
  provide(ctx, projectId, [{ ticketId, values: valuesOf(null) }]);

/** Every stored workspace's values, once at start: those left from before are put right. */
export async function provideAll(ctx: VerbContext): Promise<void> {
  const byProject = new Map<string, Workspace[]>();
  for (const w of storeOf(ctx).list()) {
    byProject.set(w.projectId, [...(byProject.get(w.projectId) ?? []), w]);
  }
  for (const [projectId, all] of byProject) {
    await provide(
      ctx,
      projectId,
      all.map((w) => ({ ticketId: w.ticketId, values: valuesOf(w) })),
    );
  }
}
