// The ticket mention (docs/specs/mentions.md 3): a known key (T-12, or its
// tracker's ENG-43) in a chat, or `devhub:ticket/T-12` (`?project=` to name
// the project), is a chip with the ticket's live state and the most urgent
// status of its sessions; its card adds the title and project, and while one
// of its sessions waits for the person, that session's request (the sessions
// feature's chip, through core's `Mention`, with its Answer). A click opens
// the ticket page in the right pane (docs/specs/mentions.md 1).
//
// The key resolves in the chat's project first; elsewhere (the lead's chat) a
// key two projects share stays plain text unless the link names the project.

import {
  matchAll,
  Mention,
  nameLabel,
  useItem,
  type MentionFinder,
  type MentionKind,
  type MentionProps,
} from "@dev-hub/core/client";
import { MentionChip } from "@dev-hub/core/ui";
import { TicketIcon } from "lucide-react";
import { useCallback, useSyncExternalStore } from "react";
import type { Ticket } from "../contract.ts";
import type { SessionLite } from "./apply.ts";
import {
  projectsStore,
  sessionsStore,
  summariesStore,
  ticketsStore,
  useLoader,
  type Project,
} from "./data.ts";
import { ticketView } from "./dialogs.tsx";
import { SESSION_TONE, summaryLabel } from "./status.tsx";

/** A ticket key: letters, a dash and a number, as a word of its own. */
const KEY = /(?<![\w/.-])[A-Z][A-Z0-9]{0,9}-\d{1,6}(?![\w-]|\.\d)/;

export const findTickets: MentionFinder = (text) => matchAll(text, KEY, (m) => ({ target: m[0] }));

/**
 * The ticket a key names: in the project `named` (an id or a name) when
 * given, else the chat's project, else the one ticket anywhere with it; ""
 * when none, or when two projects share it and nothing says which.
 */
export function ticketFor(
  tickets: Iterable<Ticket>,
  projects: Iterable<Project>,
  key: string,
  named: string | undefined,
  scope: string | undefined,
): string {
  const upper = key.toUpperCase();
  const hits = [...tickets].filter(
    (t) => t.key.toUpperCase() === upper || t.source?.key.toUpperCase() === upper,
  );
  if (named) {
    const lower = named.toLowerCase();
    const project = [...projects].find((p) => p.id === named || p.name.toLowerCase() === lower);
    return hits.find((t) => t.projectId === project?.id)?.id ?? "";
  }
  const here = scope ? hits.find((t) => t.projectId === scope) : undefined;
  if (here) return here.id;
  return hits.length === 1 ? hits[0]!.id : "";
}

/** The first of a ticket's sessions (or their subsessions) waiting for the person, or "". */
export function waitingSession(
  sessionIds: readonly string[],
  sessions: Iterable<SessionLite>,
): string {
  const mine = new Set(sessionIds);
  for (const s of sessions) {
    if (s.status === "waiting" && (mine.has(s.id) || (s.parentId && mine.has(s.parentId)))) {
      return s.id;
    }
  }
  return "";
}

function useTicketId(key: string, named: string | undefined, scope: string | undefined) {
  const read = useCallback(
    () =>
      ticketFor(
        ticketsStore.getState().items.values(),
        projectsStore.getState().items.values(),
        key,
        named,
        scope,
      ),
    [key, named, scope],
  );
  const subscribe = useCallback((listener: () => void) => {
    const a = ticketsStore.subscribe(listener);
    const b = projectsStore.subscribe(listener);
    return () => {
      a();
      b();
    };
  }, []);
  return useSyncExternalStore(subscribe, read, read);
}

function useWaiting(ticketId: string): string {
  const sessionIds = useItem(ticketsStore, ticketId, (t) => t?.sessionIds);
  const read = useCallback(
    () => (sessionIds ? waitingSession(sessionIds, sessionsStore.getState().items.values()) : ""),
    [sessionIds],
  );
  return useSyncExternalStore(sessionsStore.subscribe, read, read);
}

function TicketChip({ target, params, label, exact, scope }: MentionProps) {
  useLoader();
  const id = useTicketId(target, params.project, scope.project);
  const key = useItem(ticketsStore, id, (t) => t?.key);
  const title = useItem(ticketsStore, id, (t) => t?.title);
  const state = useItem(ticketsStore, id, (t) => t?.state);
  const projectId = useItem(ticketsStore, id, (t) => t?.projectId ?? "");
  const project = useItem(projectsStore, projectId, (p) => p?.name);
  const urgent = useItem(summariesStore, id, (s) => s?.urgent ?? null);
  const count = useItem(summariesStore, id, (s) => s?.count ?? 0);
  const waiting = useWaiting(id);
  if (!key) {
    if (!exact) return <>{label}</>;
    return (
      <MentionChip
        icon={TicketIcon}
        label={label ?? target}
        title={target}
        detail="No ticket with this key here."
        missing
      />
    );
  }
  const status = urgent ? summaryLabel({ total: count, urgent, count }) : "";
  return (
    <MentionChip
      icon={TicketIcon}
      label={label ?? key}
      status={
        status
          ? { label: status, tone: SESSION_TONE[urgent!] }
          : { label: nameLabel(state ?? ""), tone: "text-muted-foreground" }
      }
      title={title}
      detail={`${key}${project ? ` · ${project}` : ""}`}
      facts={[
        { label: "State", value: nameLabel(state ?? "") },
        ...(status ? [{ label: "Sessions", value: status }] : []),
        ...(waiting
          ? [{ label: "Waiting", value: <Mention kind="request" target={waiting} /> }]
          : []),
      ]}
      view={ticketView(id)}
      openLabel={`Open ticket ${key}`}
    />
  );
}

export const ticketsMentions: MentionKind[] = [
  { kind: "ticket", find: findTickets, Chip: TicketChip },
];
