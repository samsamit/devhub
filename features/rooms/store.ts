// The rooms tables (rooms_*) behind one small API: rooms and proposals, their
// members (with the key each posts by), the log, the one setting and the
// lead's binding. Keys stay in here: nothing this returns to a verb's output
// or an event carries one.

import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "@dev-hub/core";
import {
  Delivery,
  LEAD,
  MemberChange,
  MessageAttachment,
  type Member,
  type Message,
  type Room,
  type RoomStatus,
  USER,
} from "./contract.ts";
import { z } from "zod";

export const migrations = [
  {
    id: "001-create-rooms",
    sql: `CREATE TABLE rooms_rooms (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      goal TEXT NOT NULL,
      status TEXT NOT NULL,
      proposed_by TEXT NOT NULL,
      since_person INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX rooms_rooms_project ON rooms_rooms (project_id, created_at);
    CREATE TABLE rooms_members (
      room_id TEXT NOT NULL REFERENCES rooms_rooms(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      position INTEGER NOT NULL,
      session_id TEXT,
      key TEXT,
      joined_at TEXT,
      PRIMARY KEY (room_id, name)
    );
    CREATE INDEX rooms_members_key ON rooms_members (key);
    CREATE TABLE rooms_messages (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL REFERENCES rooms_rooms(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      from_name TEXT NOT NULL,
      to_name TEXT NOT NULL,
      text TEXT NOT NULL,
      recipients TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (room_id, seq)
    );
    CREATE TABLE rooms_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      pause_after INTEGER NOT NULL
    );
    CREATE TABLE rooms_lead (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      key TEXT NOT NULL,
      session_id TEXT
    );`,
  },
  {
    // The key a room's deliveries steer its members by in auto mode (sessions.start's
    // steerKey, docs/specs/start-mode.md); made at the OK, kept here only.
    id: "002-room-steer-key",
    sql: `ALTER TABLE rooms_rooms ADD COLUMN steer_key TEXT;`,
  },
  {
    // A proposal's member may be a waiting candidate, hired on the user's OK (hiring).
    id: "003-member-candidate",
    sql: `ALTER TABLE rooms_members ADD COLUMN candidate_id TEXT;
    ALTER TABLE rooms_members ADD COLUMN candidate_revision INTEGER;`,
  },
  {
    // The seq of the message a post answers, when its sender named it (room view, T-39).
    id: "004-message-reply-to",
    sql: `ALTER TABLE rooms_messages ADD COLUMN reply_to INTEGER;`,
  },
  {
    // Members added and removed as the work needs them (docs/specs/room-members.md): each
    // member's part, when it left, and the log's record of each change.
    id: "005-room-members",
    sql: `ALTER TABLE rooms_members ADD COLUMN part TEXT;
    ALTER TABLE rooms_members ADD COLUMN removed_at TEXT;
    ALTER TABLE rooms_messages ADD COLUMN change TEXT;`,
  },
  {
    // Whether rooms archived the session of a member that left, or whose room closed (T-96):
    // once, so one the person brings back stays. Rooms closed before keep their members'
    // sessions as they are, folded under the room; those removed before are still to archive.
    id: "006-member-session-archived",
    sql: `ALTER TABLE rooms_members ADD COLUMN session_archived INTEGER NOT NULL DEFAULT 0;
    UPDATE rooms_members SET session_archived = 1 WHERE removed_at IS NULL
      AND room_id IN (SELECT id FROM rooms_rooms WHERE status = 'closed');`,
  },
  {
    // When the user stopped a paused room (T-118): it waits for their next message. That
    // message (first_out) then goes out ahead of the rest, with the stop's notice.
    id: "007-room-stopped",
    sql: `ALTER TABLE rooms_rooms ADD COLUMN stopped_at TEXT;
    ALTER TABLE rooms_rooms ADD COLUMN first_out TEXT;`,
  },
  {
    // The images and files the person attached to a message (T-123): what they are, as
    // JSON; their bytes are in the file store, owned by the message's id.
    id: "008-message-attachments",
    sql: `ALTER TABLE rooms_messages ADD COLUMN attachments TEXT;`,
  },
];

export const DEFAULT_PAUSE_AFTER = 40;

