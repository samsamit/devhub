// connectors' tables (docs/specs/connectors.md 2, linear.md 10.4) behind one
// small synchronous API. No secret, and no part of one, is in any table: a
// connection row says only whether dev-hub holds one and whether it worked.
// Records keep the connection they came from, so a project that switched
// source never mixes two connections' ids.

import type { DatabaseSync } from "@dev-hub/core";
import type { CatalogueEntry, SetupField, SetupValue } from "./kind.ts";
import { enrichMigration } from "./enrich-store.ts";
import type { Resolved } from "./mapping.ts";

export const migrations = [
  {
    id: "001-create-connectors",
    sql: `CREATE TABLE connectors_connections (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      label TEXT NOT NULL,
      setup TEXT NOT NULL,
      learned TEXT NOT NULL,
      account TEXT NOT NULL,
      can_write INTEGER,
      writes TEXT NOT NULL,
      rule TEXT NOT NULL,
      has_secret INTEGER NOT NULL,
      pin TEXT,
      state TEXT NOT NULL DEFAULT 'ok',
      checked_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE connectors_links (
      project_id TEXT PRIMARY KEY,
      connection_id TEXT NOT NULL REFERENCES connectors_connections(id),
      target TEXT NOT NULL,
      target_key TEXT NOT NULL,
      target_name TEXT NOT NULL,
      rule TEXT NOT NULL,
      cursor TEXT,
      comments_cursor TEXT,
      checked_at TEXT,
      synced_at TEXT,
      error TEXT,
      error_kind TEXT,
      retry_at TEXT,
      note TEXT,
      applied TEXT,
      agents_write INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE TABLE connectors_states (
      project_id TEXT NOT NULL,
      rank INTEGER NOT NULL,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      slug TEXT NOT NULL,
      kind_id TEXT,
      PRIMARY KEY (project_id, rank)
    );
    CREATE TABLE connectors_records (
      project_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      record_id TEXT NOT NULL,
      ticket_id TEXT NOT NULL,
      key TEXT NOT NULL,
      target_key TEXT NOT NULL,
      version TEXT NOT NULL,
      category TEXT NOT NULL,
      dropped INTEGER NOT NULL DEFAULT 0,
      gone INTEGER NOT NULL DEFAULT 0,
      seen TEXT,
      PRIMARY KEY (project_id, connection_id, record_id)
    );
    CREATE INDEX connectors_records_ticket ON connectors_records (ticket_id);
    CREATE TABLE connectors_catalogue (
      project_id TEXT NOT NULL,
      name TEXT NOT NULL,
      label TEXT NOT NULL,
      type TEXT NOT NULL,
      words TEXT NOT NULL,
      latest INTEGER NOT NULL DEFAULT 1,
      rank INTEGER NOT NULL,
      PRIMARY KEY (project_id, name)
    );
    CREATE TABLE connectors_undo (
      project_id TEXT PRIMARY KEY,
      at TEXT NOT NULL,
      previous TEXT,
      next TEXT,
      fields TEXT NOT NULL,
      replaced INTEGER NOT NULL,
      kept TEXT NOT NULL
    );
    CREATE TABLE connectors_outbox (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      ticket_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      record_id TEXT NOT NULL,
      key TEXT NOT NULL,
      change TEXT NOT NULL,
      before TEXT NOT NULL,
      author TEXT NOT NULL,
      status TEXT NOT NULL,
      reason TEXT NOT NULL,
      at TEXT NOT NULL,
      tried_at TEXT
    );
    CREATE INDEX connectors_outbox_ticket ON connectors_outbox (ticket_id, at);
    CREATE INDEX connectors_outbox_project ON connectors_outbox (project_id, at);`,
  },
  enrichMigration,
];

/** What an edit changes of a synced ticket (tickets' `SourceChange`). */
export type Change = {
  title?: string;
  state?: string;
  fields?: Record<string, string | null>;
  comment?: string;
};

