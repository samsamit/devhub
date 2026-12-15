// The projects list's one pure state change (D13, `live-data-ui`).

import { remove, upsert, type HubEvent, type ItemState } from "@dev-hub/core/client";
import type { Project, ProjectsEvent } from "../project.ts";

export function applyProjectsEvent(state: ItemState<Project>, event: HubEvent): ItemState<Project> {
  const e = event as ProjectsEvent;
  switch (e.type) {
    case "projects.added":
    case "projects.updated":
      // Hidden ones too: Settings' list shows them folded away; the tree leaves them out.
      return upsert(state, e.project.id, e.project);
    case "projects.removed":
      return remove(state, e.id);
    default:
      return state;
  }
}