type RoomRow = {
  id: string;
  project_id: string;
  title: string;
  goal: string;
  status: RoomStatus;
  proposed_by: "user" | "agent";
  since_person: number;
  stopped_at: string | null;
  created_at: string;
  updated_at: string;
};
type MemberRow = {
  room_id: string;
  name: string;
  role: string;
  session_id: string | null;
  key: string | null;
  candidate_id: string | null;
  candidate_revision: number | null;
  part: string | null;
  removed_at: string | null;
};
type MessageRow = {
  id: string;
  room_id: string;
  seq: number;
  from_name: string;
  to_name: string;
  text: string;
  recipients: string;
  reply_to: number | null;
  change: string | null;
  attachments: string | null;
  created_at: string;
};

/** A message with a recipient still waiting: by the JSON's values, never its text (a member may be named "waiting"). */
const WAITING = "EXISTS (SELECT 1 FROM json_each(recipients) WHERE json_each.value = 'waiting')";

const Recipients = z.record(z.string(), Delivery);
const Attachments = z.array(MessageAttachment);

const toMessage = (row: MessageRow): Message => ({
  id: row.id,
  roomId: row.room_id,
  seq: row.seq,
  from: row.from_name,
  to: row.to_name,
  text: row.text,
  recipients: Recipients.parse(JSON.parse(row.recipients)),
  replyTo: row.reply_to ?? null,
  change: row.change === null ? null : MemberChange.parse(JSON.parse(row.change)),
  ...(row.attachments === null
    ? {}
    : { attachments: Attachments.parse(JSON.parse(row.attachments)) }),
  createdAt: row.created_at,
});

