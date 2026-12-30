// On a project's row in the sidebar (docs/specs/branch-sync.md 7), only while there is something to
// say: commits the branch hasn't got yet, or a problem. It opens the project's Branch sync part.

import { useItem } from "@dev-hub/core/client";
import { Button } from "@dev-hub/core/ui";
import { ArrowDownIcon, CircleAlertIcon } from "lucide-react";
import { countsOf, syncStore, useSyncLoad } from "./data.ts";
import { openSync } from "./Problem.tsx";

export function SyncBadge({ id }: { id: string }) {
  useSyncLoad();
  const project = useItem(syncStore, id);
  if (!project?.setting.on) return null;
  const { status, problem, name } = project;
  const asks = problem?.state === "asking";
  const behind = status.behind ?? 0;
  if (!asks && behind === 0) return null;
  const text = [
    ...(behind > 0 ? [countsOf(project)] : []),
    asks ? problem.message : status.note,
  ].join(". ");
  return (
    <Button
      variant="ghost"
      size="xs"
      aria-label={`Branch sync of ${name}: ${text}`}
      title={text}
      onClick={() => openSync(id)}
      className={asks ? "shrink-0 px-1 text-status-warning" : "shrink-0 px-1 text-muted-foreground"}
    >
      {asks ? <CircleAlertIcon /> : <ArrowDownIcon />}
      {behind > 0 ? <span className="tabular-nums">{behind}</span> : null}
    </Button>
  );
}
