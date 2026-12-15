// Project settings → Triggers: the triggers made for one project, as on the
// Settings page (a trigger for all projects is on that page). A row opens the
// trigger on the Triggers page.

import { type ProjectSettingsPartProps } from "@dev-hub/core/client";
import { retryTriggers, useTriggersLoad } from "./data.ts";
import { TriggerList } from "./List.tsx";
import { LoadBlock } from "./parts.tsx";

export function ProjectTriggers({ project }: ProjectSettingsPartProps) {
  return (
    <LoadBlock load={useTriggersLoad()} what="the triggers" onRetry={retryTriggers}>
      <TriggerList project={project} />
    </LoadBlock>
  );
}
