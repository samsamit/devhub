// The engine (docs/specs/connectors.md 8; linear.md 5, 8): one timer for the
// feature, on an injected clock and `fetch`. Each link asks its kind for the
// records changed since its cursor at the kind's interval and hands them to
// tickets through tickets.adopt (D8); once a day it asks for the records it
// follows by id, which is how it learns that one left or is no longer
// returned. The way back (push, unsent edits) is outbox.ts.
//
// - One at a time: each link has a queue, so a poll, a "Sync now" and an
//   unlink never run together.
// - The cursor is the kind's, opaque here, and moves only after every page
//   is applied.
// - dev-hub deletes no ticket: a record that left is detached, and when many
//   stop being returned at once nothing detaches (the key lost access, most
//   likely); the link says so instead.
// - A connection's secret is read from core's store for each poll, handed
//   wrapped to the kind, and kept nowhere.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { systemClock, VerbFailure, type Clock, type VerbContext } from "@dev-hub/core";
import type { Connection, ConnectorsEvent, Link as LinkItem, TargetState } from "../contract.ts";
import {
  CommandChanged,
  ConnectorError,
  KeyUnreadable,
  type CatalogueEntry,
  type Conn,
  type Connector,
  type Fetch,
  type Link,
  type Secret,
  type SourceComment,
  type SourceRecord,
} from "./kind.ts";
import {
  BASE_CATALOGUE,
  DEFAULT_MAPPING,
  mapStates,
  ownedFields,
  resolve,
  slug,
  targetStateNames,
  toItem,
  type AdoptItem,
  type MappedState,
  type StructureInfo,
  writableParts,
} from "./mapping.ts";
import { createOutbox } from "./outbox.ts";
import {
  createStore,
  type Applied,
  type ConnectionRow,
  type Kept,
  type LinkRow,
  type RecordRow,
  type Store,
  type Values,
} from "./store.ts";

const MINUTE = 60_000;
/** After a network error, a 5xx or an error answer: 1, 2, 4, 8, then at most 15 minutes. */
export const BACKOFF_MS = [1, 2, 4, 8, 15].map((m) => m * MINUTE);
export const DAY_MS = 24 * 60 * MINUTE;
/** How long `connectors.test`'s samples are kept, in memory only (ticket-integrations.md 5.1). */
export const SAMPLES_MS = 10 * MINUTE;
const SAMPLES = 5;
/** "Sync now" is refused this soon after the last sync started. */
export const SYNC_GAP_MS = 5_000;
/** How many ids one `get` asks for. */
const GET_MAX = 50;
/** A poll that pages past this has met something this design didn't expect. */
const PAGES_MAX = 200;
/** What tickets.adopt takes in one call. */
const ADOPT_MAX = 100;
/** dev-hub's longest comment (tickets); a longer one is cut with a note. */
const COMMENT_MAX = 4_000;
// oxlint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

export const FEATURE = "connectors";

/**
 * Whether records that stopped being returned are too many to be single
 * deletions (linear.md 8): more than 10, or more than 3 that are at least
 * half of those asked for. Then nothing detaches.
 */
export const isMass = (missing: number, asked: number) =>
  missing > 10 || (missing > 3 && missing * 2 >= asked);

export const iso = (ms: number) => new Date(ms).toISOString();
export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** `connectors.test`'s samples: the connection no longer lists the link's target. */
export class TargetGone extends Error {}

/** Tests and the demo inject a fake; nothing under test may reach a real source. */
const realFetch: Fetch = (url, init) => {
  if (process.env.VITEST) throw new Error("a test must inject a fake source's fetch");
  return fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
};

type Runtime = {
  /** When the timer polls it next (epoch ms). */
  nextAt: number;
  /** Failed polls in a row, for the backoff. */
  failures: number;
  /** When the last sync started. */
  attemptedAt: number;
  queue: Promise<unknown>;
};

/** A few records read for `connectors.test`, scrubbed of the secret. */
export type Samples = { records: SourceRecord[]; readAt: number; fallback: boolean };

/** What decides a ticket's values under a mapping, without the labels people read. */
const valuesKey = (a: Applied) =>
  JSON.stringify({
    ...a.resolved,
    fields: a.resolved.fields.map(({ label: _label, options: _options, ...f }) => f),
    writes: a.writes ?? null,
  });
const differs = (a: Applied, b: Applied) => valuesKey(a) !== valuesKey(b);
export const sameDoc = (a: unknown, b: unknown) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const targetState = (s: MappedState): TargetState => ({
  name: s.name,
  slug: s.slug,
  category: s.category,
});

/** One edit's parts as the outbox works them out, shared with outbox.ts. */
export type Shared = ReturnType<typeof createSync>["shared"];

