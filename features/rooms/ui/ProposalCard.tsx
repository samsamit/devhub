// A room proposed before rooms started at once (T-67) as a card, wherever the
// person reads about it (T-37): in Needs you (`DeckProposal`, through core's
// needs-you.ts) and under the lead's old rooms.propose call in its chat
// (`ProposeCall`, a tool view, which also shows a rooms.create call's room). The title, the
// project and linked ticket (other features' `room` badges), the members with
// their roles and candidates, the goal folded, and OK and Decline right on the
// card; Open shows the whole room view. `ProposalActions` is the room view's
// own OK and Decline too, so the three never differ.

import {
  errorText,
  openView,
  useBadges,
  useItem,
  type NeedsYouCardProps,
  type ToolViewProps,
  type ViewRef,
} from "@dev-hub/core/client";
import { Badge, Button, Spinner, cn } from "@dev-hub/core/ui";
import { ArrowUpRightIcon, UsersIcon } from "lucide-react";
import { useState } from "react";
import { LEAD, type Room } from "../contract.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { approveRoom, declineRoom, roomsStore, useProjectName, useRoomsLoad } from "./data.ts";
import { ROOM_STATUS } from "./status.ts";

const roomView = (id: string): ViewRef => ({ kind: "room", params: { id } });

/**
 * OK and Decline of a proposal. `onAnswering` hears the person act (OK goes
 * right, Decline left) before the verb answers; `onFailed` hears it fail.
 */
