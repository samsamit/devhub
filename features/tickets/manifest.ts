// Tickets (D18): pieces of work in one project, each with a key, a title, a
// state and the fields of the project's structure, and the sessions working
// on it. Starting work hands the ticket to the new session in its first
// message; each linked session may rewrite its own ticket's fields and post
// to its comment thread through bound verbs. dev-hub never writes a ticket on
// its own. A project shapes its structure, card and page as customisations
// (P8, customisations.ts).

import { defineFeature, type CustomisationItem, type VerbContext } from "@dev-hub/core";
import { ticketContext } from "./context.ts";
import { customisations } from "./customisations.ts";
import { featuresChanged, notePublished, structureChanged } from "./restructure.ts";
import { bindMembers, roomsIn, sessionIds, type RoomLite } from "./rooms.ts";
import { pruneHistory } from "./history.ts";
import { migrations } from "./store.ts";
import { asUser, call, linksStore, readBinding, republish } from "./tickets.ts";
import { adopt } from "./verbs/adopt.ts";
import { presets } from "./verbs/board-presets.ts";
import { enrich } from "./verbs/enrich.ts";
import { provide } from "./verbs/provide.ts";
import { comment, comments } from "./verbs/comment.ts";
import { create } from "./verbs/create.ts";
import { remove } from "./verbs/delete.ts";
import { history } from "./verbs/history.ts";
import { get } from "./verbs/get.ts";
import { link } from "./verbs/link.ts";
import { nameBrief } from "./session-brief.ts";
import { sessionBrief } from "./verbs/session-brief.ts";
import { list } from "./verbs/list.ts";
import { setFields } from "./verbs/set-fields.ts";
import { start } from "./verbs/start.ts";
import { update } from "./verbs/update.ts";

/**
 * While rooms runs at tickets' start: links to rooms removed meanwhile go,
 * and linked rooms' members not bound yet get bound.
 */
async function checkRooms(ctx: VerbContext) {
  try {
    const rooms = await roomsIn(ctx);
    const store = linksStore(ctx);
    if (rooms) await republish(ctx, store.sweepRooms(new Set(rooms.map((r) => r.id))));
    if (!rooms?.length) return;
    const known = await sessionIds(ctx);
    for (const room of rooms) await bindMembers(ctx, store, room, known);
  } catch (error) {
    console.error("dev-hub: tickets couldn't check its room links", error);
  }
}

/**
 * Sessions linked before the bound read reached the project's other tickets
 * (LOCAL-64; before LOCAL-58 they had no bound read at all) get it once, as
 * the user, without being linked again. A row goes once its read is bound, or
 * when its link or its session is gone; a bind that fails meanwhile is tried
 * again on the next start.
 */
async function rebindReads(ctx: VerbContext) {
  const store = linksStore(ctx);
  const pending = store.toRebind();
  if (pending.length === 0) return;
  const known = await sessionIds(ctx);
  for (const { sessionId, ticketId } of pending) {
    const projectId = ticketId && store.projectOf(ticketId);
    if (!projectId || !known.has(sessionId)) {
      store.rebound(sessionId);
      continue;
    }
    try {
      await call(asUser(ctx), "sessions.bind", {
        id: sessionId,
        ...readBinding(projectId, ticketId),
      });
      // And its ticket in its system prompt from its next launch (T-63, migration 008):
      // tried once, logged when refused; the brief isn't worth a retry every start.
      await nameBrief(ctx, sessionId, projectId);
      store.rebound(sessionId);
    } catch (error) {
      console.error(`dev-hub: tickets couldn't bind ${sessionId}'s ticket read again`, error);
    }
  }
}