export function createSync(options: {
  fetch?: Fetch;
  clock?: Clock;
  kinds: readonly Connector[];
  home?: () => string;
}) {
  const send = options.fetch ?? realFetch;
  const clock = options.clock ?? systemClock;
  const kinds = new Map(options.kinds.map((k) => [k.kind, k]));
  let running = false;
  let base: VerbContext | undefined;
  let timer: unknown;
  /** The start hook's check of removed tickets and projects; `stop` waits for it. */
  let starting: Promise<void> = Promise.resolve();
  const runtimes = new Map<string, Runtime>();
  /** Told when a connection's setup or key changed (the enrichments' rounds start again). */
  const resets = new Set<(connectionId: string) => void>();
  /** Per project: `connectors.test`'s samples, in memory only; teammates' text. */
  const samples = new Map<string, Samples>();

  const runtimeOf = (projectId: string): Runtime => {
    let r = runtimes.get(projectId);
    if (!r) {
      r = { nextAt: 0, failures: 0, attemptedAt: -Infinity, queue: Promise.resolve() };
      runtimes.set(projectId, r);
    }
    return r;
  };

  /** Runs after the link's work before it; the caller hears this work's failure. */
  const serial = <T>(projectId: string, work: () => Promise<T>): Promise<T> => {
    const r = runtimeOf(projectId);
    const done = r.queue.then(work);
    r.queue = done.catch(() => {});
    return done;
  };

  /** The start hook's context: the one with connectors' secrets, calling as the user. */
  const hub = (): VerbContext => {
    if (!base || !running) throw new VerbFailure("the connectors feature isn't running");
    return base;
  };

  const call = async <T>(ctx: VerbContext, name: string, input: unknown) =>
    (await ctx.call!(name, input)) as T;
  const emit = (ctx: VerbContext, event: ConnectorsEvent) => ctx.emit(event);

  function kindOf(name: string): Connector {
    const kind = kinds.get(name);
    if (!kind) throw new VerbFailure(`there is no connector kind "${name}"`);
    return kind;
  }

  /** What its tickets call the source: the kind's name, or a Custom connection's own. */
  const labelOf = (row: ConnectionRow) =>
    row.kind === "custom" ? row.label : kindOf(row.kind).label;

  const folderOf = (id: string) => {
    const home = options.home?.() ?? process.env.DEV_HUB_HOME ?? ".";
    return join(home, "connectors", id);
  };

  /** A connection as its kind sees it, with `secret` as given (a value not stored yet). */
  function connWith(
    row: Pick<ConnectionRow, "id" | "values" | "learned">,
    secret: Secret | null,
  ): Conn {
    return {
      id: row.id,
      values: row.values,
      learned: row.learned,
      secret: async () => secret,
      fetch: send,
      now: () => clock.now(),
      folder: folderOf(row.id),
    };
  }

  /** A stored connection, its secret read now from core's store; throws KeyUnreadable or CommandChanged. */
  async function connOf(ctx: VerbContext, row: ConnectionRow): Promise<Conn> {
    let secret: Secret | null = null;
    if (row.hasSecret) {
      try {
        secret = await ctx.secrets!.read(row.id);
      } catch (error) {
        throw new KeyUnreadable(`The key can't be read: ${messageOf(error)}`);
      }
      if (!secret) throw new KeyUnreadable("dev-hub holds no key for this connection");
    }
    const conn = connWith(row, secret);
    const kind = kindOf(row.kind);
    if (row.pin !== null && kind.fingerprint && (await kind.fingerprint(conn)) !== row.pin) {
      throw new CommandChanged();
    }
    mkdirSync(conn.folder, { recursive: true });
    return conn;
  }

  const linkOf = (store: Store, link: LinkRow): Link => ({
    target: link.target,
    rule: link.rule,
    states: store.states(link.projectId).map((s) => ({
      name: s.name,
      category: s.category,
      ...(s.id !== null ? { id: s.id } : {}),
    })),
  });

  /** The link's catalogue: the base entries, then what Test last stored. */
  function catalogueOf(store: Store, projectId: string): CatalogueEntry[] {
    const stored = store.catalogue(projectId);
    return [...BASE_CATALOGUE.filter((b) => !stored.some((s) => s.name === b.name)), ...stored];
  }

  /** Every page of `changed` from `cursor`; the cursor to store once all are applied. */
  async function pages(kind: Connector, conn: Conn, link: Link, cursor: string | null) {
    const records: SourceRecord[] = [];
    let page: string | null = null;
    let complete = false;
    let skipped = 0;
    for (let n = 0; ; n++) {
      if (n >= PAGES_MAX) throw new ConnectorError("source", "the source returned too many pages");
      const p = await kind.changed(conn, link, cursor, page);
      records.push(...p.records);
      complete = p.complete === true;
      skipped += p.skipped ?? 0;
      if (!p.next) return { records, cursor: p.cursor, complete, skipped };
      page = p.next;
    }
  }

  /** Records by id, in batches; the ids none answered are `missing`. */
  async function getAll(kind: Connector, conn: Conn, link: Link, ids: readonly string[]) {
    const records: SourceRecord[] = [];
    const missing: string[] = [];
    for (let i = 0; i < ids.length; i += GET_MAX) {
      const got = await kind.get(conn, link, ids.slice(i, i + GET_MAX));
      records.push(...got.records);
      missing.push(...got.missing);
    }
    return { records, missing };
  }

  /** The target's states read anew; false when the connection no longer lists the target. */
  async function refreshStates(kind: Connector, conn: Conn, store: Store, link: LinkRow) {
    const target = (await kind.targets(conn)).find((t) => t.id === link.target);
    if (target) store.saveStates(link.projectId, mapStates(target.states ?? []));
    return target !== undefined;
  }

  /** The context a sync works in: the link, its connection, its kind and the kind's view. */
  type Scope = {
    ctx: VerbContext;
    store: Store;
    link: LinkRow;
    row: ConnectionRow;
    kind: Connector;
    conn: Conn;
    label: string;
  };

  const sourceId = (s: Pick<Scope, "row">, id: string) => `${s.row.id}:${id}`;
  const nounOf = (s: Pick<Scope, "kind">) => s.kind.noun ?? { one: "record", many: "records" };

  /**
   * Hands records to tickets (linear.md 2, 8). A followed record is adopted,
   * or detached when it is `gone`; one not followed enters when the rule
   * takes it and it is open; one the person removed stays away. A detached
   * ticket that comes back keeps what was edited here meanwhile as unsent
   * edits first. Returns whether a state differed from the target's states
   * as last read; records that entered are added to `entered`.
   */
  async function apply(
    s: Scope,
    found: readonly SourceRecord[],
    under?: Applied,
    entered?: string[],
  ): Promise<boolean> {
    const { ctx, store, link } = s;
    // A record seen twice (paging while it changed) counts once, as it last read.
    const latest = new Map<string, SourceRecord>();
    for (const record of found) latest.set(record.id, record);
    const states = store.states(link.projectId);
    const applied = under ?? store.applied(link.projectId);
    const resolved =
      applied?.resolved ?? resolve(DEFAULT_MAPPING, null, catalogueOf(store, link.projectId));
    const thread =
      (applied?.writes?.thread ?? false) &&
      s.kind.comments !== undefined &&
      s.row.writes.includes("comments");
    const agents = store.link(link.projectId)?.agentsWrite ?? link.agentsWrite;
    const writes = [...writableParts(resolved, s.row.writes), ...(thread ? ["comments"] : [])];
    let stale = false;
    const items: { item: AdoptItem; record: SourceRecord }[] = [];
    const detach: { sourceId: string; note: string }[] = [];
    const back: { row: RecordRow; item: AdoptItem }[] = [];
    for (const record of latest.values()) {
      const row = store.record(link.projectId, s.row.id, record.id);
      if (row?.dropped) continue;
      // A record already detached keeps the note it has (e.g. "Unlinked …").
      if (record.gone) {
        if (row && !row.gone)
          detach.push({ sourceId: sourceId(s, record.id), note: record.gone.note.slice(0, 200) });
        continue;
      }
      if (!row && !(record.matches && record.state.category === "open")) continue;
      const known = states.find((x) => x.name === record.state.name);
      if (!known) stale = true;
      const item: AdoptItem = {
        ...toItem(
          record,
          sourceId(s, record.id),
          known?.slug ?? slug(record.state.name),
          resolved,
          s.label,
          link.targetKey,
        ),
        writes,
        agents,
        ownsComments: thread,
      };
      items.push({ item, record });
      if (row?.gone) back.push({ row, item });
      // A new record, or one coming back: its latest comments (those made meanwhile too).
      if (!row || row.gone) entered?.push(record.id);
    }
    const kept = await outbox.keepDetachedEdits(s, back);
    for (let i = 0; i < items.length; i += ADOPT_MAX) {
      const chunk = items.slice(i, i + ADOPT_MAX);
      const { tickets } = await call<{ tickets: { sourceId: string; ticketId: string }[] }>(
        ctx,
        "tickets.adopt",
        {
          projectId: link.projectId,
          feature: FEATURE,
          label: s.label,
          items: chunk.map((c) => c.item),
        },
      );
      for (const { sourceId: id, ticketId } of tickets) {
        const { record, item } = chunk.find((c) => c.item.sourceId === id)!;
        store.saveRecord(
          link.projectId,
          {
            connectionId: s.row.id,
            recordId: record.id,
            ticketId,
            key: item.key,
            targetKey: link.targetKey,
            category: record.state.category,
            seen: { title: item.title, state: item.state, fields: item.fields },
          },
          record.version,
        );
      }
    }
    await detachAll(ctx, store, link.projectId, detach, s.label);
    for (const ticketId of kept) outbox.publishUnsent(ctx, store, link.projectId, ticketId);
    return stale;
  }

  async function detachAll(
    ctx: VerbContext,
    store: Store,
    projectId: string,
    detach: readonly { sourceId: string; note: string }[],
    label: string,
  ) {
    for (let i = 0; i < detach.length; i += ADOPT_MAX) {
      const chunk = detach.slice(i, i + ADOPT_MAX);
      await call(ctx, "tickets.adopt", { projectId, feature: FEATURE, label, detach: chunk });
      for (const { sourceId: id } of chunk) {
        const at = id.indexOf(":");
        store.setGone(projectId, id.slice(0, at), id.slice(at + 1));
      }
    }
  }

  /**
   * After a complete read (12.3): a followed record it didn't hold is asked
   * for by id, and detaches when `get` doesn't answer it; many at once detach
   * nothing.
   */
  async function completeMissing(s: Scope, found: readonly SourceRecord[]): Promise<void> {
    const seen = new Set(found.map((r) => r.id));
    const followed = s.store
      .records(s.link.projectId, s.row.id)
      .filter((r) => !r.dropped && !r.gone);
    const absent = followed.filter((r) => !seen.has(r.recordId));
    if (absent.length === 0) return;
    if (isMass(absent.length, followed.length)) {
      s.store.setNote(
        s.link.projectId,
        `${s.label} no longer returns ${absent.length} ${nounOf(s).many}; check what it reads`,
      );
      return;
    }
    const got = await getAll(
      s.kind,
      s.conn,
      linkOf(s.store, s.link),
      absent.map((r) => r.recordId),
    );
    await apply(s, got.records);
    await detachAll(
      s.ctx,
      s.store,
      s.link.projectId,
      got.missing.map((id) => ({ sourceId: sourceId(s, id), note: `No longer in ${s.label}` })),
      s.label,
    );
  }

  /** Records the source gave that didn't fit are counted on the link (9.1). */
  const noteSkipped = (s: Scope, skipped: number) => {
    if (skipped > 0)
      s.store.setNote(
        s.link.projectId,
        `${skipped} ${skipped === 1 ? nounOf(s).one : nounOf(s).many} ${s.label} returned couldn't be read`,
      );
  };

  /** The first sync, and again when the rule widened: `changed` from no cursor (5.1). */
  async function entrySync(s: Scope, entered: string[]): Promise<boolean> {
    const read = await pages(s.kind, s.conn, linkOf(s.store, s.link), null);
    const stale = await apply(s, read.records, undefined, entered);
    noteSkipped(s, read.skipped);
    if (s.link.cursor === null) s.store.setCursor(s.link.projectId, read.cursor);
    if (read.complete) await completeMissing(s, read.records);
    return stale;
  }

  /** The records changed since the cursor, whatever the rule. */
  async function changedSync(s: Scope, cursor: string, entered: string[]): Promise<boolean> {
    const read = await pages(s.kind, s.conn, linkOf(s.store, s.link), cursor);
    const stale = await apply(s, read.records, undefined, entered);
    noteSkipped(s, read.skipped);
    // Every page is applied: only now does the cursor move.
    if (read.cursor !== null && read.cursor !== cursor)
      s.store.setCursor(s.link.projectId, read.cursor);
    if (read.complete) await completeMissing(s, read.records);
    return stale;
  }

  /**
   * The daily check (linear.md 5.1, 8): the followed, not-done records asked
   * by id. One that answers `gone` detaches (`apply`); one that isn't
   * returned is asked once more by itself and detaches when again nothing
   * comes; many missing at once detach nothing, and nothing detaches while
   * the connection no longer lists the target. Detached records are asked
   * too, so one that is back (a re-link, a restore) is in step again.
   */
  async function dailyCheck(s: Scope): Promise<void> {
    const { store, link } = s;
    const listed = await refreshStates(s.kind, s.conn, store, link);
    const known = store.records(link.projectId, s.row.id).filter((r) => !r.dropped);
    const followed = known.filter((r) => !r.gone && r.category !== "done");
    const asked = [...followed, ...known.filter((r) => r.gone)];
    const k = linkOf(store, link);
    const { records } = await getAll(
      s.kind,
      s.conn,
      k,
      asked.map((r) => r.recordId),
    );
    await apply(s, records);
    const seen = new Set(records.map((r) => r.id));
    const missing = followed.filter((f) => !seen.has(f.recordId));
    let note: string | null = listed
      ? null
      : `The connection no longer lists ${link.targetKey}; check its access`;
    if (!listed) {
      // The target is gone from the connection: what isn't returned says nothing about records.
    } else if (missing.length > 0 && isMass(missing.length, followed.length)) {
      note = `${s.label} no longer returns ${missing.length} ${nounOf(s).many}; check the key's team access`;
    } else {
      const gone: { sourceId: string; note: string }[] = [];
      for (const lost of missing) {
        const again = await s.kind.get(s.conn, k, [lost.recordId]);
        if (again.records.length === 0)
          gone.push({ sourceId: sourceId(s, lost.recordId), note: `No longer in ${s.label}` });
        else await apply(s, again.records);
      }
      await detachAll(s.ctx, store, link.projectId, gone, s.label);
    }
    store.setChecked(link.projectId, iso(clock.now()), note);
  }

  /** The project's states and fields; null when tickets can't be asked. */
  async function structureOf(ctx: VerbContext, projectId: string): Promise<StructureInfo | null> {
    try {
      const { customisations } = await call<{
        customisations: {
          document: {
            states?: { name: string }[];
            fields?: { name: string; label?: string; type: string; options?: string }[];
          };
        }[];
      }>(ctx, "hub.customisations", { project: projectId, feature: "tickets", name: "structure" });
      const document = customisations[0]?.document;
      if (!document) return null;
      return {
        states: (document.states ?? []).map((s) => s.name),
        fields: (document.fields ?? []).map((f) => ({
          name: f.name,
          label: f.label ?? f.name,
          type: f.type,
          options: (f.options ?? "")
            .split(",")
            .map((o) => o.trim())
            .filter((o) => o !== ""),
        })),
      };
    } catch {
      return null;
    }
  }

  /** The project's mapping in force, worked out against its structure and catalogue. */
  async function mappingOf(
    ctx: VerbContext,
    projectId: string,
  ): Promise<{ applied: Applied; structure: StructureInfo | null; document: unknown }> {
    const store = createStore(ctx.db);
    const structure = await structureOf(ctx, projectId);
    let document: unknown = null;
    let set = false;
    try {
      const { customisations } = await call<{
        customisations: {
          document: Record<string, unknown>;
          set: boolean;
          setAside: string | null;
        }[];
      }>(ctx, "hub.customisations", { project: projectId, feature: FEATURE, name: "mapping" });
      const item = customisations[0];
      if (item) {
        document = item.document;
        set = item.set && item.setAside === null;
      }
    } catch {
      // Not offered (connectors stopping): the default.
    }
    const catalogue = catalogueOf(store, projectId);
    const resolved = resolve(
      document ?? DEFAULT_MAPPING,
      document === null ? null : structure,
      catalogue,
    );
    const writes = {
      thread: structure?.fields.some((f) => f.type === "comments") ?? false,
      agents: store.link(projectId)?.agentsWrite ?? false,
    };
    return {
      applied: { resolved, document: set ? (document as Record<string, unknown>) : null, writes },
      structure,
      document,
    };
  }

  /**
   * A mapping change (ticket-integrations.md 9): every followed record read
   * by id, the values the change makes the source's kept for an undo, then
   * each adopted under the new mapping. A structure change alone keeps no undo.
   */
  async function remap(s: Scope, before: Applied, after: Applied): Promise<void> {
    const { ctx, store, link } = s;
    const live = store.records(link.projectId, s.row.id).filter((r) => !r.dropped && !r.gone);
    const { records } = await getAll(
      s.kind,
      s.conn,
      linkOf(store, link),
      live.map((r) => r.recordId),
    );
    const existing = store.undo(link.projectId);
    const retried =
      existing !== null &&
      sameDoc(existing.previous, before.document) &&
      sameDoc(existing.next, after.document);
    // A change of the document keeps its way back, once: a retried re-read keeps the values
    // kept the first time, which the part already done has replaced.
    if (!sameDoc(before.document, after.document) && !retried) {
      const owned = ownedFields(before.resolved);
      const gained = ownedFields(after.resolved).filter((f) => !owned.includes(f));
      const kept: Kept[] = [];
      let replaced = 0;
      if (gained.length > 0 && live.length > 0) {
        const { tickets } = await call<{
          tickets: { id: string; fields: Record<string, string> }[];
        }>(ctx, "tickets.list", { projectId: link.projectId, category: "all" });
        const ids = new Set(live.map((r) => r.ticketId));
        for (const t of tickets.filter((t) => ids.has(t.id))) {
          let held = false;
          for (const field of gained) {
            const value = t.fields?.[field] ?? null;
            kept.push({ ticketId: t.id, field, value });
            held ||= value !== null && value !== "";
          }
          if (held) replaced += 1;
        }
      }
      store.setUndo(link.projectId, {
        at: iso(clock.now()),
        previous: before.document,
        next: after.document,
        fields: gained,
        replaced,
        kept,
      });
    }
    await apply(s, records, after);
    // Only now: a re-read that failed partway is tried again by the next sync.
    store.setApplied(link.projectId, after);
  }

  // ---- Comments in (linear.md 3.3, slice 2) -------------------------------------------

  const oneLineName = (name: string, label: string) =>
    name
      .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
      .trim()
      .slice(0, 100) || label;
  /** A comment as dev-hub holds it: no control characters, cut past 4,000. */
  const commentText = (body: string, label: string) => {
    const clean = body.replace(CONTROL_CHARS, "");
    const note = `\n\n*(Cut here: the rest is in ${label}.)*`;
    return clean.length > COMMENT_MAX ? clean.slice(0, COMMENT_MAX - note.length) + note : clean;
  };

  /** Comments as tickets.adopt takes them: on followed, in-step records, cut to dev-hub's limit. */
  async function adoptComments(
    ctx: VerbContext,
    store: Store,
    projectId: string,
    connectionId: string,
    label: string,
    found: readonly SourceComment[],
  ) {
    const live = new Set(
      store
        .records(projectId, connectionId)
        .filter((r) => !r.dropped && !r.gone)
        .map((r) => r.recordId),
    );
    const items = found
      .filter((c) => live.has(c.record) && c.body.trim() !== "")
      .map((c) => ({
        sourceId: `${connectionId}:${c.record}`,
        externalId: c.id,
        name: oneLineName(c.author, label),
        at: c.at,
        text: commentText(c.body, label),
      }))
      .filter((c) => c.text.trim() !== "");
    for (let i = 0; i < items.length; i += 500) {
      await call(ctx, "tickets.adopt", {
        projectId,
        feature: FEATURE,
        label,
        comments: items.slice(i, i + 500),
      });
    }
  }

  /**
   * Comments changed since the comments cursor, while the project has a
   * thread. The first time (a new link, or a thread just added) every
   * followed record brings its latest 20; records that entered in this sync
   * bring theirs too.
   */
  async function commentsSync(s: Scope, entered: readonly string[]): Promise<void> {
    const { store, link } = s;
    const comments = s.kind.comments;
    if (
      !comments ||
      !s.row.writes.includes("comments") ||
      !store.applied(link.projectId)?.writes?.thread
    ) {
      if (link.commentsCursor !== null) store.setCommentsCursor(link.projectId, null);
      return;
    }
    const k = linkOf(store, link);
    const adopt = (found: readonly SourceComment[]) =>
      adoptComments(s.ctx, store, link.projectId, s.row.id, s.label, found);
    const cursor = store.link(link.projectId)?.commentsCursor ?? null;
    if (cursor === null) {
      const live = store
        .records(link.projectId, s.row.id)
        .filter((r) => !r.dropped && !r.gone)
        .map((r) => r.recordId);
      const first = await comments.of(s.conn, k, live);
      await adopt(first.comments);
      store.setCommentsCursor(link.projectId, first.cursor);
      return;
    }
    if (entered.length > 0) await adopt((await comments.of(s.conn, k, [...entered])).comments);
    const found = await comments.changed(s.conn, k, cursor);
    await adopt(found.comments);
    if (found.cursor !== null && found.cursor !== cursor)
      store.setCommentsCursor(link.projectId, found.cursor);
  }

  // ---- Items and events --------------------------------------------------------------

  async function linkItem(ctx: VerbContext, store: Store, link: LinkRow): Promise<LinkItem> {
    const structure = await structureOf(ctx, link.projectId);
    const states = store.states(link.projectId);
    const applied = store.applied(link.projectId);
    const resolved =
      applied?.resolved ?? resolve(DEFAULT_MAPPING, null, catalogueOf(store, link.projectId));
    const names = targetStateNames(resolved, states) ?? [];
    const undo = store.undo(link.projectId);
    const row = store.connection(link.connectionId);
    return {
      projectId: link.projectId,
      connectionId: link.connectionId,
      connectionLabel: row?.label ?? "",
      label: row ? labelOf(row) : "",
      kind: row?.kind ?? "",
      target: link.target,
      targetKey: link.targetKey,
      targetName: link.targetName,
      rule: link.rule,
      syncedAt: link.syncedAt,
      error: link.error,
      errorKind: link.errorKind,
      retryAt: link.retryAt,
      note: link.note,
      ...store.counts(link.projectId, link.connectionId),
      states: states.map(targetState),
      missingStates: structure
        ? [...new Set(names.filter((name) => !structure.states.includes(name)))]
        : [],
      description:
        structure?.fields.some((f) => f.name === "description" && f.type === "markdown") ?? true,
      mappingSet: applied?.document != null,
      undo: undo
        ? {
            at: undo.at,
            fields: undo.fields,
            labels: undo.fields.map(
              (name) => structure?.fields.find((f) => f.name === name)?.label || name,
            ),
            replaced: undo.replaced,
          }
        : null,
      agentsWrite: link.agentsWrite,
      unsent: store.unsentCount(link.projectId),
    };
  }

  const STATE_TEXT: Record<ConnectionRow["state"], string | null> = {
    ok: null,
    refused: "Key refused",
    unreadable: "The key can't be read",
    changed: "The command changed since you set it",
  };

  const connectionItem = (store: Store, row: ConnectionRow): Connection => {
    const kind = kindOf(row.kind);
    return {
      id: row.id,
      kind: row.kind,
      kindLabel: kind.label,
      label: row.label,
      account: row.account,
      canWrite: row.canWrite,
      values: row.values,
      hasSecret: row.hasSecret,
      rule: row.rule,
      writes: row.writes,
      intervalMinutes: kind.interval(connWith(row, null)) / MINUTE,
      state: row.state,
      stateText: STATE_TEXT[row.state],
      checkedAt: row.checkedAt,
      links: store.links(row.id).length,
      enriches: (() => {
        const conn = connWith(row, null);
        if (!kind.enriches?.(conn)) return null;
        return kind
          .catalogue(conn, { target: "", rule: {}, states: [] }, [])
          .map((e) => ({ name: e.name, label: e.label }));
      })(),
    };
  };

  async function publish(ctx: VerbContext, store: Store, projectId: string) {
    const link = store.link(projectId);
    if (link) emit(ctx, { type: "connectors.link", link: await linkItem(ctx, store, link) });
  }

  function publishConnection(ctx: VerbContext, store: Store, id: string) {
    const row = store.connection(id);
    if (row) emit(ctx, { type: "connectors.connection", connection: connectionItem(store, row) });
  }

  // ---- The poll ----------------------------------------------------------------------

  /** What a failed poll leaves behind (linear.md 5.2). */
  async function failed(
    ctx: VerbContext,
    store: Store,
    link: LinkRow,
    row: ConnectionRow,
    error: unknown,
  ) {
    const now = clock.now();
    const r = runtimeOf(link.projectId);
    if (error instanceof ConnectorError && error.kind === "key") {
      // No retries until the key is replaced; every link of the connection stops.
      const state =
        error instanceof CommandChanged
          ? "changed"
          : error instanceof KeyUnreadable
            ? "unreadable"
            : "refused";
      store.setState(row.id, state, iso(now));
      for (const other of store.links(row.id)) {
        store.setError(other.projectId, error.message, "key", null);
        runtimeOf(other.projectId).nextAt = Infinity;
        if (other.projectId !== link.projectId) await publish(ctx, store, other.projectId);
      }
      publishConnection(ctx, store, row.id);
      return;
    }
    const interval = kindOf(row.kind).interval(connWith(row, null));
    if (error instanceof ConnectorError && error.kind === "rate") {
      const retry = Math.max(error.retryAt ?? 0, now + interval);
      // The limit is the connection's: every link of it waits with this one.
      for (const other of store.links(row.id)) {
        const o = runtimeOf(other.projectId);
        o.nextAt = Math.max(o.nextAt, retry);
      }
      r.nextAt = retry;
      store.setError(
        link.projectId,
        `${error.message}; next sync at ${iso(retry)}`,
        "rate",
        iso(retry),
      );
      return;
    }
    r.failures += 1;
    r.nextAt = now + BACKOFF_MS[Math.min(r.failures, BACKOFF_MS.length) - 1]!;
    if (error instanceof ConnectorError) {
      const kind = error.kind === "value" ? "source" : error.kind;
      store.setError(link.projectId, error.message, kind, iso(r.nextAt));
    } else {
      // Not the source's doing (tickets refused an item, a bug here): said, logged, retried.
      const label = labelOf(row);
      const message = `dev-hub couldn't apply ${label}'s changes: ${messageOf(error)}`;
      console.error(`dev-hub: connectors' sync of project ${link.projectId} failed: ${message}`);
      store.setError(link.projectId, message, "source", iso(r.nextAt));
    }
  }

  /** The link, its connection and its kind as a sync works in them; throws as a poll would. */
  async function scopeOf(
    ctx: VerbContext,
    store: Store,
    link: LinkRow,
    row: ConnectionRow,
  ): Promise<Scope> {
    const kind = kindOf(row.kind);
    return { ctx, store, link, row, kind, conn: await connOf(ctx, row), label: labelOf(row) };
  }

  /**
   * One sync of one link: the first sync or the changed-since poll, the
   * entry read again when `entry` (the rule widened), and the daily check
   * when it is due. Never throws: a failure is on the link.
   */
  async function poll(projectId: string, entry = false): Promise<void> {
    if (!base || !running) return;
    const ctx = base;
    const store = createStore(ctx.db);
    const link = store.link(projectId);
    const row = link && store.connection(link.connectionId);
    if (!link || !row) return;
    const r = runtimeOf(projectId);
    const now = clock.now();
    r.attemptedAt = now;
    try {
      const s = await scopeOf(ctx, store, link, row);
      // The mapping changed since it was last applied: every followed ticket is read again first.
      const { applied: current, structure } = await mappingOf(ctx, projectId);
      const before = store.applied(projectId);
      if (!before || link.cursor === null) store.setApplied(projectId, current);
      // Without the structure nothing can be worked out: what was applied stays.
      else if (structure && differs(before, current)) await remap(s, before, current);
      // The same values from another document (a label, a reorder): nothing is asked.
      else if (structure && !sameDoc(before.document, current.document))
        store.setApplied(projectId, current);
      // Edits that waited on the network go first, so the reads below see them.
      await outbox.flush(ctx, store, projectId);
      let stale = false;
      const entered: string[] = [];
      if (link.cursor === null || entry) stale = await entrySync(s, entered);
      if (link.cursor !== null) stale = (await changedSync(s, link.cursor, entered)) || stale;
      await commentsSync(s, entered);
      if (link.checkedAt === null || now - Date.parse(link.checkedAt) >= DAY_MS) {
        await dailyCheck(s);
      } else if (stale) {
        // A state was added or renamed in the source: the next records read with the new list.
        await refreshStates(s.kind, s.conn, store, link);
      }
      // Unlinked meanwhile (it waits its turn in the queue, so only by a removed project).
      if (!store.link(projectId)) return;
      store.setSynced(projectId, iso(clock.now()));
      if (store.setState(row.id, "ok", iso(clock.now()))) publishConnection(ctx, store, row.id);
      r.failures = 0;
      r.nextAt = clock.now() + s.kind.interval(s.conn);
    } catch (error) {
      if (!store.link(projectId)) return;
      await failed(ctx, store, link, row, error);
    }
    await publish(ctx, store, projectId);
  }

  /** The links the timer polls: those whose connection is ok. */
  const polled = (store: Store) =>
    store.links().filter((l) => store.connection(l.connectionId)?.state === "ok");

  function arm(): void {
    clock.clearTimer(timer);
    timer = undefined;
    if (!running || !base) return;
    const times = polled(createStore(base.db)).map((l) => runtimeOf(l.projectId).nextAt);
    if (times.length === 0) return;
    timer = clock.setTimer(tick, Math.max(Math.min(...times) - clock.now(), 0));
  }

  function tick(): void {
    timer = undefined;
    if (!running || !base) return;
    const now = clock.now();
    for (const link of polled(createStore(base.db))) {
      const r = runtimeOf(link.projectId);
      if (r.nextAt > now) continue;
      // Until the poll sets its own next time, so the timer doesn't fire again meanwhile.
      r.nextAt = now + MINUTE;
      void serial(link.projectId, () => poll(link.projectId))
        .catch((error: unknown) =>
          console.error(`dev-hub: connectors' poll failed: ${messageOf(error)}`),
        )
        .finally(arm);
    }
    arm();
  }

  /** Tickets removed while connectors was off: their records are remembered as dropped. */
  async function reconcile(ctx: VerbContext): Promise<void> {
    const store = createStore(ctx.db);
    const { projects } = await call<{ projects: { id: string }[] }>(ctx, "projects.list", {
      includeHidden: true,
    });
    const present = new Set(projects.map((p) => p.id));
    for (const link of store.links()) {
      if (!present.has(link.projectId)) store.removeLink(link.projectId, true);
    }
    for (const projectId of store.recordProjects()) {
      if (!present.has(projectId)) {
        store.removeLink(projectId, true);
        continue;
      }
      const { tickets } = await call<{ tickets: { id: string }[] }>(ctx, "tickets.list", {
        projectId,
        category: "all",
      });
      const ids = new Set(tickets.map((t) => t.id));
      for (const record of store.records(projectId)) {
        if (!ids.has(record.ticketId)) {
          if (!record.dropped) store.dropTicket(record.ticketId);
          store.dropTicketUnsent(record.ticketId);
        }
      }
    }
  }

  /** A ConnectorError as a verb's failure; a refused key is recorded on its connection. */
  function refuse(ctx: VerbContext, error: unknown, connectionId?: string): never {
    if (!(error instanceof ConnectorError)) throw error;
    if (connectionId !== undefined && error.kind === "key" && !(error instanceof KeyUnreadable)) {
      const store = createStore(ctx.db);
      const state = error instanceof CommandChanged ? "changed" : "refused";
      if (store.setState(connectionId, state, iso(clock.now())))
        publishConnection(ctx, store, connectionId);
    }
    throw new VerbFailure(error.message);
  }

  /** `value` with the link's secret replaced wherever it is (a record's text, a ticket's). */
  async function scrub<T>(projectId: string, value: T): Promise<T> {
    const ctx = hub();
    const store = createStore(ctx.db);
    const link = store.link(projectId);
    const row = link && store.connection(link.connectionId);
    if (!row?.hasSecret) return value;
    let secret: string;
    try {
      const held = await ctx.secrets!.read(row.id);
      if (!held) return value;
      secret = held.reveal();
    } catch {
      return value;
    }
    return JSON.parse(JSON.stringify(value).replaceAll(secret, "[secret]")) as T;
  }

  const shared = {
    clock,
    hub,
    serial,
    call,
    emit,
    kindOf,
    labelOf,
    connOf,
    connWith,
    linkOf,
    scopeOf,
    apply,
    publish,
    publishConnection,
    catalogueOf,
    mappingOf,
    structureOf,
    getAll,
    adoptComments,
    refreshStates,
  };
  const outbox = createOutbox(shared);

  return {
    shared,
    onReset: (hook: (connectionId: string) => void) => void resets.add(hook),
    kinds: () => [...kinds.values()],
    kindOf,
    labelOf,
    /** The start hook: every link syncs now (what changed while dev-hub was stopped arrives). */
    start(ctx: VerbContext): void {
      running = true;
      base = ctx;
      starting = reconcile(ctx)
        .catch((error: unknown) =>
          console.error(`dev-hub: connectors couldn't check its tickets: ${messageOf(error)}`),
        )
        .finally(tick);
    },

    /** The stop hook: ends the timer and waits for the syncs under way; a later `start` begins afresh. */
    async stop(): Promise<void> {
      running = false;
      clock.clearTimer(timer);
      timer = undefined;
      await Promise.allSettled([starting, ...[...runtimes.values()].map((r) => r.queue)]);
      runtimes.clear();
      samples.clear();
      base = undefined;
    },

    /** The context the feature started with, while it runs (for `offers`). */
    running: () => (running ? base : undefined),
    now: () => clock.now(),
    connectionItem,
    connWith,
    refuse,
    scrub,

    /** A connection's targets with their states, asked now. */
    async targets(connectionId: string) {
      const ctx = hub();
      const store = createStore(ctx.db);
      const row = store.connection(connectionId);
      if (!row) throw new VerbFailure(`there is no connection ${connectionId}`);
      try {
        const raw = await kindOf(row.kind).targets(await connOf(ctx, row));
        return raw.map((t) => ({
          id: t.id,
          key: t.key ?? t.name,
          name: t.name,
          mapped: mapStates(t.states ?? []),
        }));
      } catch (error) {
        return refuse(ctx, error, connectionId);
      }
    },

    /** After a key or setup change: the connection's links sync now, and check by id (5.1). */
    reset(connectionId: string): void {
      for (const hook of resets) hook(connectionId);
      if (!base || !running) return;
      const store = createStore(base.db);
      for (const link of store.links(connectionId)) {
        const r = runtimeOf(link.projectId);
        r.failures = 0;
        r.nextAt = 0;
        store.setChecked(link.projectId, null, link.note);
      }
      tick();
    },

    /**
     * After connectors.link: the catalogue (the kind's, or from a few samples
     * when it has no fixed one), then the first sync, waited for. Its failure
     * is on the link.
     */
    async linked(projectId: string): Promise<void> {
      const ctx = hub();
      await serial(projectId, async () => {
        const store = createStore(ctx.db);
        const link = store.link(projectId)!;
        const row = store.connection(link.connectionId)!;
        try {
          const kind = kindOf(row.kind);
          const conn = await connOf(ctx, row);
          const k = linkOf(store, link);
          let entries = kind.catalogue(conn, k, []);
          if (entries.length === 0)
            entries = kind.catalogue(conn, k, (await kind.samples(conn, k, SAMPLES)).records);
          store.saveCatalogue(projectId, entries, []);
          ctx.reoffer?.("mapping", projectId);
        } catch {
          // The poll below meets the same failure and puts it on the link.
        }
        await poll(projectId);
      });
      arm();
    },

    /** After connectors.configure: the entry read again, so a wider rule brings more records in. */
    async configured(projectId: string): Promise<void> {
      hub();
      samples.delete(projectId);
      await serial(projectId, () => poll(projectId, true));
      arm();
    },

    /** connectors.sync: one sync now, in the link's turn; refused right after another. */
    async syncNow(projectId: string): Promise<void> {
      hub();
      const wait = SYNC_GAP_MS - (clock.now() - runtimeOf(projectId).attemptedAt);
      if (wait > 0) {
        throw new VerbFailure(
          `this project synced a moment ago; try again in ${Math.ceil(wait / 1000)} seconds`,
        );
      }
      // Marked at once, so a second call made before this one's turn is refused too.
      runtimeOf(projectId).attemptedAt = clock.now();
      await serial(projectId, () => poll(projectId));
      arm();
    },

    /** connectors.unlink: in the link's turn, every ticket in step is detached with the day. */
    async unlink(projectId: string): Promise<void> {
      const ctx = hub();
      await serial(projectId, async () => {
        const store = createStore(ctx.db);
        const link = store.link(projectId);
        const row = link && store.connection(link.connectionId);
        if (!link) return;
        const live = store
          .records(projectId, link.connectionId)
          .filter((r) => !r.dropped && !r.gone);
        const note = `Unlinked ${iso(clock.now()).slice(0, 10)}`;
        await detachAll(
          ctx,
          store,
          projectId,
          live.map((r) => ({ sourceId: `${link.connectionId}:${r.recordId}`, note })),
          row ? labelOf(row) : "the source",
        );
        // The records stay known (detached, or dropped by the person) for a re-link.
        store.removeLink(projectId, false);
      });
      samples.delete(projectId);
      const r = runtimeOf(projectId);
      r.failures = 0;
      r.nextAt = 0;
      emit(ctx, { type: "connectors.unlinked", projectId });
      arm();
    },

    /** The project is gone from dev-hub: its link is dropped, in its turn; tickets are tickets' own. */
    async forget(ctx: VerbContext, projectId: string): Promise<void> {
      const store = createStore(ctx.db);
      const link = store.link(projectId);
      const kept = new Set(store.unsent(projectId).map((u) => u.ticketId));
      await serial(projectId, async () => store.removeLink(projectId, true));
      for (const ticketId of kept) outbox.publishUnsent(ctx, store, projectId, ticketId);
      if (!link) return;
      samples.delete(projectId);
      emit(ctx, { type: "connectors.unlinked", projectId });
      publishConnection(ctx, store, link.connectionId);
      arm();
    },

    /** A link's item as it reads now; undefined when the project isn't linked. */
    async item(ctx: VerbContext, projectId: string): Promise<LinkItem | undefined> {
      const store = createStore(ctx.db);
      const link = store.link(projectId);
      return link ? linkItem(ctx, store, link) : undefined;
    },

    /**
     * The mapping or the structure changed (`hub.customised`): when what
     * applies differs from what was applied, a sync in the link's turn
     * re-reads every followed ticket under it; otherwise only the item again.
     */
    async customised(ctx: VerbContext, projectId: string): Promise<void> {
      const store = createStore(ctx.db);
      if (!store.link(projectId)) return;
      const synced = await serial(projectId, async () => {
        const before = store.applied(projectId);
        const { applied, structure } = await mappingOf(ctx, projectId);
        if (!running || !before || !structure || !differs(before, applied)) return false;
        await poll(projectId);
        return true;
      });
      if (synced) arm();
      else await publish(ctx, store, projectId);
    },

    mappingOf,
    catalogueOf: (ctx: VerbContext, projectId: string) =>
      catalogueOf(createStore(ctx.db), projectId),

    /**
     * Up to five of the target's latest open records the rule takes, or its
     * latest open ones when none match; cached for ten minutes, scrubbed of
     * the secret. With `refresh` the link's catalogue is written again from
     * them (6.2): a name the mapping uses that they no longer hold is kept,
     * marked not latest. Throws a ConnectorError.
     */
    async samples(projectId: string, refresh: boolean, uses: readonly string[]): Promise<Samples> {
      const ctx = hub();
      const store = createStore(ctx.db);
      const link = store.link(projectId);
      const row = link && store.connection(link.connectionId);
      if (!link || !row) throw new VerbFailure(`project ${projectId} isn't linked to a source`);
      const cached = samples.get(projectId);
      if (cached && !refresh && clock.now() - cached.readAt < SAMPLES_MS) return cached;
      const s = await scopeOf(ctx, store, link, row);
      const k = linkOf(store, link);
      const read = await s.kind.samples(s.conn, k, SAMPLES);
      if (read.records.length === 0 && !(await refreshStates(s.kind, s.conn, store, link)))
        throw new TargetGone(`The connection no longer lists ${link.targetKey}`);
      const secret = (await s.conn.secret())?.reveal();
      const scrubbed = secret
        ? (JSON.parse(
            JSON.stringify(read.records).replaceAll(secret, "[secret]"),
          ) as SourceRecord[])
        : read.records;
      if (refresh) {
        const fresh = s.kind.catalogue(s.conn, k, scrubbed);
        const old = store.catalogue(projectId);
        const kept = old.filter(
          (e) => uses.includes(e.name) && !fresh.some((f) => f.name === e.name),
        );
        store.saveCatalogue(projectId, fresh, kept);
        ctx.reoffer?.("mapping", projectId);
      }
      const out: Samples = { records: scrubbed, readAt: clock.now(), fallback: read.fallback };
      samples.set(projectId, out);
      return out;
    },

    /**
     * connectors.undoMapping (ticket-integrations.md 9.2): the earlier
     * document back, a re-read under it, then each kept value written back
     * where its field is dev-hub's again. Returns how many were restored and skipped.
     */
    async undoMapping(projectId: string): Promise<{ restored: number; skipped: number }> {
      const ctx = hub();
      const store = createStore(ctx.db);
      const row = store.undo(projectId);
      if (!store.link(projectId))
        throw new VerbFailure(`project ${projectId} isn't linked to a source`);
      if (!row) throw new VerbFailure("there is no mapping change to undo");
      const customise = (document: Record<string, unknown> | null) =>
        call(ctx, "hub.customise", {
          project: projectId,
          feature: FEATURE,
          name: "mapping",
          document,
        });
      const now = store.applied(projectId)?.document ?? null;
      await customise(row.previous);
      await serial(projectId, () => poll(projectId));
      arm();
      if (!sameDoc(store.applied(projectId)?.document, row.previous)) {
        // The source couldn't be read: the mapping goes back to what applies, and the way back stays.
        const error = store.link(projectId)?.error ?? "try again";
        await customise(now);
        store.setUndo(projectId, row);
        await publish(ctx, store, projectId);
        throw new VerbFailure(`nothing was undone: the tickets couldn't be read again (${error})`);
      }
      const owned = ownedFields(store.applied(projectId)!.resolved);
      let restored = 0;
      let skipped = 0;
      // One value at a time: a value its field no longer takes skips only itself.
      for (const k of row.kept) {
        if (owned.includes(k.field)) continue;
        try {
          await call(ctx, "tickets.setFields", {
            projectId,
            ticketId: k.ticketId,
            fields: { [k.field]: k.value },
          });
          restored += 1;
        } catch {
          skipped += 1;
        }
      }
      // The re-read under the earlier document kept its own way back (a redo); this one is spent.
      if (JSON.stringify(store.undo(projectId)) === JSON.stringify(row)) store.dropUndo(projectId);
      await publish(ctx, store, projectId);
      return { restored, skipped };
    },

    push: (input: Parameters<typeof outbox.push>[0]) => outbox.push(input),
    unsent: (ctx: VerbContext, projectId: string, ticketId?: string) =>
      outbox.unsent(ctx, projectId, ticketId),
    sendUnsent: (projectId: string, id: string) => outbox.sendUnsent(projectId, id),
    dropUnsent: (ctx: VerbContext, projectId: string, id: string) =>
      outbox.dropUnsent(ctx, projectId, id),

    /** A ticket removed: its unsent edits go with it, and the link's counts change. */
    async ticketRemoved(ctx: VerbContext, ticketId: string): Promise<void> {
      const store = createStore(ctx.db);
      for (const projectId of new Set(store.dropTicketUnsent(ticketId))) {
        outbox.publishUnsent(ctx, store, projectId, ticketId);
      }
      for (const projectId of store.dropTicket(ticketId)) await publish(ctx, store, projectId);
    },

    publishConnection: (ctx: VerbContext, id: string) =>
      publishConnection(ctx, createStore(ctx.db), id),
    arm,
  };
}

export type Sync = ReturnType<typeof createSync>;
export type { Values };
