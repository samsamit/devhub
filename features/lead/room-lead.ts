// Room leads (docs/specs/room-lead.md): a lead session of its own for each room
// with the lead, so room traffic stays in the room. The rooms feature asks for
// one (lead.startRoomLead) on the person's OK; this feature owns what it is:
// the lead's profile and notes with a brief for one room, kept to the room's
// project, its notes read-only. `lead_room_leads` keeps which sessions are
// room leads, for their scope, their limits and the main lead's wake.

import { PROMPT_PART_SEPARATOR, type DatabaseSync, type VerbContext } from "@dev-hub/core";
import { leadBriefParts, type FeatureInfo, type RoomOfLead } from "./brief.ts";
import { call, createLeadStore, LEAD_AGENT, seenProjectIds } from "./lead.ts";

export const roomLeadMigration = {
  id: "005-room-leads",
  sql: `CREATE TABLE lead_room_leads (
      session_id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      asked INTEGER NOT NULL DEFAULT 0,
      closed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX lead_room_leads_room ON lead_room_leads (room_id);`,
};

/** The read verb a room lead's session asks for its scope on every tool call. */
export const ROOM_SCOPE_VERB = "lead.roomScope";

/** The verbs a room lead calls most, loaded in full at the start; tool search finds the rest. */
export const ROOM_LEAD_UP_FRONT = [
  "rooms.post",
  "rooms.messages",
  "rooms.addMember",
  "rooms.removeMember",
  "rooms.roster",
  "pages.create",
  "pages.update",
  "pages.get",
  "hub.openView",
  "hub.features",
];

export type RoomLead = {
  sessionId: string;
  roomId: string;
  projectId: string;
  /** The room's title. */
  title: string;
  /** A message from the person reached it and its turn on it hasn't ended yet. */
  asked: boolean;
  closed: boolean;
};

type Row = {
  session_id: string;
  room_id: string;
  project_id: string;
  title: string;
  asked: number;
  closed: number;
};

const toLead = (r: Row): RoomLead => ({
  sessionId: r.session_id,
  roomId: r.room_id,
  projectId: r.project_id,
  title: r.title,
  asked: r.asked === 1,
  closed: r.closed === 1,
});

export function createRoomLeadStore(db: DatabaseSync) {
  return {
    add(lead: { sessionId: string; roomId: string; projectId: string; title: string }) {
      db.prepare(
        `INSERT INTO lead_room_leads (session_id, room_id, project_id, title, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(lead.sessionId, lead.roomId, lead.projectId, lead.title, new Date().toISOString());
    },
    bySession(sessionId: string): RoomLead | undefined {
      const row = db
        .prepare("SELECT * FROM lead_room_leads WHERE session_id = ?")
        .get(sessionId) as Row | undefined;
      return row && toLead(row);
    },
    /** The room's leads, the latest last (a room has one; a failed start may leave another). */
    byRoom(roomId: string): RoomLead[] {
      return (
        db
          .prepare("SELECT * FROM lead_room_leads WHERE room_id = ? ORDER BY created_at, rowid")
          .all(roomId) as Row[]
      ).map(toLead);
    },
    open(): RoomLead[] {
      return (
        db.prepare("SELECT * FROM lead_room_leads WHERE closed = 0 ORDER BY rowid").all() as Row[]
      ).map(toLead);
    },
    setAsked(sessionId: string, asked: boolean) {
      db.prepare("UPDATE lead_room_leads SET asked = ? WHERE session_id = ?").run(
        asked ? 1 : 0,
        sessionId,
      );
    },
    setClosed(sessionId: string) {
      db.prepare("UPDATE lead_room_leads SET closed = 1 WHERE session_id = ?").run(sessionId);
    },
  };
}

/** The room lead whose session calls, if the caller is one. */
export function roomLeadOf(ctx: VerbContext): RoomLead | undefined {
  return ctx.session ? createRoomLeadStore(ctx.db).bySession(ctx.session) : undefined;
}

/** A room lead's session profile: the lead's, with its brief for one room and its own scope verb. */
export async function roomLeadProfile(ctx: VerbContext, room: RoomOfLead) {
  const { features } = await call<{ features: FeatureInfo[] }>(ctx, "hub.features", {});
  const store = createLeadStore(ctx.db);
  // Renewed on every feature switch: a project the lead no longer sees gives none of its notes.
  const sees = (await seenProjectIds(ctx)).includes(room.projectId);
  const memory = {
    ...store.notes(),
    previousSessionId: null,
    roomProject: sees ? store.projectNotes(room.projectId) : { text: "", at: null },
  };
  const parts = leadBriefParts(features, memory, room);
  return {
    appendSystemPrompt: parts.map((part) => part.text).join(PROMPT_PART_SEPARATOR),
    scopeVerb: ROOM_SCOPE_VERB,
    askUser: true,
    agent: LEAD_AGENT.key,
    upFront: ROOM_LEAD_UP_FRONT,
  };
}

/**
 * Renews the open room leads' stored profiles when the running features
 * change, so their briefs' feature lines are the running ones from their next
 * turn. A room lead's notes stay those of its launch, as a lead chat's do.
 */
export async function stampRoomLeads(ctx: VerbContext): Promise<void> {
  const user = ctx.as?.("user") ?? ctx;
  const open = createRoomLeadStore(ctx.db).open();
  if (open.length === 0) return;
  // A session the person deleted has nothing to renew.
  const { sessions } = await call<{ sessions: { id: string }[] }>(user, "sessions.list", {});
  const there = new Set(sessions.map((s) => s.id));
  for (const lead of open.filter((l) => there.has(l.sessionId))) {
    try {
      const profile = await roomLeadProfile(user, {
        id: lead.roomId,
        title: lead.title,
        projectId: lead.projectId,
      });
      await call(user, "sessions.setProfile", { id: lead.sessionId, profile, restart: true });
    } catch (error) {
      console.error(`dev-hub: couldn't renew room lead ${lead.sessionId}'s profile`, error);
    }
  }
}
