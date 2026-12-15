// A view whose session is gone for good (deleted, or its transcript removed):
// says what happened, with Close and a way to the session list. The same
// pattern as the harness's gone files and projects: an empty state with Close.

import { closeView, focusPane, revealSidebar, type PaneId } from "@dev-hub/core/client";
import {
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@dev-hub/core/ui";

export function GoneView({
  title,
  description,
  pane,
}: {
  title: string;
  description: string;
  pane: PaneId;
}) {
  return (
    <Empty className="h-full">
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent className="flex-row justify-center">
        <Button variant="outline" size="sm" onClick={() => closeView(pane, { replace: true })}>
          Close
        </Button>
        <Button variant="ghost" size="sm" onClick={showSessions}>
          Show sessions
        </Button>
      </EmptyContent>
    </Empty>
  );
}

/** Opens the sidebar (a sheet on a narrow screen) and moves focus to it. */
function showSessions() {
  revealSidebar();
  // After the sheet or panel has rendered.
  requestAnimationFrame(() => focusPane("sidebar"));
}
