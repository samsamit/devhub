// Pages in the context picker (docs/specs/context-picker.md 1), a page linked
// to a chat as a pinned chip in its composer, and a page's sections as items
// of their own (page-context.md 3, 4).

import {
  callVerb,
  matchOptions,
  type ContextChat,
  type ContextKind,
  type ContextOption,
} from "@dev-hub/core/client";
import { FileTextIcon, LayoutPanelTopIcon } from "lucide-react";
import { sectionTarget, type Section } from "../sections.ts";
import type { PageItem } from "./apply.ts";
import { pagesStore, startLoading } from "./data.ts";
import { PAGE } from "./tree.ts";

const optionOf = (p: PageItem): ContextOption => ({
  kind: "page",
  target: p.id,
  params: { project: p.projectId },
  title: p.title,
  detail: p.ticket ? p.ticket.key : undefined,
});

/** A page's section as an item: "Page › Section". */
export const sectionOption = (page: Pick<PageItem, "id" | "projectId" | "title">, s: Section) => ({
  kind: "page-section",
  target: sectionTarget(page.id, s.anchor),
  params: { project: page.projectId },
  title: `${page.title} › ${s.title}`,
});

const noOptions: readonly ContextOption[] = [];
const pinnedCache = new Map<string, { sig: string; options: readonly ContextOption[] }>();

/** The pages linked to the chat, the latest change first; the same array while none changed. */
export function pinnedPages(chat: ContextChat): readonly ContextOption[] {
  const key = `${chat.kind}:${chat.id}`;
  const pages = pagesStore
    .getState()
    .ids.map((id) => pagesStore.getState().items.get(id)!)
    .filter((p) => p.chats.some((c) => c.kind === chat.kind && c.id === chat.id));
  // The revision is in the signature: a change to a pinned page sizes its chip again.
  const sig = pages.map((p) => `${p.id}@${p.revision}:${p.title}`).join("|");
  const had = pinnedCache.get(key);
  if (had?.sig === sig) return had.options;
  const options = pages.length === 0 ? noOptions : pages.map(optionOf);
  pinnedCache.set(key, { sig, options });
  return options;
}

const linkChat = async (option: ContextOption, chat: ContextChat, linked: boolean) => {
  await callVerb("pages.linkChat", {
    projectId: option.params?.project ?? "",
    id: option.target,
    chat,
    linked,
  });
};

export const pagesContext: ContextKind = {
  kind: "page",
  label: "Pages",
  icon: FileTextIcon,
  order: 40,
  search: (query, scope) => {
    const all = [...pagesStore.getState().items.values()].toSorted(
      (a, b) =>
        Number(b.projectId === scope.project) - Number(a.projectId === scope.project) ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
    return matchOptions(all.map(optionOf), query);
  },
  treeKind: PAGE,
  fromTree: (id) => {
    const page = pagesStore.getState().items.get(id);
    return page ? optionOf(page) : null;
  },
  // A mention names the page by its id, as the tree does.
  fromMention: (target) => {
    const page = pagesStore.getState().items.get(target);
    return page ? optionOf(page) : null;
  },
  pinned: {
    // Listening loads the pages, so a chat shows its pinned pages without the sidebar.
    subscribe: (listener) => {
      const release = startLoading();
      const off = pagesStore.subscribe(listener);
      return () => {
        off();
        release();
      };
    },
    get: pinnedPages,
    pin: (option, chat) => linkChat(option, chat, true),
    unpin: (option, chat) => linkChat(option, chat, false),
  },
};

/** A page's section: picked on the page itself in pick mode, never searched. */
export const pageSectionsContext: ContextKind = {
  kind: "page-section",
  label: "Page sections",
  icon: LayoutPanelTopIcon,
  order: 41,
  search: () => noOptions,
};
