// Session and request mentions (docs/specs/mentions.md 3). A session (its id
// in text, or `devhub:session/<id>`) is a chip with its live title and
// status; its card adds the project and provider, and a click opens its
// transcript in the right pane. A request (`devhub:request/<session id>`, and
// in a ticket's card through core's `Mention`) says what the session asks;
// Answer opens the Needs you deck on that card, where the person answers with
// the deck's own buttons: the chip itself answers nothing.

import {
  matchAll,
  useItem,
  type MentionFinder,
  type MentionKind,
  type MentionProps,
} from "@dev-hub/core/client";
import { Button, MentionChip } from "@dev-hub/core/ui";
import { HandIcon, MessagesSquareIcon } from "lucide-react";
import { useEffect } from "react";
import { ask } from "./chat/PermissionCard.tsx";
import { askingStore, holdSessionsList, projectNamesStore, sessionsStore } from "./data.ts";
import { openNeedsYouAt } from "./NeedsYou.tsx";
import { providersStore, useProvidersLoad } from "./providers-data.ts";
import type { RequestItem } from "./queue.ts";
import { splitQuestion } from "../question.ts";
import { statusLabel } from "./status.tsx";

const UUID = /(?<![\w-])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![\w-])/i;

export const findSessions: MentionFinder = (text) =>
  matchAll(text, UUID, (m) => ({ target: m[0].toLowerCase() }));

const TONE = {
  starting: "text-status-info",
  running: "text-status-info",
  waiting: "text-status-waiting",
  idle: "text-muted-foreground",
  stopped: "text-muted-foreground",
  error: "text-status-danger",
} as const;

/** The provider's name; mounted only in an open card, so providers load only then. */
function ProviderName({ id }: { id: string | null | undefined }) {
  useProvidersLoad();
  const named = useItem(providersStore, id ?? "", (p) => p?.name);
  const fallback = useItem(providersStore, "own", (p) => p?.name);
  return <>{named ?? fallback ?? "Claude"}</>;
}

const useSessionList = () => useEffect(() => holdSessionsList(), []);

function SessionChip({ target, label, exact }: MentionProps) {
  useSessionList();
  const title = useItem(sessionsStore, target, (s) => s?.title);
  const status = useItem(sessionsStore, target, (s) => s?.status);
  const account = useItem(sessionsStore, target, (s) => s?.accountId);
  const projectId = useItem(sessionsStore, target, (s) => s?.projectId ?? "");
  const project = useItem(projectNamesStore, projectId, (p) => p?.name);
  if (title === undefined || !status) {
    if (!exact) return <>{label}</>;
    return (
      <MentionChip
        icon={MessagesSquareIcon}
        label={label ?? "Session"}
        title={label ?? "Session"}
        detail="No such session here."
        missing
      />
    );
  }
  return (
    <MentionChip
      icon={MessagesSquareIcon}
      label={label ?? title}
      status={{ label: statusLabel(status), tone: TONE[status] }}
      title={title}
      detail={project}
      facts={[
        { label: "Status", value: statusLabel(status) },
        { label: "Provider", value: <ProviderName id={account} /> },
      ]}
      view={{ kind: "session", params: { id: target } }}
      openLabel={`Open session ${title}`}
    />
  );
}

/** What a request asks, in a line. */
export function asks(request: RequestItem | undefined): string {
  if (!request) return "";
  if (request.kind === "permission") return ask(request);
  const first = request.questions[0];
  return first ? splitQuestion(first.question).heading : "A question";
}

function RequestChip({ target, label }: MentionProps) {
  useSessionList();
  const first = useItem(askingStore, target, (a) => a?.requests[0]);
  const more = useItem(askingStore, target, (a) => Math.max(0, (a?.requests.length ?? 0) - 1));
  const status = useItem(sessionsStore, target, (s) => s?.status);
  const title = useItem(sessionsStore, target, (s) => s?.title);
  const waiting = first !== undefined || status === "waiting";
  const answer = () => openNeedsYouAt(target);
  if (!waiting) {
    return (
      <MentionChip
        icon={HandIcon}
        label={label ?? "Request"}
        status={{ label: "Nothing waiting", tone: "text-muted-foreground" }}
        title={title ?? "Request"}
        detail="Nothing of this session waits for you now."
      />
    );
  }
  const what = asks(first) || "It waits for you.";
  return (
    <MentionChip
      icon={HandIcon}
      label={label ?? "Answer"}
      status={label ? { label: "Needs you", tone: "text-status-waiting" } : undefined}
      title={what}
      detail={`${title ?? "A session"}${more ? ` · ${more} more` : ""}`}
      actions={
        <Button size="xs" onClick={answer}>
          Answer
        </Button>
      }
      onOpen={answer}
      openMenuLabel="Answer"
      openLabel={`Answer: ${what}`}
    />
  );
}

export const sessionsMentions: MentionKind[] = [
  { kind: "session", find: findSessions, Chip: SessionChip },
  { kind: "request", Chip: RequestChip },
];