export function createRoomsStore(db: DatabaseSync) {
  const now = () => new Date().toISOString();

  function members(roomId: string): Member[] {
    const rows = db
      .prepare("SELECT * FROM rooms_members WHERE room_id = ? ORDER BY position")
      .all(roomId) as MemberRow[];
    return rows.map((r) => ({
      name: r.name,
      role: r.role,
      // A `lead` with no key is the main lead's chat, joined before room leads
      // (docs/specs/room-lead.md 5): not the room's session, so the room shows none.
      sessionId: r.name === LEAD && r.key === null ? null : r.session_id,
      candidate:
        r.candidate_id === null
          ? null
          : { id: r.candidate_id, revision: r.candidate_revision ?? 0 },
      part: r.part,
      removedAt: r.removed_at,
    }));
  }

  const lastForYou = (roomId: string): number | null =>
    (
      db
        .prepare(
          // A crew change is the log's record, not a message for the person (room-one-chat.md 3.3).
          "SELECT MAX(seq) AS seq FROM rooms_messages WHERE room_id = ? AND to_name = ? AND change IS NULL",
        )
        .get(roomId, USER) as { seq: number | null }
    ).seq;

  const toRoom = (row: RoomRow): Room => ({
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    goal: row.goal,
    status: row.status,
    proposedBy: row.proposed_by,
    sincePerson: row.since_person,
    stoppedAt: row.stopped_at ?? null,
    members: members(row.id),
    lastForYou: lastForYou(row.id),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

  return {
    create(room: {
      projectId: string;
      title: string;
      goal: string;
      proposedBy: "user" | "agent";
      members: {
        name: string;
        role: string;
        candidate?: { id: string; revision: number };
        part?: string | null;
      }[];
      status?: RoomStatus;
    }): Room {
      const id = randomUUID();
      const at = now();
      db.exec("BEGIN");
      try {
        db.prepare(
          `INSERT INTO rooms_rooms (id, project_id, title, goal, status, proposed_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          room.projectId,
          room.title,
          room.goal,
          room.status ?? "proposed",
          room.proposedBy,
          at,
          at,
        );
        const insert = db.prepare(
          `INSERT INTO rooms_members (room_id, name, role, position, candidate_id, candidate_revision, part)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const [i, m] of room.members.entries()) {
          insert.run(
            id,
            m.name,
            m.role,
            i,
            m.candidate?.id ?? null,
            m.candidate?.revision ?? null,
            m.part ?? null,
          );
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return this.get(id)!;
    },

    get(id: string): Room | undefined {
      const row = db.prepare("SELECT * FROM rooms_rooms WHERE id = ?").get(id) as
        | RoomRow
        | undefined;
      return row && toRoom(row);
    },

    list(projectId?: string): Room[] {
      const rows = (
        projectId === undefined
          ? db.prepare("SELECT * FROM rooms_rooms ORDER BY created_at, rowid").all()
          : db
              .prepare("SELECT * FROM rooms_rooms WHERE project_id = ? ORDER BY created_at, rowid")
              .all(projectId)
      ) as RoomRow[];
      return rows.map(toRoom);
    },

    /** Changes the room; a status other than paused ends a stop. */
    update(
      id: string,
      patch: { status?: RoomStatus; sincePerson?: number; stoppedAt?: string | null },
    ): Room {
      const room = this.get(id)!;
      const status = patch.status ?? room.status;
      const kept = "stoppedAt" in patch ? patch.stoppedAt : room.stoppedAt;
      const stoppedAt = status === "paused" ? (kept ?? null) : null;
      db.prepare(
        "UPDATE rooms_rooms SET status = ?, since_person = ?, stopped_at = ?, updated_at = ? WHERE id = ?",
      ).run(status, patch.sincePerson ?? room.sincePerson, stoppedAt, now(), id);
      return this.get(id)!;
    },

    remove(id: string): void {
      db.prepare("DELETE FROM rooms_rooms WHERE id = ?").run(id);
    },

    /** A candidate member, hired: it is that role now. */
    hired(roomId: string, name: string, role: string): void {
      db.prepare(
        `UPDATE rooms_members SET role = ?, candidate_id = NULL, candidate_revision = NULL
         WHERE room_id = ? AND name = ?`,
      ).run(role, roomId, name);
    },

    /** A new member at the end of the room, not joined yet. */
    addMember(roomId: string, member: { name: string; role: string; part: string | null }): void {
      const next = db
        .prepare(
          "SELECT COALESCE(MAX(position), -1) + 1 AS position FROM rooms_members WHERE room_id = ?",
        )
        .get(roomId) as { position: number };
      db.prepare(
        `INSERT INTO rooms_members (room_id, name, role, position, part) VALUES (?, ?, ?, ?, ?)`,
      ).run(roomId, member.name, member.role, next.position, member.part);
    },

    /** Forgets a member that never joined (an add that failed). */
    dropMember(roomId: string, name: string): void {
      db.prepare("DELETE FROM rooms_members WHERE room_id = ? AND name = ?").run(roomId, name);
    },

    /** A member left: its key stops working; its row stays for the log. */
    removeMember(roomId: string, name: string): void {
      db.prepare(
        "UPDATE rooms_members SET removed_at = ?, key = NULL WHERE room_id = ? AND name = ?",
      ).run(now(), roomId, name);
    },

    /**
     * Sessions no room works with any more and rooms hasn't archived yet: of members that
     * left, and of closed rooms (one room's, one session's, or all). Never the main lead's
     * chat, a `lead` with no key.
     */
    sessionsToArchive(of: { roomId?: string; sessionId?: string } = {}): string[] {
      const rows = db
        .prepare(
          `SELECT m.session_id AS id FROM rooms_members m JOIN rooms_rooms r ON r.id = m.room_id
           WHERE m.session_id IS NOT NULL AND m.session_archived = 0
             AND (m.removed_at IS NOT NULL OR r.status = 'closed')
             AND (m.name <> ? OR m.key IS NOT NULL)
             AND (? IS NULL OR m.room_id = ?) AND (? IS NULL OR m.session_id = ?)`,
        )
        .all(
          LEAD,
          of.roomId ?? null,
          of.roomId ?? null,
          of.sessionId ?? null,
          of.sessionId ?? null,
        ) as { id: string }[];
      return rows.map((r) => r.id);
    },

    /** The room closes: every session of it is to archive, one brought back since it left too. */
    archiveAll(roomId: string): void {
      db.prepare("UPDATE rooms_members SET session_archived = 0 WHERE room_id = ?").run(roomId);
    },

    /** Rooms archived this session: it doesn't again. */
    sessionArchived(sessionId: string): void {
      db.prepare("UPDATE rooms_members SET session_archived = 1 WHERE session_id = ?").run(
        sessionId,
      );
    },

    /** Whether this session is some room's own lead (joined with a key of its own). */
    isRoomLead(sessionId: string): boolean {
      return (
        db
          .prepare(
            "SELECT 1 FROM rooms_members WHERE name = ? AND session_id = ? AND key IS NOT NULL",
          )
          .get(LEAD, sessionId) !== undefined
      );
    },

    /** Whether the room has (or had) a member by this name. */
    hasMember(roomId: string, name: string): boolean {
      return (
        db
          .prepare("SELECT 1 FROM rooms_members WHERE room_id = ? AND name = ?")
          .get(roomId, name) !== undefined
      );
    },

    join(roomId: string, name: string, sessionId: string, key: string | null): void {
      db.prepare(
        "UPDATE rooms_members SET session_id = ?, key = ?, joined_at = ? WHERE room_id = ? AND name = ?",
      ).run(sessionId, key, now(), roomId, name);
    },

    /** Whether a member posts by a key of its own (the main lead, joined as `lead` before room leads, has none). */
    hasKey(roomId: string, name: string): boolean {
      const row = db
        .prepare("SELECT key FROM rooms_members WHERE room_id = ? AND name = ?")
        .get(roomId, name) as { key: string | null } | undefined;
      return Boolean(row?.key);
    },

    /** The member of a room whose key this is, if any. */
    memberByKey(roomId: string, key: string): string | undefined {
      const row = db
        .prepare("SELECT name FROM rooms_members WHERE room_id = ? AND key = ?")
        .get(roomId, key) as { name: string } | undefined;
      return row?.name;
    },

    addMessage(
      roomId: string,
      from: string,
      to: string,
      text: string,
      recipients: string[],
      replyTo: number | null = null,
      change: MemberChange | null = null,
      /** The message's id when its files were kept under it first, and what they are. */
      kept: { id: string; attachments: MessageAttachment[] } | null = null,
    ) {
      const id = kept?.id ?? randomUUID();
      const next = db
        .prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM rooms_messages WHERE room_id = ?")
        .get(roomId) as { seq: number };
      const waiting = Object.fromEntries(recipients.map((r) => [r, "waiting"]));
      db.prepare(
        `INSERT INTO rooms_messages (id, room_id, seq, from_name, to_name, text, recipients, reply_to, change, attachments, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        roomId,
        next.seq,
        from,
        to,
        text,
        JSON.stringify(waiting),
        replyTo,
        change === null ? null : JSON.stringify(change),
        kept && kept.attachments.length > 0 ? JSON.stringify(kept.attachments) : null,
        now(),
      );
      return this.message(id)!;
    },

    message(id: string): Message | undefined {
      const row = db.prepare("SELECT * FROM rooms_messages WHERE id = ?").get(id) as
        | MessageRow
        | undefined;
      return row && toMessage(row);
    },

    setDelivery(id: string, recipients: Record<string, Delivery>): Message {
      db.prepare("UPDATE rooms_messages SET recipients = ? WHERE id = ?").run(
        JSON.stringify(recipients),
        id,
      );
      return this.message(id)!;
    },

    /** A page of the log, oldest first: messages after `after` (a seq), at most `limit`. */
    messages(roomId: string, after = 0, limit = 200): Message[] {
      const rows = db
        .prepare("SELECT * FROM rooms_messages WHERE room_id = ? AND seq > ? ORDER BY seq LIMIT ?")
        .all(roomId, after, limit) as MessageRow[];
      return rows.map(toMessage);
    },

    /** These messages of a room by seq, oldest first; seqs not in the room are left out. */
    messagesBySeq(roomId: string, seqs: readonly number[]): Message[] {
      if (seqs.length === 0) return [];
      const rows = db
        .prepare(
          `SELECT * FROM rooms_messages WHERE room_id = ? AND seq IN (${seqs.map(() => "?").join(", ")}) ORDER BY seq`,
        )
        .all(roomId, ...seqs) as MessageRow[];
      return rows.map(toMessage);
    },

    /** The message at a seq of the room's log, if any. */
    messageAt(roomId: string, seq: number): Message | undefined {
      const row = db
        .prepare("SELECT * FROM rooms_messages WHERE room_id = ? AND seq = ?")
        .get(roomId, seq) as MessageRow | undefined;
      return row && toMessage(row);
    },

    /** The room and member name a session is, in a room not closed; undefined for none. */
    memberOfSession(sessionId: string): { roomId: string; name: string } | undefined {
      const row = db
        .prepare(
          `SELECT m.room_id AS roomId, m.name AS name FROM rooms_members m
           JOIN rooms_rooms r ON r.id = m.room_id
           WHERE m.session_id = ? AND m.removed_at IS NULL AND r.status IN ('open', 'paused')`,
        )
        .get(sessionId) as { roomId: string; name: string } | undefined;
      return row ? { roomId: row.roomId, name: row.name } : undefined;
    },

    /** Whether the room has a message with this seq. */
    hasSeq(roomId: string, seq: number): boolean {
      return (
        db
          .prepare("SELECT 1 FROM rooms_messages WHERE room_id = ? AND seq = ?")
          .get(roomId, seq) !== undefined
      );
    },

    /** The last `count` messages, oldest first. */
    recent(roomId: string, count: number): Message[] {
      const rows = db
        .prepare("SELECT * FROM rooms_messages WHERE room_id = ? ORDER BY seq DESC LIMIT ?")
        .all(roomId, count) as MessageRow[];
      return rows.map(toMessage).reverse();
    },

    /** Messages whose delivery to this member still waits, oldest first. */
    waitingFor(roomId: string, name: string): Message[] {
      const rows = db
        .prepare(
          `SELECT * FROM rooms_messages WHERE room_id = ? AND to_name = ? AND ${WAITING}
           ORDER BY seq`,
        )
        .all(roomId, name) as MessageRow[];
      return rows.map(toMessage).filter((m) => m.recipients[name] === "waiting");
    },

    /** The message that goes out ahead of the rest: the user's first after a stop, or null. */
    firstOut(roomId: string): string | null {
      const row = db.prepare("SELECT first_out FROM rooms_rooms WHERE id = ?").get(roomId) as
        | { first_out: string | null }
        | undefined;
      return row?.first_out ?? null;
    },

    setFirstOut(roomId: string, messageId: string | null): void {
      db.prepare("UPDATE rooms_rooms SET first_out = ? WHERE id = ?").run(messageId, roomId);
    },

    /** Every delivery still waiting in the room turns "not delivered" (a stop); the messages changed. */
    dropWaiting(roomId: string): Message[] {
      const rows = db
        .prepare(`SELECT * FROM rooms_messages WHERE room_id = ? AND ${WAITING} ORDER BY seq`)
        .all(roomId) as MessageRow[];
      return rows.map((row) => {
        const { id, recipients } = toMessage(row);
        const dropped = Object.fromEntries(
          Object.entries(recipients).map(([name, d]) => [
            name,
            d === "waiting" ? "not delivered" : d,
          ]),
        ) as Record<string, Delivery>;
        return this.setDelivery(id, dropped);
      });
    },

    /** The first message with a recipient still waiting, oldest first. */
    nextWaiting(roomId: string): Message | undefined {
      const rows = db
        .prepare(
          `SELECT * FROM rooms_messages WHERE room_id = ? AND ${WAITING}
           ORDER BY seq LIMIT 1`,
        )
        .all(roomId) as MessageRow[];
      return rows[0] && toMessage(rows[0]);
    },

    /** Open rooms with messages still waiting. */
    roomsWaiting(): string[] {
      const rows = db
        .prepare(
          `SELECT DISTINCT r.id FROM rooms_rooms r JOIN rooms_messages m ON m.room_id = r.id
           WHERE r.status = 'open' AND ${WAITING.replace("recipients", "m.recipients")}`,
        )
        .all() as { id: string }[];
      return rows.map((r) => r.id);
    },

    pauseAfter(): number {
      const row = db.prepare("SELECT pause_after FROM rooms_settings WHERE id = 1").get() as
        | { pause_after: number }
        | undefined;
      return row?.pause_after ?? DEFAULT_PAUSE_AFTER;
    },

    setPauseAfter(value: number): void {
      db.prepare(
        `INSERT INTO rooms_settings (id, pause_after) VALUES (1, ?)
         ON CONFLICT (id) DO UPDATE SET pause_after = excluded.pause_after`,
      ).run(value);
    },

    /**
     * The key rooms bound into the main lead's chat before room leads
     * (docs/specs/room-lead.md); a chat bound with it posts as the main lead.
     */
    mainLeadKey(): { key: string; sessionId: string | null } | null {
      const row = db.prepare("SELECT key, session_id FROM rooms_lead WHERE id = 1").get() as
        | { key: string; session_id: string | null }
        | undefined;
      return row ? { key: row.key, sessionId: row.session_id } : null;
    },

    /** The room's steer key, or null before its OK made one (a room opened before 002). */
    steerKeyIfAny(roomId: string): string | null {
      const row = db.prepare("SELECT steer_key FROM rooms_rooms WHERE id = ?").get(roomId) as
        | { steer_key: string | null }
        | undefined;
      return row?.steer_key ?? null;
    },

    /** The key the room's deliveries steer its members by, made on first use (the OK). */
    steerKey(roomId: string): string {
      const row = db.prepare("SELECT steer_key FROM rooms_rooms WHERE id = ?").get(roomId) as
        | { steer_key: string | null }
        | undefined;
      if (row?.steer_key) return row.steer_key;
      const key = randomUUID();
      db.prepare("UPDATE rooms_rooms SET steer_key = ? WHERE id = ?").run(key, roomId);
      return key;
    },

    /** Undoes `join` for every member of a room whose OK failed partway. */
    unjoinAll(roomId: string): void {
      db.prepare(
        "UPDATE rooms_members SET session_id = NULL, key = NULL, joined_at = NULL WHERE room_id = ?",
      ).run(roomId);
    },
  };
}

export type RoomsStore = ReturnType<typeof createRoomsStore>;