export function ProposalActions({
  room,
  onAnswering,
  onFailed,
  disabled = false,
}: {
  room: Room;
  onAnswering?: (motion: "left" | "right") => void;
  onFailed?: (message: string) => void;
  /** Decided elsewhere: shown, out of use. */
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [declining, setDeclining] = useState(false);
  const ok = () => {
    setBusy(true);
    setError(undefined);
    onAnswering?.("right");
    approveRoom(room).then(
      () => setBusy(false),
      (err: unknown) => {
        setBusy(false);
        setError(errorText(err));
        onFailed?.(errorText(err));
      },
    );
  };
  const decline = () => {
    onAnswering?.("left");
    return declineRoom(room).catch((err: unknown) => {
      onFailed?.(errorText(err));
      throw err;
    });
  };
  return (
    <>
      {error && <p className="text-sm text-status-danger">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || disabled} onClick={ok}>
          {busy && <Spinner />}
          Start the room
        </Button>
        <Button variant="outline" disabled={busy || disabled} onClick={() => setDeclining(true)}>
          Decline
        </Button>
      </div>
      <ConfirmDialog
        open={declining}
        title="Decline this proposal?"
        description="The proposal is dropped; nothing ran. A new room starts at once from New room."
        action="Decline"
        run={decline}
        onClose={() => setDeclining(false)}
      />
    </>
  );
}

/** The goal, two lines (its lines run together) until the person unfolds it. */
function Goal({ goal }: { goal: string }) {
  const [more, setMore] = useState(false);
  const long = goal.length > 160 || goal.includes("\n");
  return (
    <div className="flex flex-col items-start gap-1">
      {/* Folded, its lines run together: a blank line would leave the two lines half empty. */}
      <p
        className={cn(
          "text-sm text-muted-foreground",
          more ? "whitespace-pre-wrap" : "line-clamp-2",
        )}
      >
        {more ? goal : goal.replace(/\s+/g, " ").trim()}
      </p>
      {long ? (
        <Button variant="link" size="xs" className="px-0" onClick={() => setMore((m) => !m)}>
          {more ? "Less" : "Whole goal"}
        </Button>
      ) : null}
    </div>
  );
}

function Members({ room }: { room: Room }) {
  const candidates = room.members.filter((m) => m.candidate).length;
  return (
    <div className="flex flex-col gap-1.5">
      <ul className="flex flex-wrap gap-1.5" aria-label="Members">
        {room.members.map((m) => (
          <li
            key={m.name}
            className="flex min-w-0 items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs"
          >
            <span className="font-medium">{m.name}</span>
            <span className="max-w-48 truncate text-muted-foreground" title={m.role}>
              {m.name === LEAD ? "the lead" : m.role}
            </span>
            {m.candidate ? (
              <Badge
                variant="outline"
                className="border-transparent bg-status-waiting-soft text-status-waiting"
              >
                Candidate
              </Badge>
            ) : null}
          </li>
        ))}
      </ul>
      {candidates > 0 ? (
        <p className="text-xs text-muted-foreground">
          Hire {candidates === 1 ? "its candidate" : `its ${candidates} candidates`} in Hirings
          first; a candidate you hired joins as that role.
        </p>
      ) : null}
    </div>
  );
}

/** A proposal's card: what it is, who's in it, its goal, and the person's OK and Decline. */
export function ProposalCard({
  room,
  onOpen,
  onAnswering,
  onFailed,
  passive = false,
  decided = false,
}: {
  room: Room;
  onOpen: (view: ViewRef) => void;
  onAnswering?: (motion: "left" | "right") => void;
  onFailed?: (message: string) => void;
  /** Decided elsewhere (Needs you's `gone`): OK and Decline show, out of use; Open stays. */
  decided?: boolean;
  /** Other features' badges as plain text (in the modal deck, where a badge's own view would open behind it). */
  passive?: boolean;
}) {
  const project = useProjectName(room.projectId);
  const badges = useBadges("room");
  const status = ROOM_STATUS[room.status];
  return (
    <div className="flex min-w-0 flex-col gap-3" data-room-proposal={room.id}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <UsersIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <h3 className="min-w-0 flex-1 basis-40 truncate text-sm font-medium" title={room.title}>
          {room.title}
        </h3>
        <Badge variant="outline" className={cn("border-transparent", status.tone, status.soft)}>
          {room.status === "proposed" ? "Room proposal" : status.label}
        </Badge>
        <Button
          variant="outline"
          size="xs"
          aria-label={`Open room ${room.title}`}
          onClick={() => onOpen(roomView(room.id))}
        >
          <ArrowUpRightIcon data-icon="inline-start" />
          Open
        </Button>
        <div className="flex w-full min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {project ? <span className="min-w-0 truncate">{project}</span> : null}
          {badges.map((RoomBadge, i) => (
            <RoomBadge key={i} id={room.id} passive={passive} />
          ))}
          <span>{room.proposedBy === "agent" ? "proposed by the lead" : "proposed by you"}</span>
        </div>
      </div>
      <Members room={room} />
      <Goal goal={room.goal} />
      {room.status === "proposed" ? (
        <ProposalActions
          room={room}
          onAnswering={onAnswering}
          onFailed={onFailed}
          disabled={decided}
        />
      ) : null}
    </div>
  );
}

/** The room while it is in the store, else the last one seen (a card leaves as it was). */
function useRoom(id: string): Room | undefined {
  const now = useItem(roomsStore, id);
  const [last, setLast] = useState(now);
  if (now && now !== last) setLast(now);
  return now ?? last;
}

/** Needs you's card for a proposal (rooms' `needsYou` kind). */
export function DeckProposal({ id, gone, onAnswering, onFailed, onOpen }: NeedsYouCardProps) {
  useRoomsLoad();
  const room = useRoom(id);
  if (!room) return null;
  return (
    <ProposalCard
      room={room}
      onOpen={onOpen}
      onAnswering={onAnswering}
      onFailed={onFailed}
      decided={gone !== null}
      passive
    />
  );
}

/** The room a rooms.propose call answered with, or null while it runs or when it failed. */
export function proposedRoomOf(props: ToolViewProps): Room | null {
  if (props.status !== "done" || !props.result) return null;
  try {
    const out = JSON.parse(props.result) as { room?: Room };
    return out.room?.id ? out.room : null;
  } catch {
    return null;
  }
}

/**
 * Under the lead's rooms.create call, or an old rooms.propose call: a
 * proposal's card while it waits, else one line with how the room stands
 * (open, closed, declined) and View room.
 */
export function ProposeCall(props: ToolViewProps) {
  const answered = proposedRoomOf(props);
  if (!answered) return null;
  return <ChatProposal answered={answered} />;
}

function ChatProposal({ answered }: { answered: Room }) {
  const load = useRoomsLoad();
  const live = useItem(roomsStore, answered.id);
  const open = (view: ViewRef) => openView(view, "right");
  const frame =
    "mt-1 ml-6 flex max-w-xl flex-col gap-2 rounded-md border border-border p-3 text-sm";
  if (live?.status === "proposed") {
    return (
      <div className={frame}>
        <ProposalCard room={live} onOpen={open} />
      </div>
    );
  }
  // Gone from the store once rooms loaded: the person declined it.
  const status = live
    ? ROOM_STATUS[live.status].label
    : load.state === "ready"
      ? "Declined"
      : undefined;
  if (!status) return null;
  return (
    <div className={cn(frame, "flex-row flex-wrap items-center")}>
      <UsersIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1 truncate font-medium" title={answered.title}>
        Room: {answered.title}
      </span>
      <Badge variant="outline">{status}</Badge>
      {live ? (
        <Button variant="outline" size="xs" onClick={() => open(roomView(live.id))}>
          <ArrowUpRightIcon data-icon="inline-start" />
          View room
        </Button>
      ) : null}
    </div>
  );
}