/** A ticket's title, state and owned field values: as it showed, or as a record gave them. */
export type Values = { title: string; state: string; fields: Record<string, string | null> };

/** Who made an edit, as tickets says it (its comment author). */
export type Writer = { kind: string; title?: string; sessionId?: string };

export type UnsentStatus = "waiting" | "refused" | "conflict" | "detached";

/** An edit that didn't go out (slice 2's outbox): kept until it goes out or is dropped. */
export type UnsentRow = {
  id: string;
  projectId: string;
  ticketId: string;
  connectionId: string;
  recordId: string;
  key: string;
  change: Change;
  /** What the ticket showed when the edit was made. */
  before: Values;
  author: Writer;
  status: UnsentStatus;
  reason: string;
  at: string;
  triedAt: string | null;
};

/** The parts a change names: title, state, field names, comments. */
export const partsOf = (c: Change) => [
  ...(c.title !== undefined ? ["title"] : []),
  ...(c.state !== undefined ? ["state"] : []),
  ...Object.keys(c.fields ?? {}),
  ...(c.comment !== undefined ? ["comments"] : []),
];

/** The mapping a link last applied: what syncs use until a change is re-read. */
export type Applied = {
  resolved: Resolved;
  /** The document in force then; null where the project had set none. */
  document: Record<string, unknown> | null;
  /** Whether the project has a comment thread, and whether agents may write. */
  writes?: { thread: boolean; agents: boolean };
};

/** One value a mapping change replaced: the ticket's field as it was. */
export type Kept = { ticketId: string; field: string; value: string | null };

/** The way back from the last mapping change (ticket-integrations.md 9.2). */
export type UndoRow = {
  at: string;
  previous: Record<string, unknown> | null;
  next: Record<string, unknown> | null;
  fields: string[];
  replaced: number;
  kept: Kept[];
};

export type ConnectionState = "ok" | "refused" | "unreadable" | "changed";

export type ConnectionRow = {
  id: string;
  kind: string;
  label: string;
  values: Record<string, SetupValue>;
  learned: Record<string, unknown>;
  account: string;
  canWrite: boolean | null;
  writes: string[];
  rule: SetupField[];
  hasSecret: boolean;
  /** A Custom command file's SHA-256 when the person set or confirmed it. */
  pin: string | null;
  state: ConnectionState;
  checkedAt: string;
};

export type ErrorKind = "key" | "rate" | "network" | "source";

export type LinkRow = {
  projectId: string;
  connectionId: string;
  target: string;
  targetKey: string;
  targetName: string;
  rule: Record<string, string | boolean>;
  /** The kind's opaque cursor; null before the first sync. */
  cursor: string | null;
  commentsCursor: string | null;
  /** When the daily check last ran, by dev-hub's clock. */
  checkedAt: string | null;
  syncedAt: string | null;
  error: string | null;
  errorKind: ErrorKind | null;
  retryAt: string | null;
  note: string | null;
  agentsWrite: boolean;
};

export type StateRow = {
  name: string;
  category: "open" | "done";
  slug: string;
  id: string | null;
};

/** A record dev-hub follows (or did): which ticket it became, and how it stands. */
export type RecordRow = {
  connectionId: string;
  recordId: string;
  ticketId: string;
  key: string;
  targetKey: string;
  category: string;
  /** The person removed the ticket: the record doesn't come back. */
  dropped: boolean;
  /** The ticket is detached: the record left (deleted, moved, no longer returned). */
  gone: boolean;
  /** What the record last gave its ticket. */
  seen: Values | null;
};

export type CatalogueRow = CatalogueEntry & { latest: boolean };

const json = (v: unknown) => JSON.stringify(v);
const parse = <T>(v: string | null): T | null => (v === null ? null : (JSON.parse(v) as T));

