import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { Chat, Page, pageId, projectId } from "../contract.ts";
import { checkChat, pageIn, saveRevision, type Deps } from "../pages.ts";
import { pagesStore } from "../store.ts";

export const linkChatVerb = (deps: Deps) =>
  defineVerb({
    name: "pages.linkChat",
    scope: { project: "projectId" },
    risk: "write",
    description:
      "Links a page to a session or a room (linked: true), or unlinks it (false). A linked page " +
      "stays in that chat's context: it goes with every message the user sends there, as its " +
      "id, revision and what changed since the chat last got it. A page may be linked to " +
      "several chats; pages.create links the session that wrote it (or its room). You may link " +
      "a page to your own session or a room you are a member of; the user links any session " +
      "or room of the page's project. Unlinking works for any chat. Adds one to the revision " +
      "and emits pages.saved. Agents get back { id, revision, chats }; the UI and the CLI get the page.",
    input: z.object({
      projectId,
      id: pageId,
      chat: Chat,
      linked: z.boolean().describe("True links the page to the chat; false unlinks it."),
    }),
    output: z.object({ page: Page }),
    agentReply: ({ page }) => ({ id: page.id, revision: page.revision, chats: page.chats }),
    run: async ({ projectId, id, chat, linked }, ctx) => {
      const page = pageIn(ctx, projectId, id);
      if (linked) await checkChat(ctx, projectId, chat);
      const store = pagesStore(ctx.db);
      const changed = linked
        ? store.link(id, chat, deps.now().toISOString())
        : store.unlink(id, chat);
      if (!changed) return { page };
      // Read again: the page may have changed while the chat was looked up.
      const now = pageIn(ctx, projectId, id);
      return { page: saveRevision(ctx, deps, now, {}) };
    },
  });
