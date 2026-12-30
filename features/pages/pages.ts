// Pages' rules (docs/specs/pages.md 3): titles, size, edits, and the ticket a
// page links to, read through tickets' own verb (D8).

import { VerbFailure, type VerbContext } from "@dev-hub/core";
import { HTML_MAX, TITLE_MAX, UNUSED_KEPT_MS, type Chat, type Page } from "./contract.ts";
import { pageText } from "./context.ts";
import { syncExport } from "./export.ts";
import { pagesStore, usesFile } from "./store.ts";

export type Deps = {
  now: () => Date;
  newId: () => string;
  /** Where pages.attach also takes files from besides the project (default: the OS's temp folders). */
  tempFolders?: readonly string[];
  /** pages.attach's caps in bytes (default: FILE_MAX and PAGE_FILES_MAX). */
  caps?: { file: number; page: number };
};
export const realDeps: Deps = { now: () => new Date(), newId: () => crypto.randomUUID() };

export function checkTitle(title: string): string {
  const t = title.trim();
  if (t.length === 0) throw new VerbFailure("a page needs a title");
  if (/[\r\n]/.test(t)) throw new VerbFailure("a page's title is one line");
  if (t.length > TITLE_MAX)
    throw new VerbFailure(`a page's title is at most ${TITLE_MAX} characters`);
  return t;
}

export function checkHtml(html: string): string {
  if (html.length > HTML_MAX) {
    throw new VerbFailure(
      `the page is ${html.length} characters; at most ${HTML_MAX}: split it into pages`,
    );
  }
  return html;
}

function call(ctx: VerbContext) {
  if (!ctx.call) throw new Error("pages needs ctx.call");
  return ctx.call;
}

/** Refuses a project that isn't in dev-hub's list. */
export async function checkProject(ctx: VerbContext, projectId: string): Promise<void> {
  const { projects } = (await call(ctx)("projects.list", { includeHidden: true })) as {
    projects: { id: string }[];
  };
  if (!projects.some((p) => p.id === projectId)) {
    throw new VerbFailure(`no project "${projectId}"; projects.list lists them`);
  }
}

/** The ticket by id or key, read through tickets.get; refused while tickets is off. */
export async function ticketOf(
  ctx: VerbContext,
  projectId: string,
  ticketId: string,
): Promise<{ id: string; key: string }> {
  if (ctx.verb && !ctx.verb("tickets.get")) {
    throw new VerbFailure("the tickets feature is off, so a page can't be linked to a ticket");
  }
  const { ticket } = (await call(ctx)("tickets.get", { projectId, ticketId })) as {
    ticket: { id: string; key: string };
  };
  return { id: ticket.id, key: ticket.key };
}

/**
 * The ticket of the project the calling session works on, when it is linked
 * to exactly one (session-tools.md 7): a ticket session's page goes on its
 * ticket. Best-effort: no session, tickets off or a failure link none.
 */
export async function sessionTicket(
  ctx: VerbContext,
  projectId: string,
): Promise<{ id: string; key: string } | null> {
  if (!ctx.session || (ctx.verb && !ctx.verb("tickets.list"))) return null;
  try {
    const { tickets } = (await call(ctx)("tickets.list", { projectId, category: "all" })) as {
      tickets: { id: string; key: string; sessionIds?: string[] }[];
    };
    const own = tickets.filter((t) => t.sessionIds?.includes(ctx.session!));
    return own.length === 1 ? { id: own[0]!.id, key: own[0]!.key } : null;
  } catch {
    return null;
  }
}

/** The page in the project, or a failure saying so. */
export function pageIn(ctx: VerbContext, projectId: string, id: string): Page {
  const page = pagesStore(ctx.db).get(projectId, id);
  if (!page) throw new VerbFailure(`no page "${id}" in this project; pages.list lists them`);
  return page;
}

/** Saves a changed page as one more revision, by the calling session, and emits it. */
export function saveRevision(
  ctx: VerbContext,
  deps: Deps,
  page: Page,
  change: Partial<Page>,
): Page {
  const now = deps.now();
  const store = pagesStore(ctx.db);
  // A file the new HTML doesn't use goes 24 hours after its attach (T-98).
  const html = change.html ?? page.html;
  for (const file of page.files) {
    if (usesFile(html, file.name)) continue;
    if (now.getTime() - Date.parse(file.attachedAt) <= UNUSED_KEPT_MS) continue;
    store.dropFile(page.id, file.name);
    // The store forgets it at once; only the file's removal on disk is awaited later.
    void ctx.files?.remove(page.id, file.name).catch(() => {});
  }
  store.save({
    ...page,
    ...change,
    revision: page.revision + 1,
    updatedBy: ctx.session ?? null,
    updatedAt: now.toISOString(),
  });
  const next = store.byId(page.id)!;
  syncExport(next);
  ctx.emit({ type: "pages.saved", page: next });
  return next;
}

