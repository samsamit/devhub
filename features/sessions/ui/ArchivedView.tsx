// The `sessions.archived` view (T-55): a project's archived sessions, opened from the
// project's menu in the sidebar. Unarchive brings one back; Open reads it as it was.
// Other features' marks on a session (a trigger archived it) show on its row.

import { callVerb, openView, useBadges, useItem } from "@dev-hub/core/client";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Skeleton,
} from "@dev-hub/core/ui";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { SessionSummary } from "../chat.ts";
import { archivedIds } from "./archived.ts";
import { errorText, projectNamesStore, sessionsListLoad, sessionsStore } from "./data.ts";
import { fullTime, relativeTime } from "./external-data.ts";

type Load =
  | { state: "loading" }
  | { state: "ready"; sessions: SessionSummary[] }
  | { state: "error"; message: string };

export function ArchivedView({ params }: { params: Record<string, string> }) {
  const projectId = params.projectId ?? "";
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const reload = useCallback(() => {
    setLoad({ state: "loading" });
    callVerb<{ sessions: SessionSummary[] }>("sessions.list", { projectId, archived: true })
      .then(({ sessions }) => setLoad({ state: "ready", sessions }))
      .catch((e: unknown) => setLoad({ state: "error", message: errorText(e) }));
  }, [projectId]);
  useEffect(reload, [reload]);
  const name = useSyncExternalStore(
    projectNamesStore.subscribe,
    () => projectNamesStore.getState().items.get(projectId)?.name,
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-b px-4 py-2">
        <h2 className="truncate text-sm font-medium">
          Archived sessions{name ? ` in ${name}` : ""}
        </h2>
        <p className="text-xs text-muted-foreground">
          Out of the sidebar, never deleted. Writing to one, or Unarchive, brings it back; a room
          member's goes back under its room's crew.
        </p>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {load.state === "loading" && (
          <div className="flex flex-col gap-2 p-4" aria-busy="true" aria-label="Loading">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
        )}
        {load.state === "error" && (
          <div className="p-4">
            <Alert variant="destructive">
              <AlertTitle>Couldn't read the archived sessions</AlertTitle>
              <AlertDescription className="flex flex-col items-start gap-2">
                <span>{load.message}</span>
                <Button variant="outline" size="sm" onClick={reload}>
                  Retry
                </Button>
              </AlertDescription>
            </Alert>
          </div>
        )}
        {load.state === "ready" && <ArchivedList loaded={load.sessions} projectId={projectId} />}
      </div>
    </div>
  );
}

/** The list subscribes to the ids only (one string), each row to its own session. */
function ArchivedList({ loaded, projectId }: { loaded: SessionSummary[]; projectId: string }) {
  const key = useSyncExternalStore(sessionsStore.subscribe, () =>
    archivedIds(
      loaded,
      sessionsStore.getState().items,
      projectId,
      sessionsListLoad.get().state === "ready",
    ).join(" "),
  );
  const ids = useMemo(() => (key ? key.split(" ") : []), [key]);
  if (ids.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>Nothing archived</EmptyTitle>
          <EmptyDescription>
            Sessions of closed rooms and of members removed from one are archived here, and a
            trigger can archive those of done tickets.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <ul className="divide-y">
      {ids.map((id) => (
        <ArchivedRow key={id} id={id} fallback={loaded.find((s) => s.id === id)} />
      ))}
    </ul>
  );
}

function ArchivedRow({ id, fallback }: { id: string; fallback?: SessionSummary }) {
  const session = useItem(sessionsStore, id) ?? fallback;
  const badges = useBadges("session");
  const [error, setError] = useState<string | null>(null);
  if (!session) return null;
  const unarchive = () =>
    callVerb("sessions.unarchive", { id }).catch((e: unknown) => setError(errorText(e)));
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-2 px-4 py-2">
      <span className="flex min-w-0 flex-1 items-center gap-2">
        <span className="truncate text-sm" title={session.title}>
          {session.title}
        </span>
        {badges.map((Badge, i) => (
          <Badge key={i} id={id} passive={false} />
        ))}
      </span>
      <span
        className="shrink-0 text-xs text-muted-foreground"
        title={`Last active ${fullTime(session.updatedAt)}`}
      >
        {session.archivedAt ? `Archived ${relativeTime(session.archivedAt)}` : ""}
      </span>
      <Button
        variant="ghost"
        size="xs"
        onClick={() => openView({ kind: "session", params: { id } })}
      >
        Open
      </Button>
      <Button variant="outline" size="xs" onClick={() => void unarchive()}>
        Unarchive
      </Button>
      {error && (
        <p role="alert" className="w-full text-xs text-destructive">
          {error}
        </p>
      )}
    </li>
  );
}
