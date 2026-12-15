// Pages in the shell (docs/specs/pages.md 4): the `pages.page` view, pages in
// the sidebar's one tree (a project's folder, a ticket's pages under it), and
// a ticket's Pages tab on its page (core's tab outlet, ticket-page.md 5).

import { pageSectionsContext, pagesContext } from "./context.ts";
import { defineFeatureUi, useItem } from "@dev-hub/core/client";
import { pagesStore } from "./data.ts";
import { pagesMentions } from "./mentions.tsx";
import { PageMenuDialogs } from "./PageMenus.tsx";
import { PageView } from "./PageView.tsx";
import { PageRow, PagesFolderRow } from "./rows.tsx";
import { PagesCount, TicketPages, useHasPages } from "./TicketPages.tsx";
import { FOLDER, PAGE, pagesSource } from "./tree.ts";

const titleOf = (title: string | undefined) => title ?? "Page";

export default defineFeatureUi({
  // Live mentions (docs/specs/mentions.md): `devhub:page/<id>` in a chat is the page's chip.
  mentions: pagesMentions,
  context: [pagesContext, pageSectionsContext],
  background: [PageMenuDialogs],
  sidebarTree: {
    sources: [pagesSource],
    rows: [
      { kind: PAGE, Row: PageRow },
      { kind: FOLDER, Row: PagesFolderRow },
    ],
  },
  views: [
    {
      kind: PAGE,
      title: (p) => titleOf(pagesStore.getState().items.get(p.id ?? "")?.title),
      useTitle: (p) => titleOf(useItem(pagesStore, p.id ?? "", (page) => page?.title)),
      View: PageView,
    },
  ],
  tabs: [
    {
      on: "ticket",
      id: "pages.pages",
      label: "Pages",
      order: 30,
      Mark: PagesCount,
      Panel: TicketPages,
      useShown: useHasPages,
    },
  ],
});
