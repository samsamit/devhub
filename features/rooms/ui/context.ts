// Rooms in the context picker (docs/specs/context-picker.md 1).

import { matchOptions, type ContextKind, type ContextOption } from "@dev-hub/core/client";
import { UsersIcon } from "lucide-react";
import type { Room } from "../contract.ts";
import { roomsStore } from "./data.ts";

const optionOf = (r: Room): ContextOption => ({
  kind: "room",
  target: r.id,
  params: { project: r.projectId },
  title: r.title,
  detail: r.status,
});

export const roomsContext: ContextKind = {
  kind: "room",
  label: "Rooms",
  icon: UsersIcon,
  order: 30,
  search: (query, scope) => {
    const all = [...roomsStore.getState().items.values()].toSorted(
      (a, b) =>
        Number(b.projectId === scope.project) - Number(a.projectId === scope.project) ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
    return matchOptions(all.map(optionOf), query);
  },
  fromTree: (id) => {
    const room = roomsStore.getState().items.get(id);
    return room ? optionOf(room) : null;
  },
  // A mention names the room by its id, as the tree does.
  fromMention: (target) => {
    const room = roomsStore.getState().items.get(target);
    return room ? optionOf(room) : null;
  },
};
