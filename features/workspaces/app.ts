// A workspace's app (docs/specs/workspace-app.md): what the custom command's
// status says the workspace serves, kept in memory per workspace with when it
// was read. Nothing is stored: the state is live and worthless after a
// restart. Every status run feeds it (record); workspaces.app reads it and
// asks again only what is stale (verbs/app.ts).

import type { VerbContext } from "@dev-hub/core";
import { z } from "zod";
import { APP_STATES, type AppReading, type WorkspaceApp } from "./contract.ts";
import { createWorkspacesStore } from "./store.ts";

/** The clock freshness is measured by; a test may set it. */
export const appClock = { now: () => Date.now() };

/** How long a reading counts as fresh (workspace-app.md 3). */
export const FRESH_MS = { starting: 10_000, other: 60_000, noApp: 10 * 60_000, refresh: 5_000 };

const MAX_URLS = 5;
const MAX_URL = 2000;
const RawApp = z.object({
  state: z.enum(APP_STATES),
  detail: z.string().nullish(),
  urls: z.array(z.object({ url: z.string(), label: z.string().nullish() })).nullish(),
});

// Control characters (C0, DEL, C1) never reach the page.
const clean = (text: string, max: number) => {
  let out = "";
  for (let i = 0; i < text.length && out.length < max; i++) {
    const n = text.charCodeAt(i);
    if (n >= 0x20 && (n < 0x7f || n > 0x9f)) out += text[i];
  }
  return out;
};

