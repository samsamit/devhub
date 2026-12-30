// The tickets tables (tickets_*, spec 2.3) behind one small API. Every method
// is synchronous (node:sqlite), so a verb that runs its checks and awaits
// first and then calls one method here can't interleave with another write.
// Link keys stay in here: nothing this returns as a ticket carries one.

import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "@dev-hub/core";
import { HISTORY_MIGRATION, pruneHistoryDaily } from "./history.ts";
import type { Author, Comment, Enriched, Source, Ticket } from "./contract.ts";
import {
  keyOf,
  numberOfKey,
  shownFields,
  stateIn,
  threadOf,
  valuesFrom,
  type Category,
  type Structure,
} from "./structure.ts";

export const migrations = [
  {
    id: "001-create-tickets",
    sql: `CREATE TABLE tickets_tickets (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      number INTEGER NOT NULL,
      title TEXT NOT NULL,
      state TEXT NOT NULL,
      fields TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (project_id, number)
    );
    CREATE TABLE tickets_counters (
      project_id TEXT PRIMARY KEY,
      next INTEGER NOT NULL
    );
    CREATE TABLE tickets_sessions (
      session_id TEXT PRIMARY KEY,
      ticket_id TEXT NOT NULL REFERENCES tickets_tickets(id) ON DELETE CASCADE,
      link_key TEXT NOT NULL,
      linked_at TEXT NOT NULL
    );
    CREATE INDEX tickets_sessions_ticket ON tickets_sessions (ticket_id, linked_at);`,
  },
  {
    // A ticket's comment thread (slice 2, spec 3.1): append-only; `seq` is the key and the cursor.
    id: "002-create-comments",
    sql: `CREATE TABLE tickets_comments (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id TEXT NOT NULL REFERENCES tickets_tickets(id) ON DELETE CASCADE,
      at TEXT NOT NULL,
      author TEXT NOT NULL,
      text TEXT NOT NULL
    );
    CREATE INDEX tickets_comments_ticket ON tickets_comments (ticket_id, seq);`,
  },
  {
    // Rooms working a ticket (slice 3, spec 4.3): one link key for every member, and the
    // member sessions given the bound verbs under it (JSON), so a room's frequent
    // rooms.upserted binds only the new ones.
    id: "003-create-rooms",
    sql: `CREATE TABLE tickets_rooms (
      room_id TEXT PRIMARY KEY,
      ticket_id TEXT NOT NULL REFERENCES tickets_tickets(id) ON DELETE CASCADE,
      link_key TEXT NOT NULL,
      bound TEXT NOT NULL DEFAULT '[]',
      linked_at TEXT NOT NULL
    );
    CREATE INDEX tickets_rooms_ticket ON tickets_rooms (ticket_id, linked_at);`,
  },
  {
    // Where a ticket comes from (docs/specs/linear.md 1): the feature that owns it, the
    // source's own id for it, the key it shows, and the rest of its source as JSON (label,
    // url, live, note, details, owns). All null for a local ticket.
    id: "004-source",
    sql: `ALTER TABLE tickets_tickets ADD COLUMN source_feature TEXT;
    ALTER TABLE tickets_tickets ADD COLUMN source_id TEXT;
    ALTER TABLE tickets_tickets ADD COLUMN source_key TEXT;
    ALTER TABLE tickets_tickets ADD COLUMN source TEXT;
    CREATE UNIQUE INDEX tickets_tickets_source
      ON tickets_tickets (project_id, source_feature, source_id) WHERE source_feature IS NOT NULL;
    CREATE INDEX tickets_tickets_source_key
      ON tickets_tickets (project_id, source_key COLLATE NOCASE) WHERE source_key IS NOT NULL;`,
  },
  {
    // The sessions linked before the bound read reached the project's other tickets
    // (LOCAL-64), directly or as a linked room's bound member: the start hook binds their
    // tickets.get again, once each, and clears the row.
    id: "005-rebind-reads",
    sql: `CREATE TABLE tickets_rebind (session_id TEXT PRIMARY KEY);
    INSERT OR IGNORE INTO tickets_rebind SELECT session_id FROM tickets_sessions;
    INSERT OR IGNORE INTO tickets_rebind SELECT j.value FROM tickets_rooms r, json_each(r.bound) j;`,
  },
  {
    // A comment that is also in the ticket's source (docs/specs/linear.md, slice 2): the
    // source's id for it, so the next read doesn't add it twice.
    id: "006-external",
    sql: `ALTER TABLE tickets_comments ADD COLUMN external_id TEXT;
    CREATE UNIQUE INDEX tickets_comments_external
      ON tickets_comments (ticket_id, external_id) WHERE external_id IS NOT NULL;`,
  },
  {
    // The fields an enrichment fills on a ticket (docs/specs/enrichment.md 5): a JSON list
    // of { feature, owner, label, fields }; null while nothing fills any.
    id: "007-enriched",
    sql: `ALTER TABLE tickets_tickets ADD COLUMN enriched TEXT;`,
  },
  {
    // Sessions linked before a ticket's brief went into their system prompt (T-63) get
    // tickets.sessionBrief named once, in the pass that binds reads again (manifest.ts).
    id: "008-brief-sources",
    sql: `INSERT OR IGNORE INTO tickets_rebind SELECT session_id FROM tickets_sessions;`,
  },
  {
    // Each change of a ticket's state (T-116, history.ts): kept when the ticket is deleted,
    // with the category the state had then, since a restructure renames states.
    id: HISTORY_MIGRATION,
    sql: `CREATE TABLE tickets_history (
      id INTEGER PRIMARY KEY,
      ticket_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      at TEXT NOT NULL,
      state TEXT NOT NULL,
      category TEXT NOT NULL,
      prev_state TEXT,
      prev_category TEXT
    );
    CREATE INDEX tickets_history_project ON tickets_history (project_id, at);`,
  },
];

