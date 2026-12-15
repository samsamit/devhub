// What waits for the person in a session, for other features' views of it
// (core's `requests`, docs/specs/room-one-chat.md 5.4): the permission
// requests and questions of the session and of its subagents, oldest first,
// each with the chat's own answer card. Answered here or anywhere, a request
// leaves every view at once.

import {
  openView,
  useItem,
  usePaneId,
  type ItemRequests,
  type ItemState,
  type RequestEntry,
  type RequestProps,
} from "@dev-hub/core/client";
import { Badge, Button } from "@dev-hub/core/ui";
import { ArrowUpRightIcon } from "lucide-react";
import type { SessionSummary } from "../chat.ts";
import { isWithin } from "./apply.ts";
import { PermissionCard } from "./chat/PermissionCard.tsx";
import { QuestionCard } from "./chat/QuestionCard.tsx";
import { answer, askingStore, holdSessionsList, sessionsStore } from "./data.ts";
import type { Asking } from "./queue.ts";

const none: readonly RequestEntry[] = [];
const keyOf = (sessionId: string, requestId: string) => `${sessionId}/${requestId}`;

/** The requests of `id` and everything under it, oldest first. */
export function requestsOf(
  id: string,
  asking: ItemState<Asking>,
  sessions: ItemState<SessionSummary>,
): readonly RequestEntry[] {
  return asking.ids
    .filter((sessionId) => isWithin(sessions, sessionId, id))
    .flatMap((sessionId) =>
      asking.items.get(sessionId)!.requests.map((r) => ({
        key: keyOf(sessionId, r.requestId),
        since: r.at,
        wants: r.kind === "question" ? ("answer" as const) : ("permission" as const),
      })),
    )
    .toSorted((a, b) => a.since.localeCompare(b.since));
}

/** What `read` gave last per session, so an unchanged list keeps its array. */
const latest = new Map<string, readonly RequestEntry[]>();

function read(id: string): readonly RequestEntry[] {
  const now = requestsOf(id, askingStore.getState(), sessionsStore.getState());
  if (now.length === 0) {
    latest.delete(id);
    return none;
  }
  const had = latest.get(id);
  if (had?.length === now.length && had.every((r, i) => r.key === now[i]!.key)) return had;
  latest.set(id, now);
  return now;
}

function Request({ request, heading }: RequestProps) {
  const at = request.indexOf("/");
  const sessionId = request.slice(0, at);
  const requestId = request.slice(at + 1);
  const item = useItem(askingStore, sessionId, (a) =>
    a?.requests.find((r) => r.requestId === requestId),
  );
  const title = useItem(sessionsStore, sessionId, (s) => s?.title) || "Session";
  const agentType = useItem(sessionsStore, sessionId, (s) =>
    s?.kind === "subagent" ? s.agentType : null,
  );
  const pane = usePaneId();
  if (!item) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {(heading || agentType) && (
        <header className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {heading}
          {agentType && <Badge variant="outline">Subagent · {agentType}</Badge>}
        </header>
      )}
      {item.kind === "permission" ? (
        <PermissionCard
          item={item}
          onAnswer={(_, decision) => answer(sessionId, { requestId, decision })}
        />
      ) : (
        <QuestionCard
          item={item}
          onAnswer={(_, answers) => answer(sessionId, { requestId, decision: "allow", answers })}
          onDecline={() => answer(sessionId, { requestId, decision: "deny" })}
        />
      )}
      <Button
        variant="ghost"
        size="xs"
        className="self-end text-muted-foreground"
        aria-label={`Open session ${title}`}
        // Beside the view it is drawn in, not in its place.
        onClick={() =>
          openView(
            { kind: "session", params: { id: sessionId } },
            pane === "right" ? "center" : "right",
          )
        }
      >
        <ArrowUpRightIcon data-icon="inline-start" />
        Open session
      </Button>
    </div>
  );
}

export const sessionRequests: ItemRequests = {
  on: "session",
  read,
  subscribe: (listener) => {
    const offs = [
      holdSessionsList(),
      askingStore.subscribe(listener),
      sessionsStore.subscribe(listener),
    ];
    return () => {
      for (const off of offs) off();
    };
  },
  Request,
};
