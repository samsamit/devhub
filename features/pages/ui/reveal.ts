// Show in Finder (T-52): the menu entry that reveals a page's file through
// pages.reveal, labelled after the platform (Show in Finder, Show in
// Explorer, Show in file manager). The verb is the person's alone.

import { callVerb, errorText, revealLabel } from "@dev-hub/core/client";
import type { RowAction } from "@dev-hub/core/ui";
import { FolderSearchIcon } from "lucide-react";
import type { PageItem } from "./apply.ts";

export function revealAction(page: PageItem, onError: (message: string) => void): RowAction {
  return {
    type: "item",
    label: revealLabel(),
    icon: FolderSearchIcon,
    onSelect: () =>
      void callVerb("pages.reveal", { projectId: page.projectId, id: page.id }).catch(
        (error: unknown) => onError(errorText(error)),
      ),
  };
}
