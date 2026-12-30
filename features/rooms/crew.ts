// A room's crew (docs/specs/room-members.md): starting its own lead and its
// members, adding and removing members as the work needs them, and the log's
// record of each change. rooms.create, rooms.addMember, rooms.removeMember
// and rooms.approve (proposals from before) all start sessions through here,
// so a member starts the same way whoever adds it.

import { randomUUID } from "node:crypto";
import { VerbFailure, type VerbContext } from "@dev-hub/core";
import { LEAD, MAIN_LEAD, USER, type MemberChange, type Room } from "./contract.ts";
import {
  call,
  emit,
  flush,
  joinBrief,
  leadSession,
  limitResets,
  memberStart,
  POST_VERB,
  readRoster,
  ROOM_LEAD_VERB,
  type RoleFile,
} from "./rooms.ts";
import { briefSource, TICKET_BRIEF_VERB } from "./session-brief.ts";
import type { RoomsStore } from "./store.ts";

/** Per room, the crew change under way: adds, removes and a close run one at a time. */
const changing = new Map<string, Promise<unknown>>();

/** Runs a change to a room's crew after the one before it in that room. */
export function oneAtATime<T>(roomId: string, change: () => Promise<T>): Promise<T> {
  const before = changing.get(roomId) ?? Promise.resolve();
  const next = before.then(change, change);
  const settled = next.catch(() => undefined);
  changing.set(roomId, settled);
  void settled.finally(() => {
    if (changing.get(roomId) === settled) changing.delete(roomId);
  });
  return next;
}

/** The most members a room has at a time, besides its lead. */
export const MAX_MEMBERS = 8;

/** The verb that makes or reuses a linked ticket's workspace; absent while workspaces is off. */
const WORKSPACE_VERB = "workspaces.ensure";

/** The person's context for what only the person's OK may start (the lead, a role session). */
const asUser = (ctx: VerbContext): VerbContext =>
  ctx.caller === "agent"
    ? (ctx.as?.("user", ctx.session ? { session: ctx.session } : {}) ?? ctx)
    : ctx;

/** A room's members that are still in it (not removed). */
export const current = (room: Room) => room.members.filter((m) => !m.removedAt);

/** The roster of a project, by role name. */
export async function rosterOf(ctx: VerbContext, projectId: string) {
  return new Map((await readRoster(ctx, projectId)).map((r) => [r.name, r]));
}

/** The role a member would join as, refused when it isn't hired or can't join. */
export function roleFor(roster: Map<string, RoleFile>, name: string): RoleFile {
  const role = roster.get(name);
  if (!role) {
    throw new VerbFailure(
      `there is no role "${name}" in the library; rooms.roster lists the roles (a new agent ` +
        "is hired first: ask the recruiter with hiring.request)",
    );
  }
  if (role.problems.length > 0) {
    throw new VerbFailure(`the role ${name} can't join a room: ${role.problems.join("; ")}`);
  }
  return role;
}

/**
 * Who is changing the room's crew: the user, the room's own lead (from its
 * session) or the main lead (its current chat). Any other agent is refused.
 */
export async function managerOf(ctx: VerbContext, store: RoomsStore, room: Room): Promise<string> {
  if (ctx.caller !== "agent") return USER;
  const lead = room.members.find((m) => m.name === LEAD);
  if (ctx.session && lead?.sessionId === ctx.session && store.hasKey(room.id, LEAD)) return LEAD;
  if (ctx.session && ctx.session === (await leadSession(ctx))) return MAIN_LEAD;
  throw new VerbFailure(
    "only the room's lead, the main lead or the user adds and removes a room's members",
  );
}

/** Checks that the lead can lead a room in this project; refused while it is off or can't see it. */
export async function checkLead(ctx: VerbContext, projectId: string): Promise<void> {
  if (!ctx.verb?.(ROOM_LEAD_VERB)) {
    throw new VerbFailure(
      "a room always has its own lead, and the lead is off; the user turns it on in Settings",
    );
  }
  const { projectIds } = await call<{ projectIds: string[] }>(asUser(ctx), "lead.visible", {});
  if (!projectIds.includes(projectId)) {
    throw new VerbFailure(
      `the lead can't see project ${projectId}: tick it for the lead (Settings → Lead) first`,
    );
  }
}

/** The ticket's workspace a room linked to a ticket works in, made or reused; else undefined. */
async function workspaceOf(ctx: VerbContext, room: Room): Promise<string | undefined> {
  if (!ctx.verb?.(WORKSPACE_VERB)) return undefined;
  const out = await call<{ workspace: { path: string } | null }>(asUser(ctx), WORKSPACE_VERB, {
    projectId: room.projectId,
    roomId: room.id,
  });
  return out.workspace?.path;
}