type RoomRow = { id: string; members: { name?: string; sessionId?: string | null }[] };

/** A room's own lead member's name: rooms' `LEAD`, which pages can't import (D8). */
const ROOM_LEAD = "lead";

/**
 * A page this session just saved is what the chat it is now has (page-context.md
 * 3): its own session's chat, or a room's when it is that room's lead (a room's
 * record is what its lead got). So the person's next message doesn't send the
 * chat its own edits back as changes. Only a record that was current before the
 * save moves (`before` null: the page is new): a change someone else made in
 * between still shows. Best-effort: a failed room lookup moves only the session's.
 */
export async function noteOwnSave(ctx: VerbContext, before: Page | null, after: Page) {
  if (!ctx.session) return;
  const store = pagesStore(ctx.db);
  const own = after.chats.filter((c) => c.kind === "session" && c.id === ctx.session);
  if (after.chats.some((c) => c.kind === "room")) {
    const led = await roomsOf(ctx, after.projectId).then(
      (rooms) =>
        rooms.filter((r) =>
          r.members.some((m) => m.name === ROOM_LEAD && m.sessionId === ctx.session),
        ),
      () => [],
    );
    own.push(...after.chats.filter((c) => c.kind === "room" && led.some((r) => r.id === c.id)));
  }
  const had = before && pageText(before.html);
  for (const chat of own) {
    const sent = store.sent(after.id, chat);
    const current = before
      ? sent?.revision === before.revision && sent.text === had
      : sent?.revision === null;
    if (current) store.recordSent(after.id, chat, after.revision, pageText(after.html));
  }
}

/** The project's rooms, through rooms' own verb; none while rooms is off. */
async function roomsOf(ctx: VerbContext, projectId: string): Promise<RoomRow[]> {
  if (ctx.verb && !ctx.verb("rooms.list")) return [];
  const { rooms } = (await call(ctx)("rooms.list", { projectId })) as { rooms: RoomRow[] };
  return rooms;
}

/**
 * The chat a page written by this session links to (page-context.md 2): the
 * session's room when it is a member of one in the project, else the session;
 * none for the person or the CLI. Best-effort: a failed room lookup links the
 * session.
 */
export async function writerChat(ctx: VerbContext, projectId: string): Promise<Chat | null> {
  if (!ctx.session) return null;
  try {
    const room = (await roomsOf(ctx, projectId)).find((r) =>
      r.members.some((m) => m.sessionId === ctx.session),
    );
    if (room) return { kind: "room", id: room.id };
  } catch {
    // The session, then.
  }
  return { kind: "session", id: ctx.session };
}

/**
 * Refuses a chat a page can't be linked to (page-context.md 2). The person may
 * link any session or room of the page's project. An agent only its own chat:
 * its own session, or a room it is a member of; a linked page goes with every
 * message the person sends there, so an agent can't put one in another
 * session's context (ADR 0002 keeps sessions it didn't start out of its reach).
 */
export async function checkChat(ctx: VerbContext, projectId: string, chat: Chat): Promise<void> {
  const agent = ctx.caller === "agent";
  if (chat.kind === "session") {
    if (chat.id === ctx.session) return;
    if (agent) {
      throw new VerbFailure(
        "an agent links a page to its own session or room only; the user links others",
      );
    }
    if (ctx.verb && !ctx.verb("sessions.list")) {
      throw new VerbFailure("the sessions feature is off, so a page can't be linked to a session");
    }
    const { sessions } = (await call(ctx)("sessions.list", { projectId })) as {
      sessions: { id: string }[];
    };
    if (!sessions.some((s) => s.id === chat.id)) {
      throw new VerbFailure(`no session "${chat.id}" in this project; sessions.list lists them`);
    }
    return;
  }
  if (ctx.verb && !ctx.verb("rooms.list")) {
    throw new VerbFailure("the rooms feature is off, so a page can't be linked to a room");
  }
  const room = (await roomsOf(ctx, projectId)).find((r) => r.id === chat.id);
  if (!room) throw new VerbFailure(`no room "${chat.id}" in this project; rooms.list lists them`);
  if (agent && !room.members.some((m) => m.sessionId && m.sessionId === ctx.session)) {
    throw new VerbFailure(
      "an agent links a page to its own session or room only; the user links others",
    );
  }
}