const CONNECTION = `id, kind, label, setup, learned, account, can_write AS canWrite, writes, rule,
  has_secret AS hasSecret, pin, state, checked_at AS checkedAt`;
type RawConnection = Omit<
  ConnectionRow,
  "values" | "learned" | "writes" | "rule" | "canWrite" | "hasSecret"
> & {
  setup: string;
  learned: string;
  writes: string;
  rule: string;
  canWrite: number | null;
  hasSecret: number;
};
const toConnection = ({ setup, ...r }: RawConnection): ConnectionRow => ({
  ...r,
  values: JSON.parse(setup) as ConnectionRow["values"],
  learned: JSON.parse(r.learned) as ConnectionRow["learned"],
  writes: JSON.parse(r.writes) as string[],
  rule: JSON.parse(r.rule) as SetupField[],
  canWrite: r.canWrite === null ? null : r.canWrite === 1,
  hasSecret: r.hasSecret === 1,
});

const LINK = `project_id AS projectId, connection_id AS connectionId, target, target_key AS targetKey,
  target_name AS targetName, rule, cursor, comments_cursor AS commentsCursor, checked_at AS checkedAt,
  synced_at AS syncedAt, error, error_kind AS errorKind, retry_at AS retryAt, note,
  agents_write AS agentsWrite`;
type RawLink = Omit<LinkRow, "agentsWrite" | "rule"> & { agentsWrite: number; rule: string };
const toLink = (r: RawLink): LinkRow => ({
  ...r,
  rule: JSON.parse(r.rule) as LinkRow["rule"],
  agentsWrite: r.agentsWrite === 1,
});

const RECORD = `connection_id AS connectionId, record_id AS recordId, ticket_id AS ticketId, key,
  target_key AS targetKey, category, dropped, gone, seen`;
type RawRecord = Omit<RecordRow, "dropped" | "gone" | "seen"> & {
  dropped: number;
  gone: number;
  seen: string | null;
};
const toRecord = (r: RawRecord): RecordRow => ({
  ...r,
  dropped: r.dropped === 1,
  gone: r.gone === 1,
  seen: parse<Values>(r.seen),
});

type RawUnsent = {
  id: string;
  project_id: string;
  ticket_id: string;
  connection_id: string;
  record_id: string;
  key: string;
  change: string;
  before: string;
  author: string;
  status: UnsentStatus;
  reason: string;
  at: string;
  tried_at: string | null;
};
const toUnsent = (r: RawUnsent): UnsentRow => ({
  id: r.id,
  projectId: r.project_id,
  ticketId: r.ticket_id,
  connectionId: r.connection_id,
  recordId: r.record_id,
  key: r.key,
  change: JSON.parse(r.change) as Change,
  before: JSON.parse(r.before) as Values,
  author: JSON.parse(r.author) as Writer,
  status: r.status,
  reason: r.reason,
  at: r.at,
  triedAt: r.tried_at,
});

