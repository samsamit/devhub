// Pages (T-6, docs/specs/pages.md): HTML pages agents write, shown live in a
// pane in dev-hub's look and kept with the ticket they concern. The HTML runs
// in a sandboxed frame with no scripts of its own (ADR 0003).

import { pageContext, pageSectionContext } from "./context.ts";
import { defineFeature, type HubEvent, type VerbContext } from "@dev-hub/core";
import { removeExport } from "./export.ts";
import { realDeps, saveRevision, type Deps } from "./pages.ts";
import { migrations, pagesStore } from "./store.ts";
import { attachVerb, detachVerb } from "./verbs/attach.ts";
import { createVerb } from "./verbs/create.ts";
import { remove } from "./verbs/delete.ts";
import { get } from "./verbs/get.ts";
import { guide } from "./verbs/guide.ts";
import { linkChatVerb } from "./verbs/link-chat.ts";
import { linkVerb } from "./verbs/link.ts";
import { list } from "./verbs/list.ts";
import { reveal } from "./verbs/reveal.ts";
import { updateVerb } from "./verbs/update.ts";

/** A ticket was deleted: its pages stay, unlinked. */
function ticketRemoved(deps: Deps) {
  return (event: HubEvent, ctx: VerbContext) => {
    const { id } = event as { id?: string };
    if (!id) return;
    for (const page of pagesStore(ctx.db).ofTicket(id)) {
      saveRevision({ ...ctx, session: undefined }, deps, page, { ticket: null });
    }
  };
}

/** A session or room went: its pages stay, unlinked from it. */
function chatRemoved(kind: "session" | "room", deps: Deps) {
  return (event: HubEvent, ctx: VerbContext) => {
    const e = event as { id?: string; roomId?: string; projectId?: string };
    const id = kind === "room" ? e.roomId : e.id;
    if (!id) return;
    const store = pagesStore(ctx.db);
    for (const pageId of store.ofChat({ kind, id })) {
      store.unlink(pageId, { kind, id });
      const page = store.byId(pageId);
      if (page) saveRevision({ ...ctx, session: undefined }, deps, page, {});
    }
  };
}

/** A project left dev-hub's list: its pages go with it. */
async function projectRemoved(event: HubEvent, ctx: VerbContext) {
  const { id } = event as { id?: string };
  if (!id) return;
  const pageIds = pagesStore(ctx.db).deleteProject(id);
  for (const pageId of pageIds) ctx.emit({ type: "pages.removed", projectId: id, id: pageId });
  removeExport(id);
  for (const pageId of pageIds) await ctx.files?.removeOwner(pageId).catch(() => {});
}

export function createPagesFeature(deps: Deps = realDeps) {
  return defineFeature({
    name: "pages",
    description:
      "Pages: HTML documents agents write (a plan, an explanation, a design, with tables, " +
      "diagrams and charts) that dev-hub shows in a pane in its own look, live as they change, " +
      "and on the page of the ticket they are linked to. Use a page when structure, a table or " +
      "a diagram explains better than chat, and keep the same page current through the " +
      "conversation. Read pages.guide before the first page; write with pages.create, change " +
      "with pages.update (edits for small changes), read a long page in parts with pages.get " +
      "(its outline, then a section, a range or a search), store a video or image with a page by pages.attach (the HTML shows it as files/<name>), show with hub.openView { kind: " +
      '"pages.page", params: { projectId, id } }, link to a ticket with pages.link. A page ' +
      "is linked to the session (or room) that wrote it and goes with every message the user " +
      "sends there; pages.linkChat links or unlinks one. Pages are " +
      "read-only for the user and run no scripts: the user answers in chat. Only the user " +
      "deletes a page, or shows one as a file in the file browser (pages.reveal).",
    summary: "HTML pages agents write and keep current, shown live and on their tickets.",
    requires: ["projects"],
    migrations,
    // A page the person attaches to a chat message (context-picker.md).
    // A page linked to a chat stays in its context, and a page's section (page-context.md).
    context: [pageContext, pageSectionContext],
    verbs: [
      guide,
      createVerb(deps),
      updateVerb(deps),
      get,
      list,
      linkVerb(deps),
      linkChatVerb(deps),
      remove,
      reveal,
      attachVerb(deps),
      detachVerb(deps),
    ],
    on: {
      "tickets.removed": ticketRemoved(deps),
      "projects.removed": projectRemoved,
      "sessions.removed": chatRemoved("session", deps),
      "rooms.removed": chatRemoved("room", deps),
    },
  });
}

export default createPagesFeature();
