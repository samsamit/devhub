import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { HTML_MAX, Page, projectId, TITLE_MAX } from "../contract.ts";
import {
  checkHtml,
  checkProject,
  checkTitle,
  noteOwnSave,
  sessionTicket,
  ticketOf,
  writerChat,
  type Deps,
} from "../pages.ts";
import { pagesStore, withMissing } from "../store.ts";

export const createVerb = (deps: Deps) =>
  defineVerb({
    name: "pages.create",
    scope: { project: "projectId" },
    risk: "write",
    description:
      "Writes a new page: an HTML document (a plan, an explanation, a design, with tables, " +
      "diagrams and charts) that dev-hub shows in a pane in its own look. Read pages.guide " +
      "first: it lists the base's elements and classes, and pages run no scripts and load " +
      "nothing from the network. Then show it to the user with hub.openView { kind: " +
      '"pages.page", params: { projectId, id } } and keep it current with pages.update as the ' +
      "conversation goes on, rather than writing a new page each time. Optionally linked to " +
      "a ticket (its id or key), shown on the ticket's page; left out, a ticket session's page " +
      "links to its own ticket, and null links none. Linked to your session (or your " +
      "room, for a room member), so it stays in that chat's context (pages.linkChat). Saves " +
      "revision 1 and emits pages.saved. Agents get back { id, revision, ticket } (ticket: the " +
      "linked ticket's key or null), plus missing (the files/<name> the HTML shows that the " +
      "page has no file of: pages.attach them) when there are any; not the page; the UI and the " +
      "CLI get the page.",
    input: z.object({
      projectId,
      title: z.string().describe(`The page's title: one line, at most ${TITLE_MAX} characters.`),
      html: z
        .string()
        .describe(
          `The page as an HTML body fragment, at most ${HTML_MAX} characters; dev-hub adds its ` +
            "base stylesheet (pages.guide).",
        ),
      ticketId: z
        .string()
        .min(1)
        .nullable()
        .optional()
        .describe(
          "A ticket of the project to link the page to: its id or key (T-12). Left out, the " +
            "ticket your session works on, if it works on one; null: no ticket.",
        ),
    }),
    output: z.object({ page: Page }),
    agentReply: ({ page }) => ({
      id: page.id,
      revision: page.revision,
      ticket: page.ticket?.key ?? null,
      ...withMissing(page),
    }),
    run: async ({ projectId, title, html, ticketId }, ctx) => {
      const clean = { title: checkTitle(title), html: checkHtml(html) };
      await checkProject(ctx, projectId);
      const ticket =
        ticketId === null
          ? null
          : ticketId === undefined
            ? await sessionTicket(ctx, projectId)
            : await ticketOf(ctx, projectId, ticketId);
      const chat = await writerChat(ctx, projectId);
      const at = deps.now().toISOString();
      const page: Page = {
        id: deps.newId(),
        projectId,
        ...clean,
        revision: 1,
        ticket,
        chats: chat ? [chat] : [],
        files: [],
        createdBy: ctx.session ?? null,
        updatedBy: ctx.session ?? null,
        createdAt: at,
        updatedAt: at,
      };
      pagesStore(ctx.db).insert(page);
      if (chat) pagesStore(ctx.db).link(page.id, chat, at);
      ctx.emit({ type: "pages.saved", page });
      await noteOwnSave(ctx, null, page);
      return { page };
    },
  });