export function createStore(db: DatabaseSync) {
  const run = (sql: string, ...args: (string | number | null)[]) => db.prepare(sql).run(...args);
  const all = <T>(sql: string, ...args: (string | number | null)[]) =>
    db.prepare(sql).all(...args) as T[];
  const one = <T>(sql: string, ...args: (string | number | null)[]) =>
    db.prepare(sql).get(...args) as T | undefined;
  const store = {
    connections: () =>
      all<RawConnection>(`SELECT ${CONNECTION} FROM connectors_connections ORDER BY label, id`).map(
        toConnection,
      ),
    connection(id: string): ConnectionRow | undefined {
      const found = one<RawConnection>(
        `SELECT ${CONNECTION} FROM connectors_connections WHERE id = ?`,
        id,
      );
      return found ? toConnection(found) : undefined;
    },
    /** Stores or replaces a connection as a check just described it; its state is ok again. */
    saveConnection(c: Omit<ConnectionRow, "state">): void {
      run(
        `INSERT INTO connectors_connections (id, kind, label, setup, learned, account, can_write,
           writes, rule, has_secret, pin, state, checked_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ok', ?, ?)
         ON CONFLICT (id) DO UPDATE SET label = excluded.label, setup = excluded.setup,
           learned = excluded.learned, account = excluded.account, can_write = excluded.can_write,
           writes = excluded.writes, rule = excluded.rule, has_secret = excluded.has_secret,
           pin = excluded.pin, state = 'ok', checked_at = excluded.checked_at`,
        c.id,
        c.kind,
        c.label,
        json(c.values),
        json(c.learned),
        c.account,
        c.canWrite === null ? null : c.canWrite ? 1 : 0,
        json(c.writes),
        json(c.rule),
        c.hasSecret ? 1 : 0,
        c.pin,
        c.checkedAt,
        c.checkedAt,
      );
    },
    /** Returns whether the state changed. */
    setState: (id: string, state: ConnectionState, at: string): boolean =>
      run(
        "UPDATE connectors_connections SET state = ?, checked_at = ? WHERE id = ? AND state <> ?",
        state,
        at,
        id,
        state,
      ).changes > 0,
    removeConnection: (id: string) =>
      void run("DELETE FROM connectors_connections WHERE id = ?", id),

    links: (connectionId?: string) =>
      (connectionId === undefined
        ? all<RawLink>(`SELECT ${LINK} FROM connectors_links ORDER BY created_at`)
        : all<RawLink>(
            `SELECT ${LINK} FROM connectors_links WHERE connection_id = ? ORDER BY created_at`,
            connectionId,
          )
      ).map(toLink),
    link(projectId: string): LinkRow | undefined {
      const found = one<RawLink>(
        `SELECT ${LINK} FROM connectors_links WHERE project_id = ?`,
        projectId,
      );
      return found ? toLink(found) : undefined;
    },
    addLink(
      l: Pick<
        LinkRow,
        | "projectId"
        | "connectionId"
        | "target"
        | "targetKey"
        | "targetName"
        | "rule"
        | "agentsWrite"
      >,
      at: string,
    ): void {
      run(
        `INSERT INTO connectors_links (project_id, connection_id, target, target_key, target_name,
           rule, agents_write, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        l.projectId,
        l.connectionId,
        l.target,
        l.targetKey,
        l.targetName,
        json(l.rule),
        l.agentsWrite ? 1 : 0,
        at,
      );
    },
    setAgentsWrite: (projectId: string, on: boolean) =>
      void run(
        "UPDATE connectors_links SET agents_write = ? WHERE project_id = ?",
        on ? 1 : 0,
        projectId,
      ),
    setCommentsCursor: (projectId: string, cursor: string | null) =>
      void run(
        "UPDATE connectors_links SET comments_cursor = ? WHERE project_id = ?",
        cursor,
        projectId,
      ),
    setRule: (projectId: string, rule: LinkRow["rule"]) =>
      void run("UPDATE connectors_links SET rule = ? WHERE project_id = ?", json(rule), projectId),
    setCursor: (projectId: string, cursor: string | null) =>
      void run("UPDATE connectors_links SET cursor = ? WHERE project_id = ?", cursor, projectId),
    setChecked: (projectId: string, at: string | null, note: string | null) =>
      void run(
        "UPDATE connectors_links SET checked_at = ?, note = ? WHERE project_id = ?",
        at,
        note,
        projectId,
      ),
    setNote: (projectId: string, note: string | null) =>
      void run("UPDATE connectors_links SET note = ? WHERE project_id = ?", note, projectId),
    /** A sync that worked: no error left. */
    setSynced: (projectId: string, at: string) =>
      void run(
        `UPDATE connectors_links SET synced_at = ?, error = NULL, error_kind = NULL, retry_at = NULL
         WHERE project_id = ?`,
        at,
        projectId,
      ),
    setError: (projectId: string, error: string, kind: ErrorKind, retryAt: string | null) =>
      void run(
        "UPDATE connectors_links SET error = ?, error_kind = ?, retry_at = ? WHERE project_id = ?",
        error,
        kind,
        retryAt,
        projectId,
      ),
    applied: (projectId: string): Applied | null =>
      parse<Applied>(
        one<{ applied: string | null }>(
          "SELECT applied FROM connectors_links WHERE project_id = ?",
          projectId,
        )?.applied ?? null,
      ),
    setApplied: (projectId: string, applied: Applied) =>
      void run(
        "UPDATE connectors_links SET applied = ? WHERE project_id = ?",
        json(applied),
        projectId,
      ),

    undo(projectId: string): UndoRow | null {
      const row = one<Record<string, string | number | null>>(
        "SELECT * FROM connectors_undo WHERE project_id = ?",
        projectId,
      );
      if (!row) return null;
      return {
        at: row.at as string,
        previous: parse(row.previous as string | null),
        next: parse(row.next as string | null),
        fields: JSON.parse(row.fields as string) as string[],
        replaced: row.replaced as number,
        kept: JSON.parse(row.kept as string) as Kept[],
      };
    },
    /** Replaces the project's undo: one level, the last change. */
    setUndo: (projectId: string, u: UndoRow) =>
      void run(
        `INSERT INTO connectors_undo (project_id, at, previous, next, fields, replaced, kept)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (project_id) DO UPDATE SET at = excluded.at, previous = excluded.previous,
           next = excluded.next, fields = excluded.fields, replaced = excluded.replaced,
           kept = excluded.kept`,
        projectId,
        u.at,
        u.previous === null ? null : json(u.previous),
        u.next === null ? null : json(u.next),
        json(u.fields),
        u.replaced,
        json(u.kept),
      ),
    dropUndo: (projectId: string) =>
      void run("DELETE FROM connectors_undo WHERE project_id = ?", projectId),

    /** Per target key, how many of the project's tickets are detached (a re-link brings them back). */
    detached(projectId: string): Record<string, number> {
      const out: Record<string, number> = {};
      for (const r of store.records(projectId)) {
        if (r.gone && !r.dropped) out[r.targetKey] = (out[r.targetKey] ?? 0) + 1;
      }
      return out;
    },

    /**
     * Drops a link with its states and catalogue; with `records`, the records
     * it knew too (the project is gone). Kept, they let a re-link re-attach
     * detached tickets and keep removed ones away. Tickets are not ours to touch.
     */
    removeLink(projectId: string, records: boolean): void {
      const tables = ["undo", "states", "catalogue", "links"];
      for (const table of records ? ["records", "outbox", ...tables] : tables)
        run(`DELETE FROM connectors_${table} WHERE project_id = ?`, projectId);
    },

    states: (projectId: string) =>
      all<StateRow>(
        `SELECT name, category, slug, kind_id AS id FROM connectors_states
         WHERE project_id = ? ORDER BY rank`,
        projectId,
      ),
    /** Replaces the target's states as last read, in workflow order. */
    saveStates(projectId: string, states: readonly StateRow[]): void {
      run("DELETE FROM connectors_states WHERE project_id = ?", projectId);
      states.forEach((s, rank) =>
        run(
          `INSERT INTO connectors_states (project_id, rank, name, category, slug, kind_id)
           VALUES (?, ?, ?, ?, ?, ?)`,
          projectId,
          rank,
          s.name,
          s.category,
          s.slug,
          s.id,
        ),
      );
    },

    catalogue: (projectId: string): CatalogueRow[] =>
      all<{ name: string; label: string; type: string; words: string; latest: number }>(
        `SELECT name, label, type, words, latest FROM connectors_catalogue
         WHERE project_id = ? ORDER BY rank`,
        projectId,
      ).map((r) => ({
        ...r,
        type: r.type as CatalogueEntry["type"],
        words: JSON.parse(r.words) as string[],
        latest: r.latest === 1,
      })),
    /** Replaces the link's catalogue: `entries` are the latest; `kept` stay, marked not latest. */
    saveCatalogue(
      projectId: string,
      entries: readonly CatalogueEntry[],
      kept: readonly CatalogueEntry[],
    ): void {
      run("DELETE FROM connectors_catalogue WHERE project_id = ?", projectId);
      const rows = [
        ...entries.map((e) => ({ ...e, latest: true })),
        ...kept.map((e) => ({ ...e, latest: false })),
      ].filter((e, i, list) => list.findIndex((x) => x.name === e.name) === i);
      rows.forEach((e, rank) =>
        run(
          `INSERT INTO connectors_catalogue (project_id, name, label, type, words, latest, rank)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          projectId,
          e.name,
          e.label,
          e.type,
          json(e.words),
          e.latest ? 1 : 0,
          rank,
        ),
      );
    },

    /** The projects connectors knows records of, linked or not. */
    recordProjects: () =>
      all<{ id: string }>("SELECT DISTINCT project_id AS id FROM connectors_records").map(
        (r) => r.id,
      ),
    record(projectId: string, connectionId: string, recordId: string): RecordRow | undefined {
      const found = one<RawRecord>(
        `SELECT ${RECORD} FROM connectors_records
         WHERE project_id = ? AND connection_id = ? AND record_id = ?`,
        projectId,
        connectionId,
        recordId,
      );
      return found ? toRecord(found) : undefined;
    },
    /** A project's records, of one connection when given. */
    records: (projectId: string, connectionId?: string) =>
      (connectionId === undefined
        ? all<RawRecord>(
            `SELECT ${RECORD} FROM connectors_records WHERE project_id = ? ORDER BY rowid`,
            projectId,
          )
        : all<RawRecord>(
            `SELECT ${RECORD} FROM connectors_records
             WHERE project_id = ? AND connection_id = ? ORDER BY rowid`,
            projectId,
            connectionId,
          )
      ).map(toRecord),
    /** A record as just adopted: followed, in step. A dropped one stays dropped. */
    saveRecord(projectId: string, r: Omit<RecordRow, "dropped" | "gone">, version: string): void {
      run(
        `INSERT INTO connectors_records (project_id, connection_id, record_id, ticket_id, key,
           target_key, version, category, seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (project_id, connection_id, record_id) DO UPDATE SET
           ticket_id = excluded.ticket_id, key = excluded.key, target_key = excluded.target_key,
           version = excluded.version, category = excluded.category, seen = excluded.seen, gone = 0`,
        projectId,
        r.connectionId,
        r.recordId,
        r.ticketId,
        r.key,
        r.targetKey,
        version,
        r.category,
        r.seen === null ? null : json(r.seen),
      );
    },
    /** The record a ticket is, in this project. */
    recordOfTicket(projectId: string, ticketId: string): RecordRow | undefined {
      const found = one<RawRecord>(
        `SELECT ${RECORD} FROM connectors_records WHERE project_id = ? AND ticket_id = ?`,
        projectId,
        ticketId,
      );
      return found ? toRecord(found) : undefined;
    },
    setGone: (projectId: string, connectionId: string, recordId: string) =>
      void run(
        `UPDATE connectors_records SET gone = 1
         WHERE project_id = ? AND connection_id = ? AND record_id = ?`,
        projectId,
        connectionId,
        recordId,
      ),
    /** The person removed a ticket: its record is remembered as dropped. Returns the projects touched. */
    dropTicket: (ticketId: string) =>
      all<{ project_id: string }>(
        `UPDATE connectors_records SET dropped = 1 WHERE ticket_id = ? AND dropped = 0
         RETURNING project_id`,
        ticketId,
      ).map((r) => r.project_id),
    counts: (projectId: string, connectionId: string) =>
      one<{ tickets: number; detached: number }>(
        `SELECT COALESCE(SUM(gone = 0), 0) AS tickets, COALESCE(SUM(gone = 1), 0) AS detached
         FROM connectors_records WHERE project_id = ? AND connection_id = ? AND dropped = 0`,
        projectId,
        connectionId,
      )!,

    /** Unsent edits, oldest first: a project's, or one ticket's. */
    unsent: (projectId: string, ticketId?: string) =>
      (ticketId === undefined
        ? all<RawUnsent>(
            "SELECT * FROM connectors_outbox WHERE project_id = ? ORDER BY at, rowid",
            projectId,
          )
        : all<RawUnsent>(
            "SELECT * FROM connectors_outbox WHERE project_id = ? AND ticket_id = ? ORDER BY at, rowid",
            projectId,
            ticketId,
          )
      ).map(toUnsent),
    unsentOne(id: string): UnsentRow | undefined {
      const found = one<RawUnsent>("SELECT * FROM connectors_outbox WHERE id = ?", id);
      return found ? toUnsent(found) : undefined;
    },
    unsentCount: (projectId: string) =>
      one<{ n: number }>(
        "SELECT COUNT(*) AS n FROM connectors_outbox WHERE project_id = ?",
        projectId,
      )!.n,
    addUnsent: (u: UnsentRow) =>
      void run(
        `INSERT INTO connectors_outbox (id, project_id, ticket_id, connection_id, record_id, key,
           change, before, author, status, reason, at, tried_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        u.id,
        u.projectId,
        u.ticketId,
        u.connectionId,
        u.recordId,
        u.key,
        json(u.change),
        json(u.before),
        json(u.author),
        u.status,
        u.reason,
        u.at,
        u.triedAt,
      ),
    setUnsent: (
      id: string,
      status: UnsentStatus,
      reason: string,
      triedAt: string,
      before?: Values,
    ) =>
      void run(
        `UPDATE connectors_outbox SET status = ?, reason = ?, tried_at = ?,
           before = COALESCE(?, before) WHERE id = ?`,
        status,
        reason,
        triedAt,
        before ? json(before) : null,
        id,
      ),
    dropUnsent: (id: string) => run("DELETE FROM connectors_outbox WHERE id = ?", id).changes > 0,
    /** A ticket removed: its unsent edits go with it. Returns the projects touched. */
    dropTicketUnsent: (ticketId: string) =>
      all<{ project_id: string }>(
        "DELETE FROM connectors_outbox WHERE ticket_id = ? RETURNING project_id",
        ticketId,
      ).map((r) => r.project_id),
    /**
     * A newer edit of the same parts replaces what an unsent one held of them
     * (comments never do): those parts leave its change, and one left with
     * nothing is dropped. Returns whether any changed.
     */
    supersede(ticketId: string, parts: readonly string[]): boolean {
      let changed = false;
      for (const u of all<RawUnsent>(
        "SELECT * FROM connectors_outbox WHERE ticket_id = ?",
        ticketId,
      ).map(toUnsent)) {
        if (u.change.comment !== undefined) continue;
        const left: Change = { ...u.change };
        if (parts.includes("title")) delete left.title;
        if (parts.includes("state")) delete left.state;
        if (left.fields) {
          left.fields = Object.fromEntries(
            Object.entries(left.fields).filter(([name]) => !parts.includes(name)),
          );
          if (Object.keys(left.fields).length === 0) delete left.fields;
        }
        if (partsOf(left).length === partsOf(u.change).length) continue;
        changed = true;
        if (partsOf(left).length === 0) run("DELETE FROM connectors_outbox WHERE id = ?", u.id);
        else run("UPDATE connectors_outbox SET change = ? WHERE id = ?", json(left), u.id);
      }
      return changed;
    },
  };
  return store;
}

export type Store = ReturnType<typeof createStore>;
