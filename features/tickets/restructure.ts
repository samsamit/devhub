// A project's structure changed (`hub.customised`, spec 2.4): its tickets may
// read differently (a state no longer listed, a field hidden or back, the
// thread's count). Tickets sends only those whose read changed, comparing each
// ticket read with the structure it last published for the project and with
// the new one; past RESTRUCTURE_MAX it sends one `tickets.restructured`, on
// which the browser reloads that project's tickets once.

import type { CustomisationItem, DatabaseSync, VerbContext } from "@dev-hub/core";
import type { Ticket } from "./contract.ts";
import { createTicketsStore } from "./store.ts";
import { DEFAULT_STRUCTURE, structureOfItem, type Structure } from "./structure.ts";
import { call, emit, structureOf, upserted } from "./tickets.ts";

/** More changed tickets than this go as one `tickets.restructured`. */
export const RESTRUCTURE_MAX = 50;

/** Per database (one hub), the structure each project's tickets were last read with. */
const published = new WeakMap<DatabaseSync, Map<string, Structure>>();

function publishedIn(db: DatabaseSync): Map<string, Structure> {
  let known = published.get(db);
  if (!known) published.set(db, (known = new Map()));
  return known;
}

/**
 * At the feature's start: every project's structure in force. A project added
 * later has the default until its first change, which this module hears.
 */
export async function notePublished(ctx: VerbContext): Promise<void> {
  const { projects } = await call<{ projects: { id: string }[] }>(ctx, "projects.list", {
    includeHidden: true,
  });
  const known = publishedIn(ctx.db);
  for (const { id } of projects) known.set(id, await structureOf(ctx, id));
}

/** Whether a ticket reads the same: what a structure decides of it. */
function sameRead(a: Ticket, b: Ticket): boolean {
  if (a.category !== b.category || a.stateKnown !== b.stateKnown) return false;
  if (a.commentCount !== b.commentCount) return false;
  const keys = Object.keys(b.fields);
  return (
    keys.length === Object.keys(a.fields).length &&
    keys.every((k) => Object.hasOwn(a.fields, k) && a.fields[k] === b.fields[k])
  );
}

/** Sends what a structure change changed: the tickets that read differently, or one reload. */
export function structureChanged(ctx: VerbContext, item: CustomisationItem): void {
  if (item.feature !== "tickets" || item.name !== "structure") return;
  restructured(ctx, item.project, structureOfItem(item));
}

/**
 * A feature started or stopped (`hub.features`): the fields running features
 * provide (provided-fields.md 2) may have come or gone, with no
 * `hub.customised`, so every project's structure is read again.
 */
export async function featuresChanged(ctx: VerbContext): Promise<void> {
  const { projects } = await call<{ projects: { id: string }[] }>(ctx, "projects.list", {
    includeHidden: true,
  });
  const read = await Promise.all(
    projects.map(async ({ id }) => [id, await structureOf(ctx, id)] as const),
  );
  // Applied in one synchronous step, after every await: a structure change heard meanwhile
  // (structureChanged) was read with the same features, so it is the same structure.
  for (const [id, structure] of read) restructured(ctx, id, structure);
}

function restructured(ctx: VerbContext, project: string, after: Structure): void {
  const known = publishedIn(ctx.db);
  const before = known.get(project) ?? DEFAULT_STRUCTURE;
  known.set(project, after);
  // Both reads in one synchronous step: the same rows, in the same order.
  const old = createTicketsStore(ctx.db, () => before).list(project, "all");
  const now = createTicketsStore(ctx.db, () => after).list(project, "all");
  const changed = now.filter((t, i) => !sameRead(old[i]!, t));
  if (changed.length > RESTRUCTURE_MAX) {
    emit(ctx, { type: "tickets.restructured", projectId: project });
  } else {
    for (const ticket of changed) upserted(ctx, ticket);
  }
}