export default defineFeature({
  name: "tickets",
  description:
    "Tickets: pieces of work in one project, each with a key (T-12), a title, a state from " +
    "the project's ordered list (each open or done) and the fields its structure names. " +
    "Find work with tickets.list and tickets.get. Change it with tickets.create, " +
    "tickets.update (title, state) and tickets.setFields, which replaces the values it is " +
    "given, so read them first. Start work with tickets.start, in a session or a room (`as`; " +
    "left out, the project's start customisation decides), or attach a session with " +
    "tickets.link; each linked session may read the project's tickets, rewrite its own " +
    "ticket's fields and post to its thread, nothing more. A link field holds a URL, a path in the project, or a path in " +
    "Claude Code's plans folder; read the file with a session's own tools. dev-hub never " +
    "writes a ticket on its own. Deleting a ticket (tickets.delete) is the user's. Its " +
    "structure and views are customisations (hub.customisations, hub.customise; feature " +
    "tickets): structure (the states, each open or done, and the fields: markdown, link, " +
    "text, choice with comma-separated options, or comments), card (what a ticket's card " +
    "shows in its start, end and below slots, and when), page (the ticket page's " +
    "sections) and board (the board as a tree of containers: groups that lay out rows and columns, " +
    "and lists that take tickets by their own rule, first match in document order wins; " +
    "splits by state or a field, sorting, colours, folds; tickets.boardPresets gives whole boards to start from) and start (whether a ticket starts in a session or a room). A removed field's values stay stored and come back with it. A project may " +
    "add a comment thread (a comments field); post to it with tickets.comment and read it " +
    "with tickets.comments. A room (rooms) is one way to work a ticket: start it with " +
    "tickets.start (as room), whose lead adds members; to name the first members yourself, get the ticket's " +
    "brief with tickets.get, then create the room with the brief in its goal and the " +
    "ticket named (rooms.create's ticketId), which links it before any member starts; " +
    "tickets.link (roomId) links a room that runs already. Its members but the lead, also " +
    "those its lead adds later, count as the ticket's sessions and get its " +
    "tools from their second turn (the brief tells them so; a member without them leaves " +
    "its findings in its room message, for the lead to record). A session is on one ticket " +
    "at most, directly or through a room. A ticket may come from a tracker another feature " +
    "keeps it in step with: its `source` then names that feature, the key it shows and " +
    "answers to (ENG-123 in place of T-12), its URL and whether it is still live. While " +
    "live, its title, state and the fields `source.owns.fields` names are the tracker's and " +
    "are changed there (tickets.update and tickets.setFields refuse them and say so); its " +
    "other fields, its sessions and its rooms work as on any ticket. A detached one " +
    "(`source.live` false) keeps its key and is edited here. Such tickets arrive through " +
    "tickets.adopt, which is that feature's to call. Fields an enrichment fills from a " +
    "command the user set (`enriched` names it and them) are read-only to everyone: " +
    "tickets.setFields refuses them; they arrive through tickets.enrich, a feature's to call. " +
    "A running feature may also provide fields to every project's tickets, named after it " +
    "(pulls.pr, pulls.checks): they read, show and filter as any field (field.pulls.pr in a " +
    "card or rule), only that feature writes them (tickets.provide, its alone), and they " +
    "leave every view while it is off, their values kept.",
  summary: "Tickets: pieces of work per project, with their sessions.",
  requires: ["projects", "sessions"],
  verbs: [
    create,
    get,
    list,
    history,
    update,
    setFields,
    remove,
    link,
    start,
    comment,
    comments,
    adopt,
    enrich,
    provide,
    presets,
    sessionBrief,
  ],
  migrations,
  customisations,
  // A ticket the person attaches to a chat message (context-picker.md).
  context: [ticketContext],
  // Sessions deleted while tickets was off lose their links now: one pass over sessions.list.
  start: async (ctx) => {
    pruneHistory(ctx.db);
    try {
      await republish(ctx, linksStore(ctx).sweep(await sessionIds(ctx)));
    } catch (error) {
      console.error("dev-hub: tickets couldn't check its session links", error);
    }
    await checkRooms(ctx);
    try {
      await rebindReads(ctx);
    } catch (error) {
      console.error("dev-hub: tickets couldn't bind its sessions' ticket reads again", error);
    }
    try {
      await notePublished(ctx);
    } catch (error) {
      console.error("dev-hub: tickets couldn't read its projects' structures", error);
    }
  },
  on: {
    // A deleted session loses its link (spec 5).
    "sessions.removed": async (event, ctx) => {
      const ticketId = linksStore(ctx).unlink(String(event.id));
      if (ticketId) await republish(ctx, [ticketId]);
    },
    // A linked room's members get the bound verbs as they start (spec 4.3): heard only from
    // the rooms feature, so with rooms off nothing comes.
    "rooms.upserted": (event, ctx) => bindMembers(ctx, linksStore(ctx), event.room as RoomLite),
    // A removed room (a declined proposal) loses its link; a closed one stays linked.
    "rooms.removed": async (event, ctx) => {
      const ticketId = linksStore(ctx).unlinkRoom(String(event.roomId));
      if (ticketId) await republish(ctx, [ticketId]);
    },
    // A changed structure may change how its project's tickets read (spec 2.4).
    "hub.customised": (event, ctx) =>
      structureChanged(ctx, event.customisation as CustomisationItem),
    // A feature started or stopped: the fields features provide may have come or gone.
    "hub.features": (_event, ctx) => featuresChanged(ctx),
  },
});