/** Starts the room's own lead (as the user: lead.startRoomLead is theirs) and joins it. */
async function startLead(ctx: VerbContext, store: RoomsStore, room: Room): Promise<string> {
  const user = ctx.as?.("user") ?? ctx;
  const { sessionId } = await call<{ sessionId: string }>(user, ROOM_LEAD_VERB, {
    projectId: room.projectId,
    roomId: room.id,
    title: room.title,
  });
  try {
    const key = randomUUID();
    await call(user, "sessions.bind", {
      id: sessionId,
      verb: POST_VERB,
      bind: { projectId: room.projectId, roomId: room.id, from: key },
    });
    // Its room in its system prompt, which compaction keeps (T-63).
    await call(user, "sessions.setBrief", {
      id: sessionId,
      ...briefSource(room.projectId, room.id, LEAD),
    });
    // The person's one contact in the room: it asks, its plain turns aren't news (3.2).
    await call(user, "sessions.setContact", { id: sessionId, contact: "asks" });
    store.join(room.id, LEAD, sessionId, key);
    return sessionId;
  } catch (error) {
    await retireLead(ctx, sessionId);
    throw error;
  }
}

/** A room lead that never got a turn: retired, and its empty session goes. */
async function retireLead(ctx: VerbContext, sessionId: string): Promise<void> {
  const user = ctx.as?.("user") ?? ctx;
  await call(user, "lead.endRoomLead", { sessionId }).catch(() => undefined);
  await call(user, "sessions.remove", { id: sessionId }).catch(() => undefined);
}

/**
 * Starts one member as its role, in the room's project (the ticket's
 * workspace when the room is linked to one), with its join brief as its first
 * prompt, and joins it. Started as the user (a role session is the user's
 * to start) with the room's lead as its startedBy, so the lead steers it.
 * Refused, and stopped again, when the room closed or the member was removed
 * while it started.
 */
async function startMember(
  ctx: VerbContext,
  store: RoomsStore,
  roomId: string,
  name: string,
  role: RoleFile,
  roster: Map<string, { description: string | null }>,
  directory: string | undefined,
): Promise<string> {
  const room = store.get(roomId)!;
  const { projectId } = room;
  const key = randomUUID();
  // Started as the user, on the room's behalf: the room's lead is its startedBy, so it
  // steers it (room-lead.md 3), whoever added it. A room without a lead: the caller's.
  const lead = room.members.find((m) => m.name === LEAD && !m.removedAt)?.sessionId;
  const starter = lead ? (ctx.as?.("user", { session: lead }) ?? ctx) : asUser(ctx);
  const { session } = await call<{ session: { id: string } }>(starter, "sessions.start", {
    projectId,
    prompt: joinBrief(store, room, name, roster),
    // No mode: members start in the user's start mode, never the role file's.
    steerKey: store.steerKey(roomId),
    ...(directory ? { directory } : {}),
    ...memberStart(role, name, { projectId, roomId, from: key }),
    // Its name, role and room in its system prompt (T-63), and, while tickets runs, the
    // ticket the room is linked to: tickets learns of the session only after this start.
    briefs: [
      briefSource(projectId, roomId, name),
      ...(ctx.verb?.(TICKET_BRIEF_VERB)
        ? [{ verb: TICKET_BRIEF_VERB, bind: { projectId, roomId, member: name } }]
        : []),
    ],
  });
  const now = store.get(roomId);
  const still = now?.members.find((m) => m.name === name);
  if (!now || now.status === "closed" || !still || still.removedAt) {
    await stopAll(ctx, store, roomId, [session.id]);
    throw new VerbFailure(`${name} didn't join: the room closed or removed it while it started`);
  }
  store.join(roomId, name, session.id, key);
  // Not needed for the room to work: a failed rename leaves the member as it is.
  await call(asUser(ctx), "sessions.rename", {
    id: session.id,
    title: `${name} · ${room.title}`,
  }).catch(() => undefined);
  return session.id;
}

/** Stops sessions a failed start began (with the room's steer key) and archives them: no room has them. */
async function stopAll(ctx: VerbContext, store: RoomsStore, roomId: string, ids: string[]) {
  const steerKey = store.steerKeyIfAny(roomId);
  for (const id of ids) {
    await call(asUser(ctx), "sessions.stop", { id, ...(steerKey ? { steerKey } : {}) }).catch(
      () => undefined,
    );
    await call(asUser(ctx), "sessions.archive", { id, ifIdle: true }).catch(() => undefined);
  }
}

/**
 * Starts a room's crew: its own lead (when `withLead`), then each named
 * member. Whole or nothing: on a failure what started stops, the room lead
 * retires, the joins are forgotten, and the error is thrown. The room lead's
 * join brief is sent last, so it lists the members.
 */