function httpUrl(url: string): string | null {
  try {
    if (url.length > MAX_URL) return null;
    const u = new URL(url);
    // A login in the URL would reach every browser and agent that reads it.
    if (u.username || u.password) return null;
    return u.protocol === "http:" || u.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

/**
 * The app a status answer's `app` field says: null when left out (the command reports none),
 * "malformed" when it can't be read. Only http(s) URLs are kept, at most 5.
 */
export function appOf(raw: unknown): WorkspaceApp | null | "malformed" {
  if (raw === undefined || raw === null) return null;
  const parsed = RawApp.safeParse(raw);
  if (!parsed.success) return "malformed";
  const seen = new Set<string>();
  const urls = (parsed.data.urls ?? []).flatMap((u) => {
    const url = httpUrl(u.url);
    if (!url || seen.has(url)) return [];
    seen.add(url);
    return [{ url, label: u.label ? clean(u.label, 40) || null : null }];
  });
  const detail = parsed.data.detail ? clean(parsed.data.detail, 200) : "";
  return { state: parsed.data.state, detail: detail || null, urls: urls.slice(0, MAX_URLS) };
}

type Entry = {
  reading: AppReading;
  /** When the command was last asked (ms), by any run. */
  at: number;
  /** The command answered without `app`: asked again rarely. */
  noApp: boolean;
};

const memory = new Map<string, Entry>();
/** The status run under way per workspace, which a second caller waits for. */
const asking = new Map<string, Promise<unknown>>();
/**
 * Counts every forgetting (all, and per project): a run started before one records nothing, so
 * a stop or a changed setting is never undone by a run still under way.
 */
let era = 0;
const projectEras = new Map<string, number>();

/** What a run captures when it starts; its answer is recorded only while this holds. */
export const appEra = (projectId: string) => `${era}:${projectEras.get(projectId) ?? 0}`;

/** Forgets every reading (the feature's stop; tests). */
export function forgetApps(): void {
  era++;
  memory.clear();
  asking.clear();
}

type Of = { id: string; projectId: string; ticketId: string };

/** The workspace's reading now: what was last read, or nothing yet. */
export function readingOf(w: Of): AppReading {
  return (
    memory.get(w.id)?.reading ?? {
      projectId: w.projectId,
      workspaceId: w.id,
      ticketId: w.ticketId,
      app: null,
      checkedAt: null,
      current: true,
      error: null,
    }
  );
}

/** Whether the workspace's reading is old enough to ask again (`refresh`: the person asked). */
export function stale(workspaceId: string, refresh: boolean): boolean {
  const e = memory.get(workspaceId);
  if (!e) return true;
  const age = appClock.now() - e.at;
  if (refresh) return age >= FRESH_MS.refresh;
  const window = e.noApp
    ? FRESH_MS.noApp
    : e.reading.app?.state === "starting" && e.reading.current
      ? FRESH_MS.starting
      : FRESH_MS.other;
  return age >= window;
}

function put(
  ctx: VerbContext,
  w: Of,
  since: string,
  next: Omit<AppReading, "checkedAt">,
  noApp: boolean,
) {
  // A run that ends after its workspace was removed, the feature stopped or the project's setting
  // changed brings nothing back.
  if (since !== appEra(w.projectId) || !createWorkspacesStore(ctx.db).get(w.id)) return;
  const at = appClock.now();
  const before = memory.get(w.id)?.reading;
  const reading: AppReading = { ...next, checkedAt: new Date(at).toISOString() };
  memory.set(w.id, { reading, at, noApp });
  const said = (r: AppReading | undefined) =>
    r && JSON.stringify([r.app, r.current, r.error, r.ticketId]);
  if (said(before) !== said(reading)) ctx.emit({ type: "workspaces.app", ...reading });
}

/** Records what a status answer's `app` said (any status run: list, ensure, remove, app). */
export function recordApp(ctx: VerbContext, w: Of, since: string, raw: unknown): void {
  const app = appOf(raw);
  const base = { projectId: w.projectId, workspaceId: w.id, ticketId: w.ticketId };
  if (app === "malformed") {
    put(
      ctx,
      w,
      since,
      { ...base, app: null, current: true, error: "the command's app answer couldn't be read" },
      false,
    );
  } else put(ctx, w, since, { ...base, app, current: true, error: null }, app === null);
}

/** Records a failed status run: the last state stays, as not current. */
export function recordAppFailure(ctx: VerbContext, w: Of, since: string, message: string): void {
  const before = memory.get(w.id);
  put(
    ctx,
    w,
    since,
    {
      projectId: w.projectId,
      workspaceId: w.id,
      ticketId: w.ticketId,
      app: before?.reading.app ?? null,
      current: false,
      error: message.slice(0, 300),
    },
    before?.noApp ?? false,
  );
}

/** Runs `ask` for the workspace unless a run is under way, which it waits for instead. */
export function askOnce(workspaceId: string, ask: () => Promise<unknown>): Promise<unknown> {
  const under = asking.get(workspaceId);
  if (under) return under;
  const run: Promise<unknown> = ask()
    .catch(() => undefined)
    .finally(() => {
      // Only its own entry: a forgetting may have let a newer run take the place.
      if (asking.get(workspaceId) === run) asking.delete(workspaceId);
    });
  asking.set(workspaceId, run);
  return run;
}

/** Per project, the runs under way and those waiting for a place (at most AT_ONCE run). */
const AT_ONCE = 3;
const places = new Map<string, { running: number; waiting: (() => void)[] }>();

/** Runs `work` once one of the project's AT_ONCE places is free, whoever asked. */
export async function inPlace<T>(projectId: string, work: () => Promise<T>): Promise<T> {
  let p = places.get(projectId);
  if (!p) places.set(projectId, (p = { running: 0, waiting: [] }));
  const q = p;
  if (q.running >= AT_ONCE) await new Promise<void>((go) => q.waiting.push(go));
  else q.running++;
  try {
    return await work();
  } finally {
    const next = q.waiting.shift();
    if (next) next();
    else if (--q.running === 0 && places.get(projectId) === q) places.delete(projectId);
  }
}

/** Drops a removed workspace's reading. */
export function dropApp(workspaceId: string): void {
  memory.delete(workspaceId);
}

/** Drops every reading of a project (removed, or its workspace setting changed). */
export function dropProjectApps(projectId: string): void {
  projectEras.set(projectId, (projectEras.get(projectId) ?? 0) + 1);
  for (const [id, e] of memory) if (e.reading.projectId === projectId) memory.delete(id);
}
