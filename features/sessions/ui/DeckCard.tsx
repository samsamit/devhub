// One card of the Needs you deck: who asks (the session's title, project,
// subagent or role, parent, other features' badges, a way to open it) and what:
// one request with the chat's own answer card, a session waiting on a request
// not known here yet, or a finished or failed session to review. It subscribes
// to its own session and request only (D13), so a change elsewhere leaves it
// alone. Once its request is gone (answered here or elsewhere) it keeps showing
// the last one it had, so the card can leave the deck as it was; gone
// elsewhere, it says so and its form is disabled until the person moves on.
// An item another feature adds (a room proposal, a candidate) shows that
// kind's own card (core's needs-you.ts) under the same rules.

import {
  layoutStore,
  needsYouKind,
  useBadges,
  useItem,
  type PaneId,
  type ViewRef,
} from "@dev-hub/core/client";
import { Alert, AlertTitle, Badge, Button } from "@dev-hub/core/ui";
import { ArrowUpRightIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { PermissionCard } from "./chat/PermissionCard.tsx";
import { QuestionCard } from "./chat/QuestionCard.tsx";
import { answer, askingStore, projectNamesStore, sessionsStore } from "./data.ts";
import type { GoneWhy, Motion } from "./deck-state.ts";
import type { DeckCard as Card, RequestItem } from "./queue.ts";
import { StatusBadge } from "./status.tsx";

function Heading({
  id,
  review,
  onOpen,
  onLeave,
}: {
  id: string;
  review: boolean;
  onOpen: (id: string) => void;
  onLeave: (pane: PaneId) => void;
}) {
  const title = useItem(sessionsStore, id, (s) => s?.title) || "Session";
  const status = useItem(sessionsStore, id, (s) => s?.status);
  const agentType = useItem(sessionsStore, id, (s) =>
    s?.kind === "subagent" ? s.agentType : null,
  );
  const role = useItem(sessionsStore, id, (s) => s?.role);
  const parentId = useItem(sessionsStore, id, (s) => s?.parentId) ?? "";
  const parent = useItem(sessionsStore, parentId, (s) => s?.title);
  const projectId = useItem(sessionsStore, id, (s) => s?.projectId) ?? "";
  const project = useItem(projectNamesStore, projectId);
  const badges = useBadges("session");
  /** The pane a pressed badge opened a view in, if it did. */
  const opened = useRef<PaneId | null>(null);
  const stopHearing = useRef<() => void>(undefined);
  useEffect(() => () => stopHearing.current?.(), []);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      {review && status ? <StatusBadge status={status} /> : null}
      <h3 className="min-w-0 flex-1 basis-40 truncate text-sm font-medium" title={title}>
        {title}
      </h3>
      <Button variant="outline" size="xs" aria-label={`Open ${title}`} onClick={() => onOpen(id)}>
        <ArrowUpRightIcon data-icon="inline-start" />
        Open
      </Button>
      <div className="flex w-full min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {project ? (
          <span className="min-w-0 truncate" title={project.path}>
            {project.name}
          </span>
        ) : null}
        {agentType ? <Badge variant="outline">Subagent · {agentType}</Badge> : null}
        {role ? <Badge variant="outline">{role}</Badge> : null}
        {parent ? (
          <span className="min-w-0 truncate" title={parent}>
            in {parent}
          </span>
        ) : null}
        {/* A badge may open a view behind this dialog: the deck gives way to it. */}
        <span
          role="presentation"
          className="contents"
          onClickCapture={() => {
            // Listens while the badge's own click runs, between this and the one below.
            stopHearing.current?.();
            opened.current = null;
            stopHearing.current = layoutStore.onPersonOpen((pane) => (opened.current = pane));
          }}
          onClick={() => {
            stopHearing.current?.();
            if (opened.current) onLeave(opened.current);
          }}
        >
          {badges.map((ItemBadge, i) => (
            <ItemBadge key={i} id={id} passive={false} />
          ))}
        </span>
      </div>
    </div>
  );
}

/** The card's request while it waits, else the last one it had. */
function useRequest(card: SessionOf): RequestItem | undefined {
  const requestId = card.kind === "request" ? card.requestId : null;
  const now = useItem(askingStore, card.sessionId, (a) =>
    requestId === null ? undefined : a?.requests.find((r) => r.requestId === requestId),
  );
  const [last, setLast] = useState(now);
  if (now && now !== last) setLast(now);
  return now ?? last;
}