export async function startCrew(
  ctx: VerbContext,
  store: RoomsStore,
  roomId: string,
  names: readonly string[],
  roster: Map<string, RoleFile>,
  withLead: boolean,
): Promise<void> {
  const room = store.get(roomId)!;
  const directory = names.length > 0 ? await workspaceOf(ctx, room) : undefined;
  const started: string[] = [];
  let lead: string | null = null;
  try {
    if (withLead) lead = await startLead(ctx, store, room);
    for (const name of names) {
      const member = room.members.find((m) => m.name === name)!;
      started.push(
        await startMember(
          ctx,
          store,
          roomId,
          name,
          roleFor(roster, member.role),
          roster,
          directory,
        ),
      );
    }
  } catch (error) {
    await stopAll(ctx, store, roomId, started);
    if (lead) await retireLead(ctx, lead);
    store.unjoinAll(roomId);
    throw error;
  }
  if (lead) {
    await call(ctx.as?.("user") ?? ctx, "sessions.send", {
      id: lead,
      text: joinBrief(store, store.get(roomId)!, LEAD, roster),
      from: "dev-hub",
    }).catch((error: unknown) =>
      console.error(`dev-hub: the lead's brief for room ${roomId} failed`, error),
    );
  }
}

/** The change's line in the log, as the lead gets it when it is told. */
function changeText(by: string, change: MemberChange): string {
  const who = by === USER ? "The user" : by === MAIN_LEAD ? "The main lead" : "The room's lead";
  const what =
    change.action === "added"
      ? `added \`${change.member}\` (${change.role}) to the room`
      : `removed \`${change.member}\` (${change.role}) from the room`;
  return `${who} ${what}${change.reason ? `: ${change.reason}` : "."}`;
}

/**
 * Records a change to the crew in the room's log. One by the user or the
 * main lead is delivered to `lead`, so the room's lead knows its crew; one by
 * the room's lead is for the user (nothing is delivered).
 */
export async function logChange(
  ctx: VerbContext,
  store: RoomsStore,
  room: Room,
  by: string,
  change: MemberChange,
): Promise<void> {
  const lead = by !== LEAD && store.hasKey(room.id, LEAD);
  const message = store.addMessage(
    room.id,
    by,
    lead ? LEAD : USER,
    changeText(by, change),
    lead ? [LEAD] : [],
    null,
    change,
  );
  emit(ctx, { type: "rooms.message", roomId: room.id, projectId: room.projectId, message });
  await flush(ctx, room.id);
}

/**
 * Before an agent adds a member: the room must be running (not paused by the
 * loop guard) and Claude's usage limit not holding, since a member's start is
 * a turn. The user's add is never held.
 */
export async function checkAgentAdd(
  ctx: VerbContext,
  status: Room["status"],
  by: string,
): Promise<void> {
  if (by === USER) return;
  if (status === "paused") {
    throw new VerbFailure(
      "the room is paused by the loop guard; members are added once the user posts or resumes it",
    );
  }
  const resets = await limitResets(ctx, [null]);
  if (resets) {
    throw new VerbFailure(`Claude's usage limit holds until ${resets}; add the member after that`);
  }
}

/** An agent's add counts once toward the loop guard, as a delivered message does. */
export function countAdd(ctx: VerbContext, store: RoomsStore, roomId: string, by: string): void {
  if (by === USER) return;
  // The main lead's change is delivered to the room's lead, and that delivery counts.
  if (by === MAIN_LEAD && store.hasKey(roomId, LEAD)) return;
  const now = store.get(roomId)!;
  const count = now.sincePerson + 1;
  const pauseAfter = store.pauseAfter();
  const status =
    now.status === "open" && pauseAfter > 0 && count >= pauseAfter ? "paused" : now.status;
  emit(ctx, {
    type: "rooms.upserted",
    room: store.update(roomId, { sincePerson: count, status }),
  });
}

/** Adds one member to a running room and starts it; on a failure nothing of it stays. */
export async function addMember(
  ctx: VerbContext,
  store: RoomsStore,
  room: Room,
  member: { name: string; role: string; part: string | null },
  roster: Map<string, RoleFile>,
): Promise<void> {
  const role = roleFor(roster, member.role);
  store.addMember(room.id, member);
  try {
    const directory = await workspaceOf(ctx, room);
    await startMember(ctx, store, room.id, member.name, role, roster, directory);
  } catch (error) {
    store.dropMember(room.id, member.name);
    throw error;
  }
}

/** Checks a new member's name: not reserved, not taken now or before in this room. */
export function checkName(store: RoomsStore, roomId: string | null, names: readonly string[]) {
  const reserved = names.filter((n) => [LEAD, MAIN_LEAD, "all", USER].includes(n));
  if (reserved.length > 0) {
    throw new VerbFailure(`${reserved.join(", ")} is reserved; pick another member name`);
  }
  const twice = names.filter((n, i) => names.indexOf(n) !== i);
  if (twice.length > 0) throw new VerbFailure(`member names must differ: ${twice.join(", ")}`);
  const taken = roomId ? names.filter((n) => store.hasMember(roomId, n)) : [];
  if (taken.length > 0) {
    throw new VerbFailure(
      `${taken.join(", ")} is taken in this room (a removed member keeps its name); pick another`,
    );
  }
}
