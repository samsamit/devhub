// What rooms hears and tells (docs/specs/room-one-chat.md 3.3, 3.4). The
// lead is the person's one contact, so its plain turns are no news; a
// message for the person makes the lead's session unread instead. What the
// lead writes to them in its turns is such a message, and the person's answer to its
// question is one from them (3.5), so the room's chat holds both sides. And the
// lead, not the person, hears when a member fails. All run in rooms' own
// context, as the runtime hands it to the `on` handlers: rooms' doing, not
// the agent's whose post or failure set it off.

import type { HubEvent, VerbContext } from "@dev-hub/core";
import { LEAD, USER, type Message, type Room } from "./contract.ts";
import { call, emit, flush, personSpoke, POST_VERB, tellLead } from "./rooms.ts";
import { createRoomsStore } from "./store.ts";

/** A message for the person (not a crew change) marks the room's lead session unread. */
export async function messagePosted(event: HubEvent, ctx: VerbContext): Promise<void> {
  const { roomId, message } = event as unknown as { roomId: string; message: Message };
  if (message.to !== USER || message.change) return;
  // Only when it is new: the same message comes again only with a delivery, which it has none of.
  if (Object.keys(message.recipients).length > 0) return;
  if (!ctx.verb?.("sessions.markUnread")) return;
  const store = createRoomsStore(ctx.db);
  const room = store.get(roomId);
  // A room from before T-67 has no lead of its own: its row reads lastForYou instead.
  const lead = room?.members.find((m) => m.name === LEAD && !m.removedAt)?.sessionId;
  if (!room || !lead || !store.hasKey(roomId, LEAD)) return;
  // A lead whose session was deleted has nothing to mark.
  await call(ctx, "sessions.markUnread", { id: lead, unlessViewed: true }).catch(() => undefined);
}

/** What rooms reads of a session's chat items (`sessions.item`, `sessions.transcript`). */
type Item = {
  id: string;
  kind: string;
  text?: string;
  isError?: boolean;
  name?: string;
  input?: Record<string, unknown>;
  status?: string;
  answers?: Record<string, string> | null;
};

/** rooms.post as a session's tool: its name there ends with this. */
const POST_TOOL = `__${POST_VERB.replace(".", "_")}`;

/** The lead posted to the person itself, and the post went through. */
const postedToUser = (item: Item) =>
  item.kind === "tool" &&
  item.status === "done" &&
  item.input?.to === USER &&
  Boolean(item.name?.endsWith(POST_TOOL));

/** The id prefix of the notice that ends an interrupted turn, which stores no result. */
const INTERRUPTED = "interrupted:";

/** Where a stretch of the lead's words ends: its turn's end, or a question it asks in it. */
const endsStretch = (i: Item) =>
  i.kind === "result" || i.kind === "question" || i.id.startsWith(INTERRUPTED);

/**
 * What the lead wrote to the person in the stretch that item `endId` ends: its
 * last text. Null when it wrote none, or when its last call since anyone last
 * wrote to it was its own post to them: the text then only repeats that post.
 * An earlier post hides nothing: saying a thing twice beats losing it.
 */
function wordsBefore(items: readonly Item[], endId: string): string | null {
  const before = items.slice(
    0,
    items.findIndex((i) => i.id === endId),
  );
  const stretch = before.slice(before.findLastIndex(endsStretch) + 1);
  const lastCall = stretch
    .slice(stretch.findLastIndex((i) => i.kind === "user") + 1)
    // The question's own call still runs.
    .findLast((i) => i.kind === "tool" && i.status !== "running");
  if (lastCall && postedToUser(lastCall)) return null;
  return stretch.findLast((i) => i.kind === "assistant" && i.text?.trim())?.text ?? null;
}

/**
 * The room's chat holds the whole talk between the person and the lead
 * (room-one-chat.md 3.5). A lead writes to the person as a turn ends or before
 * it asks, as in any chat, and they answer its questions on a card: none of
 * these is a post, so rooms logs them. An answer has no recipients: the lead
 * has it already, and the room delivers nothing.
 */
