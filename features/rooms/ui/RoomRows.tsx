// Rooms' rows in the sidebar's one tree: a room as one line (its state's
// icon, its title, its crew size; docs/specs/room-one-chat.md 4) that opens
// the room view, with its actions and its crew on right-click and behind
// "…" (its members aren't rows: the room folds them in), and a project's
// "Closed rooms (n)" folder.

import {
  openView,
  itemActionsFor,
  TREE_ITEM,
  useItem,
  useItemActions,
  useShownIn,
  useTreeExpanded,
  type TreeRowProps,
} from "@dev-hub/core/client";
import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  RowMenus,
  Spinner,
  cn,
} from "@dev-hub/core/ui";
import {
  ChevronRightIcon,
  CircleXIcon,
  HandIcon,
  OctagonPauseIcon,
  PauseIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react";
import { LEAD } from "../contract.ts";
import { memberSessions, roomsStore } from "./data.ts";
import { unreadForYou, useSeen } from "./seen.ts";
import { roomActions } from "./RoomMenus.tsx";
import { useRoomState, type RoomState } from "./signal.ts";
import { CLOSED } from "./tree.ts";

export const NEW_ROOM = { kind: "rooms.new", params: {} };

/** How each state reads, on the row and in the room's header: its words, icon and tone. */
export const ROW_STATE: Record<
  RoomState["kind"],
  { label: string; tone: string; soft: string; Icon: LucideIcon | null; strong: boolean }
> = {
  stopped: {
    label: "Stopped",
    tone: "text-status-waiting",
    soft: "bg-status-waiting-soft",
    Icon: OctagonPauseIcon,
    strong: true,
  },
  waiting: {
    label: "Needs you",
    tone: "text-status-waiting",
    soft: "bg-status-waiting-soft",
    Icon: HandIcon,
    strong: true,
  },
  error: {
    label: "Error",
    tone: "text-status-danger",
    soft: "bg-status-danger-soft",
    Icon: CircleXIcon,
    strong: true,
  },
  forYou: {
    label: "For you",
    tone: "text-status-info",
    soft: "bg-status-info-soft",
    Icon: null,
    strong: true,
  },
  working: {
    label: "Working",
    tone: "text-status-info",
    soft: "bg-status-info-soft",
    Icon: null,
    strong: true,
  },
  paused: {
    label: "Paused",
    tone: "text-status-warning",
    soft: "bg-status-warning-soft",
    Icon: PauseIcon,
    strong: false,
  },
  proposed: {
    label: "Proposed",
    tone: "text-status-waiting",
    soft: "bg-status-waiting-soft",
    Icon: UsersIcon,
    strong: false,
  },
  quiet: {
    label: "Quiet",
    tone: "text-muted-foreground",
    soft: "bg-muted",
    Icon: UsersIcon,
    strong: false,
  },
  closed: {
    label: "Closed",
    tone: "text-muted-foreground",
    soft: "bg-muted",
    Icon: UsersIcon,
    strong: false,
  },
};

/**
 * The state's icon, each with its own shape (never colour alone); `announce`
 * adds its words for screen readers (the row says them after the title instead).
 */
export function StateIcon({
  kind,
  className,
  announce = true,
}: {
  kind: RoomState["kind"];
  className?: string;
  announce?: boolean;
}) {
  const { label, tone, Icon } = ROW_STATE[kind];
  return (
    <span className={cn("flex size-4 shrink-0 items-center justify-center", tone, className)}>
      {kind === "forYou" ? (
        <span aria-hidden className="size-2 rounded-full bg-status-info" />
      ) : kind === "working" ? (
        <Spinner aria-hidden className="size-3.5" />
      ) : Icon ? (
        <Icon aria-hidden className="size-3.5" />
      ) : null}
      {announce && <span className="sr-only">{label}</span>}
    </span>
  );
}

const crewSize = (n: number) => (n === 1 ? "1 member" : `${n} members`);

export function RoomRow({ id }: TreeRowProps) {
  const room = useItem(roomsStore, id);
  const shown = useShownIn({ kind: "room", params: { id } }) !== null;
  const others = useItemActions("room");
  const seen = useSeen(id);
  const state = useRoomState(room, room ? unreadForYou(room.lastForYou, seen) : false);
  if (!room || !state) return null;
  const look = ROW_STATE[state.kind];
  const crew = room.members.filter((m) => m.name !== LEAD && !m.removedAt && m.sessionId).length;
  return (
    <RowMenus
      label={room.title}
      overlay
      actions={() => {
        // Read at the moment the menu opens.
        const now = roomsStore.getState().items.get(id) ?? room;
        return roomActions(now, itemActionsFor(others, id, now), memberSessions.getState().items);
      }}
    >
      <Button
        {...{ [TREE_ITEM]: "" }}
        variant="ghost"
        size="sm"
        className="h-7 min-w-0 flex-1 justify-start gap-2 px-1.5 font-normal"
        aria-current={shown ? "page" : undefined}
        title={`${room.title}\n${look.label} · ${crewSize(crew)}\nAlt-click opens it in the right pane.`}
        onClick={(e) => openView({ kind: "room", params: { id } }, e.altKey ? "right" : "center")}
      >
        {/* The chevron's column, kept as other leaf rows keep it: the icon lines up with theirs. */}
        <span aria-hidden className="size-4 shrink-0" />
        <StateIcon kind={state.kind} announce={false} />
        <span className={cn("min-w-0 flex-1 truncate text-start", look.strong && "font-medium")}>
          {room.title}
        </span>
        {state.kind !== "proposed" && <span className="sr-only">{look.label}</span>}
        {state.kind === "proposed" && (
          <span className={cn("shrink-0 text-xs font-medium", look.tone)}>{look.label}</span>
        )}
        {crew > 0 && (
          <span
            className="shrink-0 text-xs text-muted-foreground tabular-nums"
            aria-label={crewSize(crew)}
          >
            {crew}
          </span>
        )}
      </Button>
    </RowMenus>
  );
}

export function ClosedRoomsRow({ id, count, children }: TreeRowProps) {
  const [open, setOpen] = useTreeExpanded(`${CLOSED}:${id}`, false);
  // Its closed rooms may all sit under their tickets.
  if (count === 0) return null;
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild>
        <Button
          {...{ [TREE_ITEM]: "" }}
          data-expanded={open}
          variant="ghost"
          size="sm"
          className="h-7 w-full justify-start gap-1 px-1 text-xs font-normal text-muted-foreground aria-expanded:bg-transparent aria-expanded:hover:bg-muted"
        >
          <ChevronRightIcon className={cn("transition-transform", open && "rotate-90")} />
          Closed rooms ({count})
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>{children}</CollapsibleContent>
    </Collapsible>
  );
}
