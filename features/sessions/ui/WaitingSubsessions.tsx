// A banner over a session's transcript naming the subsessions below it that
// wait for the user (a subagent's permission or question lives in the
// subagent's own transcript), each with "Open" into the other pane.

import { openView, useItem, type PaneId } from "@dev-hub/core/client";
import { Alert, AlertDescription, AlertTitle, Button } from "@dev-hub/core/ui";
import { HandIcon } from "lucide-react";
import { useCallback, useSyncExternalStore } from "react";
import { waitingDescendants } from "./apply.ts";
import { sessionsStore } from "./data.ts";

export function WaitingSubsessions({ id, pane }: { id: string; pane: PaneId }) {
  // A joined string, so the banner re-renders only when the waiting set changes.
  const read = useCallback(() => waitingDescendants(sessionsStore.getState(), id).join("\n"), [id]);
  const joined = useSyncExternalStore(sessionsStore.subscribe, read, read);
  if (!joined) return null;
  const ids = joined.split("\n");
  const target: PaneId = pane === "center" ? "right" : "center";
  return (
    <div className="px-4 pt-2">
      <Alert>
        <HandIcon className="text-status-waiting" />
        <AlertTitle>
          {ids.length === 1 ? "A subsession needs you" : `${ids.length} subsessions need you`}
        </AlertTitle>
        <AlertDescription>
          <ul className="flex w-full min-w-0 flex-col gap-1">
            {ids.map((sid) => (
              <WaitingRow key={sid} id={sid} target={target} />
            ))}
          </ul>
        </AlertDescription>
      </Alert>
    </div>
  );
}

function WaitingRow({ id, target }: { id: string; target: PaneId }) {
  const title = useItem(sessionsStore, id, (s) => s?.title) ?? "Subsession";
  const agentType = useItem(sessionsStore, id, (s) => s?.agentType);
  return (
    <li className="flex min-w-0 items-center gap-2">
      {agentType ? <span className="shrink-0 text-xs">{agentType}</span> : null}
      <span className="min-w-0 flex-1 truncate text-foreground" title={title}>
        {title}
      </span>
      <Button
        variant="outline"
        size="xs"
        aria-label={`Open ${title}`}
        onClick={() => openView({ kind: "session", params: { id } }, target)}
      >
        Open
      </Button>
    </li>
  );
}