/** A comment as the source has it (tickets.adopt): its id there, who, when, the text. */
export type ExternalComment = { externalId: string; name: string; at: string; text: string };

/** What a source says of one ticket, as tickets.adopt hands it to the store. */
export type Adopted = {
  sourceId: string;
  title: string;
  state: string;
  /** The values of the fields the source owns; null clears one. */
  fields: Record<string, string | null>;
  source: Source;
};

/** A room's link: its ticket, its key and the member sessions bound under it. */
export type RoomLink = { ticketId: string; key: string; bound: string[] };

/** The structure in force for a project, asked before the store is used (spec 2.3). */
export type Structures = (projectId: string) => Structure;

type Row = {
  id: string;
  project_id: string;
  number: number;
  title: string;
  state: string;
  fields: string;
  created_at: string;
  updated_at: string;
  source_feature: string | null;
  source_id: string | null;
  source_key: string | null;
  source: string | null;
  enriched: string | null;
};

const enrichedOf = (row: Row): Enriched[] =>
  row.enriched ? (JSON.parse(row.enriched) as Enriched[]) : [];
const enrichedJson = (list: readonly Enriched[]) =>
  list.length === 0
    ? null
    : JSON.stringify(
        list
          .map(({ feature, owner, label, fields }) => ({ feature, owner, label, fields }))
          .toSorted((a, b) => `${a.feature} ${a.owner}`.localeCompare(`${b.feature} ${b.owner}`)),
      );

/** A row's source as the ticket item carries it; null for a local ticket. */
function sourceOf(row: Row): Source | null {
  if (row.source_feature === null || row.source_key === null || row.source === null) return null;
  const stored = JSON.parse(row.source) as Omit<Source, "feature" | "key" | "writes" | "agents"> &
    Partial<Pick<Source, "writes" | "agents">>;
  return {
    ...stored,
    // Stored before write-back: nothing writable, agents not allowed.
    writes: stored.writes ?? [],
    agents: stored.agents ?? false,
    feature: row.source_feature,
    key: row.source_key,
  };
}

