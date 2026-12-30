// Keeps the dashboard live (D13): an event from another feature marks its
// project changed; after a short quiet (at most MAX_WAIT_MS while sessions
// stream) the changed rows are read again through the verbs, not from the
// event's payload, and `dashboard.changed` carries each row that differs.
// Only projects someone asked about (dashboard.now) are kept.

import type { Clock, HubEvent, VerbContext } from "@dev-hub/core";
import type { Account, NowRow, Sources } from "./contract.ts";
import { accounts, nowRow, projectsFor, sharedNow, sourcesOf } from "./sources.ts";

export const QUIET_MS = 2_000;
export const MAX_WAIT_MS = 5_000;

const ALL = "*";

export type Live = ReturnType<typeof createLive>;

export function createLive(clock: Clock) {
  let home: VerbContext | undefined;
  const rows = new Map<string, NowRow>();
  /** session id → project, since sessions.removed carries only the id. */
  const sessionProject = new Map<string, string>();
  let lastAccounts = "";
  let lastSources = "";
  let dirty = new Set<string>();
  let accountsDirty = false;
  let timer: unknown;
  let firstDirtyAt = 0;
  let running: Promise<void> = Promise.resolve();

  function schedule() {
    const now = clock.now();
    if (timer === undefined) firstDirtyAt = now;
    else clock.clearTimer(timer);
    const wait = Math.max(0, Math.min(QUIET_MS, firstDirtyAt + MAX_WAIT_MS - now));
    timer = clock.setTimer(() => {
      timer = undefined;
      running = running.then(flush, flush);
    }, wait);
  }

  function mark(project: string) {
    dirty.add(project);
    schedule();
  }

  async function flush() {
    const ctx = home;
    if (!ctx) return;
    const projects = dirty;
    dirty = new Set();
    const doAccounts = accountsDirty;
    accountsDirty = false;

    const sources = JSON.stringify(sourcesOf(ctx));
    if (sources !== lastSources) {
      lastSources = sources;
      ctx.emit({ type: "dashboard.sources", sources: JSON.parse(sources) as Sources });
    }
    // After each wait, stop if the feature stopped meanwhile: nothing is sent or kept after stop.
    const stopped = () => home !== ctx;
    if (doAccounts) await refreshAccounts(ctx);
    if (stopped()) return;

    const ids = projects.has(ALL) ? [...rows.keys()] : [...projects].filter((id) => rows.has(id));
    if (ids.length === 0) return;
    const known = new Map((await projectsFor(ctx, ids)).map((p) => [p.id, p]));
    const toReview = await sharedNow(ctx);
    if (stopped()) return;
    for (const id of ids) {
      const project = known.get(id);
      if (!project) {
        rows.delete(id);
        ctx.emit({ type: "dashboard.removed", id });
        continue;
      }
      try {
        const row = await nowRow(ctx, project, toReview);
        if (stopped()) return;
        if (JSON.stringify(row) === JSON.stringify(rows.get(id))) continue;
        rows.set(id, row);
        ctx.emit({ type: "dashboard.changed", row });
      } catch (error) {
        console.error(`dev-hub: dashboard couldn't read project ${id}`, error);
      }
    }
  }

  async function refreshAccounts(ctx: VerbContext): Promise<Account[]> {
    const list = await accounts(ctx);
    if (home !== ctx) return list;
    const text = JSON.stringify(list);
    if (text !== lastAccounts) {
      lastAccounts = text;
      ctx.emit({ type: "dashboard.accounts", accounts: list });
    }
    return list;
  }

  /** The project an event is about, when it says; undefined marks every kept row. */
  function projectOf(event: HubEvent): string | undefined {
    const item = (event.session ?? event.ticket ?? event.candidate ?? event.schedule) as
      | { id?: unknown; projectId?: unknown }
      | undefined;
    if (event.type === "sessions.upserted" && item && typeof item.id === "string") {
      if (typeof item.projectId === "string") sessionProject.set(item.id, item.projectId);
    }
    if (event.type === "sessions.removed" && typeof event.id === "string") {
      const project = sessionProject.get(event.id);
      sessionProject.delete(event.id);
      return project;
    }
    if (item && typeof item.projectId === "string") return item.projectId;
    if (typeof event.projectId === "string") return event.projectId;
    return undefined;
  }

  return {
    start(ctx: VerbContext) {
      home = ctx;
    },
    stop() {
      if (timer !== undefined) clock.clearTimer(timer);
      timer = undefined;
      home = undefined;
      rows.clear();
      sessionProject.clear();
      dirty = new Set();
      lastAccounts = "";
      lastSources = "";
    },
    /** An event another feature emitted. */
    heard(event: HubEvent) {
      if (!home) return;
      if (event.type.startsWith("dashboard.")) return;
      if (
        event.type === "sessions.account" ||
        event.type === "sessions.providerUpserted" ||
        event.type === "sessions.providerRemoved"
      ) {
        accountsDirty = true;
        schedule();
        return;
      }
      mark(projectOf(event) ?? ALL);
    },
    /** Rows read by dashboard.now: kept, so events refresh them from now on. */
    keep(list: readonly NowRow[]) {
      for (const row of list) rows.set(row.id, row);
    },
    refreshAccounts,
    /** For tests: resolves when the pending flush is done. */
    settled: () => running,
  };
}
