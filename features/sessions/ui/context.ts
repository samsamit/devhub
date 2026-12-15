// Sessions in the context picker (docs/specs/context-picker.md 1): top-level
// sessions and subsessions from the client's own store, latest first, the
// chat's project's first.

import { matchOptions, type ContextKind, type ContextOption } from "@dev-hub/core/client";
import { MessagesSquareIcon } from "lucide-react";
import type { SessionSummary } from "../chat.ts";
import { projectNamesStore, sessionsStore } from "./data.ts";

const optionOf = (s: SessionSummary): ContextOption => ({
  kind: "session",
  target: s.id,
  title: s.title || "Untitled session",
  detail: [projectNamesStore.getState().items.get(s.projectId)?.name, s.status]
    .filter(Boolean)
    .join(" · "),
});

export const sessionsContext: ContextKind = {
  kind: "session",
  label: "Sessions",
  icon: MessagesSquareIcon,
  order: 20,
  search: (query, scope) => {
    const all = [...sessionsStore.getState().items.values()].toSorted(
      (a, b) =>
        Number(b.projectId === scope.project) - Number(a.projectId === scope.project) ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
    return matchOptions(all.map(optionOf), query);
  },
  fromTree: (id) => {
    const session = sessionsStore.getState().items.get(id);
    return session ? optionOf(session) : null;
  },
  // A mention names the session by its id, as the tree does.
  fromMention: (target) => {
    const session = sessionsStore.getState().items.get(target);
    return session ? optionOf(session) : null;
  },
};