/** The JSON column: a source without what has its own column, in one fixed order. */
function sourceJson(source: Source): string {
  const { label, url, live, note, details, owns, writes, agents } = source;
  return JSON.stringify({
    label,
    url,
    live,
    note,
    details: details.map((d) => ({ label: d.label, value: d.value })),
    owns: { fields: owns.fields, comments: owns.comments },
    writes,
    agents,
  });
}

type CommentRow = { seq: number; at: string; author: string; text: string };

const toComment = (r: CommentRow): Comment => ({
  seq: r.seq,
  at: r.at,
  author: JSON.parse(r.author) as Author,
  text: r.text,
});

/**
 * The tables, each ticket read with its project's structure (`structures`):
 * only the fields in force whose values fit show, and a state no longer
 * listed reads as open and unknown (spec 2.4). Nothing stored is rewritten.
 */
export function createTicketsStore(db: DatabaseSync, structures: Structures) {
  const sessionsOf = (ticketId: string) =>
    (
      db
        .prepare(
          "SELECT session_id FROM tickets_sessions WHERE ticket_id = ? ORDER BY linked_at, session_id",
        )
        .all(ticketId) as { session_id: string }[]
    ).map((r) => r.session_id);

  const roomsOf = (ticketId: string) =>
    (
      db
        .prepare(
          "SELECT room_id FROM tickets_rooms WHERE ticket_id = ? ORDER BY linked_at, room_id",
        )
        .all(ticketId) as { room_id: string }[]
    ).map((r) => r.room_id);

  const roomLink = (roomId: string): RoomLink | undefined => {
    const found = db
      .prepare("SELECT ticket_id, link_key, bound FROM tickets_rooms WHERE room_id = ?")
      .get(roomId) as { ticket_id: string; link_key: string; bound: string } | undefined;
    return found
      ? { ticketId: found.ticket_id, key: found.link_key, bound: JSON.parse(found.bound) }
      : undefined;
  };

  const countOf = (ticketId: string) =>
    (
      db
        .prepare("SELECT COUNT(*) AS n FROM tickets_comments WHERE ticket_id = ?")
        .get(ticketId) as { n: number }
    ).n;

  /** A ticket's state became `state` (was `prev`, null for a new ticket): history.ts reads it. */
  const noteState = (
    ticketId: string,
    projectId: string,
    at: string,
    state: string,
    prev: string | null,
  ) => {
    pruneHistoryDaily(db);
    const structure = structures(projectId);
    db.prepare(
      `INSERT INTO tickets_history (ticket_id, project_id, at, state, category, prev_state, prev_category)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      ticketId,
      projectId,
      at,
      state,
      stateIn(structure, state).category,
      prev,
      prev === null ? null : stateIn(structure, prev).category,
    );
  };

  const toTicket = (row: Row): Ticket => {
    const structure = structures(row.project_id);
    const source = sourceOf(row);
    const enriched = enrichedOf(row);
    return {
      id: row.id,
      projectId: row.project_id,
      number: row.number,
      // A ticket with a source shows the source's key, detached or not (linear.md 4).
      key: source?.key ?? keyOf(row.number),
      title: row.title,
      state: row.state,
      ...stateIn(structure, row.state),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      sessionIds: sessionsOf(row.id),
      roomIds: roomsOf(row.id),
      fields: shownFields(structure, valuesFrom(row.fields)),
      // A thread the structure no longer has is hidden; its rows stay (spec 2.4).
      commentCount: threadOf(structure) ? countOf(row.id) : 0,
      source,
      ...(enriched.length > 0 ? { enriched } : {}),
    };
  };

  const nextNumber = (projectId: string) =>
    (
      db
        .prepare(
          `INSERT INTO tickets_counters (project_id, next) VALUES (?, 2)
           ON CONFLICT (project_id) DO UPDATE SET next = next + 1
           RETURNING next - 1 AS number`,
        )
        .get(projectId) as { number: number }
    ).number;

  const bySource = (projectId: string, feature: string, sourceId: string) =>
    db
      .prepare(
        "SELECT * FROM tickets_tickets WHERE project_id = ? AND source_feature = ? AND source_id = ?",
      )
      .get(projectId, feature, sourceId) as Row | undefined;

  const row = (id: string) =>
    db.prepare("SELECT * FROM tickets_tickets WHERE id = ?").get(id) as Row | undefined;

  return {
    /** A source item's ticket here, live or detached. */
    bySourceId(projectId: string, feature: string, sourceId: string): Ticket | undefined {
      const found = bySource(projectId, feature, sourceId);
      return found ? toTicket(found) : undefined;
    },

    get(id: string): Ticket | undefined {
      const found = row(id);
      return found ? toTicket(found) : undefined;
    },

    /** The project a ticket is in, without reading the ticket. */
    projectOf(id: string): string | undefined {
      const found = db.prepare("SELECT project_id FROM tickets_tickets WHERE id = ?").get(id) as
        | { project_id: string }
        | undefined;
      return found?.project_id;
    },

    /** The projects that have tickets. */
    projectIds(): string[] {
      const rows = db.prepare("SELECT DISTINCT project_id FROM tickets_tickets").all() as {
        project_id: string;
      }[];
      return rows.map((r) => r.project_id);
    },

    /**
     * A project's ticket by id, by local key (`T-12`) or by its source's key
     * (`ENG-123`), any case. A ticket with a source answers to both keys.
     */
    find(projectId: string, ref: string): Ticket | undefined {
      const number = numberOfKey(ref);
      const found =
        number !== undefined
          ? (db
              .prepare("SELECT * FROM tickets_tickets WHERE project_id = ? AND number = ?")
              .get(projectId, number) as Row | undefined)
          : (row(ref) ??
            (db
              .prepare(
                `SELECT * FROM tickets_tickets
                 WHERE project_id = ? AND source_key = ? COLLATE NOCASE
                 ORDER BY number LIMIT 1`,
              )
              .get(projectId, ref.trim()) as Row | undefined));
      return found && found.project_id === projectId ? toTicket(found) : undefined;
    },

    /**
     * Makes or updates the ticket of one source item (tickets.adopt), matched
     * by the source's own id: its title, state, owned field values and source.
     * A new one takes the project's next number. When the ticket already reads
     * so, nothing is written and `changed` is false.
     */
    adopt(
      projectId: string,
      feature: string,
      item: Adopted,
    ): { ticket: Ticket; created: boolean; changed: boolean } {
      const old = bySource(projectId, feature, item.sourceId);
      const now = new Date().toISOString();
      const json = sourceJson(item.source);
      if (!old) {
        const id = randomUUID();
        const values = Object.fromEntries(
          Object.entries(item.fields).filter((e): e is [string, string] => e[1] !== null),
        );
        db.prepare(
          `INSERT INTO tickets_tickets
             (id, project_id, number, title, state, fields, created_at, updated_at,
              source_feature, source_id, source_key, source)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          projectId,
          nextNumber(projectId),
          item.title,
          item.state,
          JSON.stringify(values),
          now,
          now,
          feature,
          item.sourceId,
          item.source.key,
          json,
        );
        noteState(id, projectId, now, item.state, null);
        return { ticket: toTicket(row(id)!), created: true, changed: true };
      }
      const before = valuesFrom(old.fields);
      const fields = { ...before };
      for (const [name, value] of Object.entries(item.fields)) {
        if (value === null) delete fields[name];
        else fields[name] = value;
      }
      const stored = JSON.stringify(fields);
      const same =
        old.title === item.title &&
        old.state === item.state &&
        old.source_key === item.source.key &&
        old.source === json &&
        JSON.stringify(before) === stored;
      if (same) return { ticket: toTicket(old), created: false, changed: false };
      db.prepare(
        `UPDATE tickets_tickets
           SET title = ?, state = ?, fields = ?, source_key = ?, source = ?, updated_at = ?
         WHERE id = ?`,
      ).run(item.title, item.state, stored, item.source.key, json, now, old.id);
      if (old.state !== item.state) noteState(old.id, projectId, now, item.state, old.state);
      return { ticket: toTicket(row(old.id)!), created: false, changed: true };
    },

    /**
     * Marks a source's ticket detached with a note: no longer live, edited
     * locally from then on; its key, URL and everything else stay. Undefined
     * when the source has no such ticket here or it is detached already.
     */
    detach(projectId: string, feature: string, sourceId: string, note: string): Ticket | undefined {
      const old = bySource(projectId, feature, sourceId);
      const source = old && sourceOf(old);
      if (!old || !source || !source.live) return undefined;
      db.prepare("UPDATE tickets_tickets SET source = ?, updated_at = ? WHERE id = ?").run(
        sourceJson({ ...source, live: false, note }),
        new Date().toISOString(),
        old.id,
      );
      return toTicket(row(old.id)!);
    },

    /** Tickets in key order (by project, then number); every project when none is named. */
    list(projectId: string | undefined, category: Category | "all"): Ticket[] {
      const rows = (
        projectId === undefined
          ? db.prepare("SELECT * FROM tickets_tickets ORDER BY project_id, number").all()
          : db
              .prepare("SELECT * FROM tickets_tickets WHERE project_id = ? ORDER BY number")
              .all(projectId)
      ) as Row[];
      const tickets = rows.map(toTicket);
      return category === "all" ? tickets : tickets.filter((t) => t.category === category);
    },

    /** A new ticket with the project's next number. */
    create(
      projectId: string,
      title: string,
      state: string,
      fields: Record<string, string>,
    ): Ticket {
      const number = nextNumber(projectId);
      const id = randomUUID();
      const now = new Date().toISOString();
      db.prepare(
        "INSERT INTO tickets_tickets (id, project_id, number, title, state, fields, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(id, projectId, number, title, state, JSON.stringify(fields), now, now);
      noteState(id, projectId, now, state, null);
      return toTicket(row(id)!);
    },

    /** Changes the title and the state; undefined when the ticket is gone. */
    update(id: string, change: { title?: string; state?: string }): Ticket | undefined {
      const old = row(id);
      if (!old) return undefined;
      const at = new Date().toISOString();
      const state = change.state ?? old.state;
      db.prepare(
        "UPDATE tickets_tickets SET title = ?, state = ?, updated_at = ? WHERE id = ?",
      ).run(change.title ?? old.title, state, at, id);
      if (state !== old.state) noteState(id, old.project_id, at, state, old.state);
      return toTicket(row(id)!);
    },

    /**
     * What one enrichment works out for a ticket (tickets.enrich): `owner`
     * becomes the filler of exactly `owner.fields` (none drops it), and
     * `values` are merged in. When the ticket already reads so, nothing is
     * written and `changed` is false; undefined when the ticket is gone.
     */
    enrich(
      id: string,
      owner: Enriched,
      values: Record<string, string | null>,
    ): { ticket: Ticket; changed: boolean } | undefined {
      const old = row(id);
      if (!old) return undefined;
      const others = enrichedOf(old).filter(
        (e) => e.feature !== owner.feature || e.owner !== owner.owner,
      );
      const enriched = enrichedJson(
        owner.fields.length > 0
          ? [...others, { ...owner, fields: owner.fields.toSorted() }]
          : others,
      );
      const fields = valuesFrom(old.fields);
      for (const [name, value] of Object.entries(values)) {
        if (value === null) delete fields[name];
        else fields[name] = value;
      }
      const stored = JSON.stringify(fields);
      if (stored === JSON.stringify(valuesFrom(old.fields)) && enriched === old.enriched) {
        return { ticket: toTicket(old), changed: false };
      }
      db.prepare(
        "UPDATE tickets_tickets SET fields = ?, enriched = ?, updated_at = ? WHERE id = ?",
      ).run(stored, enriched, new Date().toISOString(), id);
      return { ticket: toTicket(row(id)!), changed: true };
    },

    /**
     * Values a feature provides (tickets.provide, provided-fields.md 3),
     * merged in; null clears one. It doesn't move `updatedAt`: a PR's checks
     * finishing is no activity on the ticket. `changed` is false when the
     * ticket already holds them; undefined when it is gone.
     */
    provide(
      id: string,
      values: Record<string, string | null>,
    ): { ticket: Ticket; changed: boolean } | undefined {
      const old = row(id);
      if (!old) return undefined;
      const fields = valuesFrom(old.fields);
      for (const [name, value] of Object.entries(values)) {
        if (value === null) delete fields[name];
        else fields[name] = value;
      }
      const stored = JSON.stringify(fields);
      if (stored === JSON.stringify(valuesFrom(old.fields))) {
        return { ticket: toTicket(old), changed: false };
      }
      db.prepare("UPDATE tickets_tickets SET fields = ? WHERE id = ?").run(stored, id);
      return { ticket: toTicket(row(id)!), changed: true };
    },

    /** The project's tickets one enrichment fills fields on, by id. */
    enrichedBy(projectId: string, feature: string, owner: string): string[] {
      const rows = db
        .prepare(
          "SELECT id, enriched FROM tickets_tickets WHERE project_id = ? AND enriched IS NOT NULL",
        )
        .all(projectId) as { id: string; enriched: string }[];
      return rows
        .filter((r) =>
          (JSON.parse(r.enriched) as Enriched[]).some(
            (e) => e.feature === feature && e.owner === owner,
          ),
        )
        .map((r) => r.id);
    },

    /**
     * Replaces the named fields and keeps the rest (null clears one): one
     * read-modify-write of the row, so no other write lands in between.
     * Hidden values (a removed field's, a misfit) stay as they are.
     */
    mergeFields(id: string, values: Record<string, string | null>): Ticket | undefined {
      const old = row(id);
      if (!old) return undefined;
      const fields = valuesFrom(old.fields);
      for (const [name, value] of Object.entries(values)) {
        if (value === null) delete fields[name];
        else fields[name] = value;
      }
      db.prepare("UPDATE tickets_tickets SET fields = ?, updated_at = ? WHERE id = ?").run(
        JSON.stringify(fields),
        new Date().toISOString(),
        id,
      );
      return toTicket(row(id)!);
    },

    /**
     * Appends a comment and bumps the ticket's updated time in one
     * synchronous step; undefined when the ticket is gone.
     */
    comment(
      id: string,
      author: Author,
      text: string,
      externalId: string | null = null,
    ): { comment: Comment; ticket: Ticket } | undefined {
      if (!row(id)) return undefined;
      const at = new Date().toISOString();
      const added = db
        .prepare(
          `INSERT INTO tickets_comments (ticket_id, at, author, text, external_id) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (ticket_id, external_id) WHERE external_id IS NOT NULL DO UPDATE SET text = excluded.text
           RETURNING seq, at, author, text`,
        )
        .get(id, at, JSON.stringify(author), text, externalId) as CommentRow;
      db.prepare("UPDATE tickets_tickets SET updated_at = ? WHERE id = ?").run(at, id);
      return { comment: toComment(added), ticket: toTicket(row(id)!) };
    },

    /**
     * A source's comments on a ticket, matched by their external id: a new one
     * is added (in time order) under its author's name, a known one whose text
     * changed takes the new text and keeps its author (one posted from dev-hub
     * stays the person's). Returns the comments added, and whether any changed.
     */
    adoptComments(
      id: string,
      comments: readonly ExternalComment[],
    ): { added: Comment[]; changed: boolean } {
      const added: Comment[] = [];
      let changed = false;
      const find = db.prepare(
        "SELECT seq, text FROM tickets_comments WHERE ticket_id = ? AND external_id = ?",
      );
      for (const c of comments.toSorted((a, b) => a.at.localeCompare(b.at))) {
        const known = find.get(id, c.externalId) as { seq: number; text: string } | undefined;
        if (known) {
          if (known.text === c.text) continue;
          db.prepare("UPDATE tickets_comments SET text = ? WHERE seq = ?").run(c.text, known.seq);
          changed = true;
          continue;
        }
        const author: Author = { kind: "external", name: c.name };
        added.push(
          toComment(
            db
              .prepare(
                `INSERT INTO tickets_comments (ticket_id, at, author, text, external_id)
                 VALUES (?, ?, ?, ?, ?) RETURNING seq, at, author, text`,
              )
              .get(id, c.at, JSON.stringify(author), c.text, c.externalId) as CommentRow,
          ),
        );
        changed = true;
      }
      if (changed) {
        db.prepare("UPDATE tickets_tickets SET updated_at = ? WHERE id = ?").run(
          new Date().toISOString(),
          id,
        );
      }
      return { added, changed };
    },

    /** Up to `limit` comments before `before` (else the latest), oldest first, and whether older ones exist. */
    comments(
      id: string,
      page: { before?: number; limit: number },
    ): { comments: Comment[]; more: boolean } {
      const rows = db
        .prepare(
          "SELECT seq, at, author, text FROM tickets_comments WHERE ticket_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?",
        )
        .all(id, page.before ?? Number.MAX_SAFE_INTEGER, page.limit + 1) as CommentRow[];
      const more = rows.length > page.limit;
      return { comments: rows.slice(0, page.limit).reverse().map(toComment), more };
    },

    /** Deletes a ticket, its links and its comments; its number is never given again. */
    remove(id: string): boolean {
      return db.prepare("DELETE FROM tickets_tickets WHERE id = ?").run(id).changes > 0;
    },

    /** The ticket a session is linked to, if any. */
    linkOf(sessionId: string): { ticketId: string } | undefined {
      const found = db
        .prepare("SELECT ticket_id FROM tickets_sessions WHERE session_id = ?")
        .get(sessionId) as { ticket_id: string } | undefined;
      return found ? { ticketId: found.ticket_id } : undefined;
    },

    /** Links a session under a link key; false when it is linked already or the ticket is gone. */
    link(sessionId: string, ticketId: string, key: string): boolean {
      if (!row(ticketId)) return false;
      const result = db
        .prepare(
          "INSERT INTO tickets_sessions (session_id, ticket_id, link_key, linked_at) VALUES (?, ?, ?, ?) ON CONFLICT (session_id) DO NOTHING",
        )
        .run(sessionId, ticketId, key, new Date().toISOString());
      return result.changes > 0;
    },

    /** Drops a session's link; returns the ticket it was on. */
    unlink(sessionId: string): string | undefined {
      const found = db
        .prepare("DELETE FROM tickets_sessions WHERE session_id = ? RETURNING ticket_id")
        .get(sessionId) as { ticket_id: string } | undefined;
      return found?.ticket_id;
    },

    /** Drops a session's link only while it still carries this key; returns whether it did. */
    unlinkKey(sessionId: string, key: string): boolean {
      return (
        db
          .prepare("DELETE FROM tickets_sessions WHERE session_id = ? AND link_key = ?")
          .run(sessionId, key).changes > 0
      );
    },

    /** Drops the links of sessions not in `known`; returns the tickets that lost one. */
    sweep(known: ReadonlySet<string>): string[] {
      const rows = db.prepare("SELECT session_id, ticket_id FROM tickets_sessions").all() as {
        session_id: string;
        ticket_id: string;
      }[];
      const gone = rows.filter((r) => !known.has(r.session_id));
      const drop = db.prepare("DELETE FROM tickets_sessions WHERE session_id = ?");
      for (const r of gone) drop.run(r.session_id);
      return [...new Set(gone.map((r) => r.ticket_id))];
    },

    /** Whether a link key is still on one of this ticket's links, a session's or a room's. */
    hasKey(ticketId: string, key: string): boolean {
      return (
        db
          .prepare(
            `SELECT 1 FROM tickets_sessions WHERE ticket_id = ?1 AND link_key = ?2
             UNION ALL SELECT 1 FROM tickets_rooms WHERE ticket_id = ?1 AND link_key = ?2`,
          )
          .get(ticketId, key) !== undefined
      );
    },

    /** The ticket a room is linked to, with its key and the members bound under it. */
    roomLink,

    /** Links a room under a link key; false when it is linked already or the ticket is gone. */
    linkRoom(roomId: string, ticketId: string, key: string): boolean {
      if (!row(ticketId)) return false;
      const result = db
        .prepare(
          "INSERT INTO tickets_rooms (room_id, ticket_id, link_key, linked_at) VALUES (?, ?, ?, ?) ON CONFLICT (room_id) DO NOTHING",
        )
        .run(roomId, ticketId, key, new Date().toISOString());
      return result.changes > 0;
    },

    /** Drops a room's link; returns the ticket it was on. */
    unlinkRoom(roomId: string): string | undefined {
      const found = db
        .prepare("DELETE FROM tickets_rooms WHERE room_id = ? RETURNING ticket_id")
        .get(roomId) as { ticket_id: string } | undefined;
      return found?.ticket_id;
    },

    /**
     * Marks a member session bound, or not, under the room's link key. False
     * when nothing changed: it already was so, or the link with that key is gone.
     */
    markBound(roomId: string, key: string, sessionId: string, on: boolean): boolean {
      const link = roomLink(roomId);
      if (!link || link.key !== key || link.bound.includes(sessionId) === on) return false;
      const bound = on ? [...link.bound, sessionId] : link.bound.filter((s) => s !== sessionId);
      db.prepare("UPDATE tickets_rooms SET bound = ? WHERE room_id = ?").run(
        JSON.stringify(bound),
        roomId,
      );
      return true;
    },

    /**
     * The sessions whose bound read is still to be bound again (migration 005),
     * each with the ticket it is on now, directly or through a linked room;
     * no ticket once that link is gone.
     */
    toRebind(): { sessionId: string; ticketId: string | undefined }[] {
      const rows = db
        .prepare(
          `SELECT b.session_id AS session_id,
             COALESCE(
               (SELECT s.ticket_id FROM tickets_sessions s WHERE s.session_id = b.session_id),
               (SELECT r.ticket_id FROM tickets_rooms r, json_each(r.bound) j
                WHERE j.value = b.session_id LIMIT 1)
             ) AS ticket_id
           FROM tickets_rebind b ORDER BY b.rowid`,
        )
        .all() as { session_id: string; ticket_id: string | null }[];
      return rows.map((r) => ({ sessionId: r.session_id, ticketId: r.ticket_id ?? undefined }));
    },

    /** A session's read is bound again, or needs no binding: its row goes. */
    rebound(sessionId: string): void {
      db.prepare("DELETE FROM tickets_rebind WHERE session_id = ?").run(sessionId);
    },

    /** Drops the links of rooms not in `known`; returns the tickets that lost one. */
    sweepRooms(known: ReadonlySet<string>): string[] {
      const rows = db.prepare("SELECT room_id, ticket_id FROM tickets_rooms").all() as {
        room_id: string;
        ticket_id: string;
      }[];
      const gone = rows.filter((r) => !known.has(r.room_id));
      const drop = db.prepare("DELETE FROM tickets_rooms WHERE room_id = ?");
      for (const r of gone) drop.run(r.room_id);
      return [...new Set(gone.map((r) => r.ticket_id))];
    },
  };
}

export type TicketsStore = ReturnType<typeof createTicketsStore>;