const GONE: Record<GoneWhy, { title: string; text: string }> = {
  answered: { title: "Answered elsewhere", text: "Nothing to do here: move on to the next card." },
  withdrawn: { title: "Withdrawn", text: "The session no longer asks: move on to the next card." },
  seen: { title: "Seen elsewhere", text: "Move on to the next card." },
};
const ITEM_GONE: Record<GoneWhy, { title: string; text: string }> = {
  ...GONE,
  answered: { title: "Decided elsewhere", text: "Nothing to do here: move on to the next card." },
  withdrawn: { title: "Withdrawn", text: "It no longer waits for you: move on to the next card." },
};

type Props = {
  card: Card;
  /** How the card went elsewhere, while it stays in front: its form is disabled. */
  gone?: GoneWhy | null;
  /** The card's request is about to be answered here, leaving `motion`'s way (so its leaving isn't news). */
  onAnswering: (key: string, motion: Motion) => void;
  /** Sending that answer failed. */
  onFailed: (key: string, message: string) => void;
  /** Open this view in the right pane (the deck closes). */
  onOpen: (view: ViewRef) => void;
  /** Something else opened from the card, in this pane: the deck closes for it. */
  onLeave: (pane: PaneId) => void;
};

type ItemOf = Extract<Card, { kind: "item" }>;
type SessionOf = Exclude<Card, ItemOf>;

export function DeckCard(props: Props) {
  const { card } = props;
  return card.kind === "item" ? (
    <ItemCard {...props} card={card} />
  ) : (
    <SessionCard {...props} card={card} />
  );
}

/** A feature's item: its kind's own card, or a note once that feature is off. */
function ItemCard({ card, gone = null, onAnswering, onFailed, onOpen }: Props & { card: ItemOf }) {
  const Face = needsYouKind(card.item)?.Card;
  const note = gone ? ITEM_GONE[gone] : null;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {note ? (
        <Alert data-deck-gone>
          <AlertTitle>{note.title}</AlertTitle>
          <span className="text-sm text-muted-foreground">{note.text}</span>
        </Alert>
      ) : null}
      {/* The kind's card puts its own decisions out of use once `gone`; Open stays. */}
      {Face ? (
        <Face
          id={card.id}
          gone={gone === "seen" ? "answered" : gone}
          onAnswering={(motion) => onAnswering(card.key, motion)}
          onFailed={(message) => onFailed(card.key, message)}
          onOpen={onOpen}
        />
      ) : (
        <p className="text-sm text-muted-foreground">No longer available here.</p>
      )}
    </div>
  );
}

function SessionCard({
  card,
  gone = null,
  onAnswering,
  onFailed,
  onOpen,
  onLeave,
}: Props & { card: SessionOf }) {
  const item = useRequest(card);
  const send = (input: Parameters<typeof answer>[1], motion: Motion) => {
    onAnswering(card.key, motion);
    return answer(card.sessionId, input).catch((err: unknown) => {
      onFailed(card.key, err instanceof Error ? err.message : String(err));
      throw err;
    });
  };
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Heading
        id={card.sessionId}
        review={card.kind === "review"}
        onOpen={(id) => onOpen({ kind: "session", params: { id } })}
        onLeave={onLeave}
      />
      {gone ? (
        <Alert data-deck-gone>
          <AlertTitle>{GONE[gone].title}</AlertTitle>
          <span className="text-sm text-muted-foreground">{GONE[gone].text}</span>
        </Alert>
      ) : null}
      {/* Gone elsewhere: the form stays as it was, out of use. */}
      <fieldset disabled={gone !== null} className="contents">
        {card.kind === "review" ? (
          <p className="text-sm text-muted-foreground">
            Ended since you last looked. Open it to see how it went.
          </p>
        ) : item?.kind === "permission" ? (
          <PermissionCard
            item={item}
            onAnswer={(requestId, decision) =>
              send({ requestId, decision }, decision === "allow" ? "right" : "left")
            }
          />
        ) : item?.kind === "question" ? (
          <QuestionCard
            item={item}
            onAnswer={(requestId, answers) =>
              send({ requestId, decision: "allow", answers }, "right")
            }
            onDecline={(requestId) => send({ requestId, decision: "deny" }, "left")}
          />
        ) : (
          <p className="text-sm text-muted-foreground">
            Needs you: a permission or a question. Open the session to answer it.
          </p>
        )}
      </fieldset>
    </div>
  );
}