export async function leadTalked(event: HubEvent, ctx: VerbContext): Promise<void> {
  const { sessionId, item } = event as unknown as { sessionId: string; item: Item };
  // Every item of every session comes by here: the kind first, then the database.
  const answered = item.kind === "question" ? item.answers : null;
  const wrote =
    item.kind === "result" ? !item.isError : item.kind === "question" && item.status === "pending";
  if (!wrote && !answered) return;
  const store = createRoomsStore(ctx.db);
  const roomLed = (): Room | undefined => {
    const member = store.memberOfSession(sessionId);
    return member?.name === LEAD && store.hasKey(member.roomId, LEAD)
      ? store.get(member.roomId)
      : undefined;
  };
  const room = roomLed();
  if (!room) return;
  const log = (from: string, to: string, text: string) => {
    const message = store.addMessage(room.id, from, to, text, []);
    emit(ctx, { type: "rooms.message", roomId: room.id, projectId: room.projectId, message });
  };
  if (answered) {
    const text = Object.entries(answered)
      // A question's first line is its heading (T-114): the log names the question by it.
      .map(
        ([question, answer]) =>
          `${answer}\nIn answer to: ${question.trim().split("\n")[0]!.trim()}`,
      )
      .join("\n\n");
    log(USER, LEAD, text);
    personSpoke(ctx, store, room);
    await flush(ctx, room.id);
    return;
  }
  const { items } = await call<{ items: Item[] }>(ctx, "sessions.transcript", { id: sessionId });
  const text = wordsBefore(items, item.id);
  // Closed meanwhile: its log has ended.
  if (text === null || !roomLed()) return;
  log(LEAD, USER, text);
  emit(ctx, { type: "rooms.upserted", room: store.get(room.id)! });
}

/** The last status rooms saw of each member's session: one change of status, one message. */
const seen = new Map<string, string>();

/** Forgets the statuses seen (rooms' stop hook): the next start sees each session anew. */
export const forgetStatuses = () => seen.clear();

/**
 * Archives the sessions no room works with any more (T-96): a member's that left, every
 * one of a closed room. Never mid-turn or while one waits for the person (an agent's remove
 * leaves a session the user loosened running): it goes once its turn ends. Once each, so
 * one the person brings back stays, until the room closes.
 */
export async function archiveLeft(
  ctx: VerbContext,
  of: { roomId?: string; sessionId?: string } = {},
): Promise<void> {
  if (!ctx.verb?.("sessions.archive")) return;
  const store = createRoomsStore(ctx.db);
  for (const id of store.sessionsToArchive(of)) {
    try {
      const { refused } = await call<{ refused?: string }>(ctx, "sessions.archive", {
        id,
        ifIdle: true,
      });
      if (!refused) store.sessionArchived(id);
    } catch {
      // Deleted, or dev-hub is shutting down: the next start tries again.
    }
  }
}

/**
 * A member's session failed: its lead hears it once, through the room's queue. One whose
 * member left, or whose room closed, is archived when its turn ends.
 */
export async function sessionChanged(event: HubEvent, ctx: VerbContext): Promise<void> {
  const { session } = event as unknown as {
    session?: { id: string; parentId: string | null; status: string };
  };
  if (!session || session.parentId !== null) return;
  const before = seen.get(session.id);
  const store = createRoomsStore(ctx.db);
  const member = store.memberOfSession(session.id);
  if (!member) {
    seen.delete(session.id);
    await archiveLeft(ctx, { sessionId: session.id });
    return;
  }
  seen.set(session.id, session.status);
  // A failure of the lead shows to the person; one seen already is no new failure, nor is
  // the first sight of a session (after a restart: it failed before, and the lead was told).
  if (member.name === LEAD || session.status !== "error" || before === undefined) return;
  if (before === "error") return;
  const room = store.get(member.roomId)!;
  const about = `${member.name}'s session failed`;
  const told = tellLead(
    ctx,
    store,
    room,
    `${about}. Read its end with sessions_transcript, then send it on, replace it or tell ` +
      "the user.",
    about,
  );
  if (told) await flush(ctx, room.id);
}

/**
 * A member left the room, or the room closed: its session is archived, and the
 * person's if they write to it: it may ask then and its turns are news
 * (`contact` all). In rooms' own
 * context: the room's lead may remove a member, but giving the session back
 * is rooms' doing, never the agent's call. Unchanged contacts change nothing.
 */
export async function roomChanged(event: HubEvent, ctx: VerbContext): Promise<void> {
  const { room } = event as unknown as { room: Room };
  await archiveLeft(ctx, { roomId: room.id });
  if (!ctx.verb?.("sessions.setContact")) return;
  const store = createRoomsStore(ctx.db);
  const gone = room.members.filter(
    (m) =>
      m.sessionId &&
      (room.status === "closed" || m.removedAt) &&
      // The main lead joined before room leads isn't rooms' to change.
      (m.name !== LEAD || store.hasKey(room.id, LEAD)),
  );
  for (const m of gone) {
    await call(ctx, "sessions.setContact", { id: m.sessionId, contact: "all" }).catch(
      () => undefined,
    );
  }
}
