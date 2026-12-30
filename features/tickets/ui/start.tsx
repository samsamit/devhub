// Starting work on a ticket (T-97): one split button, whose main part does the
// project's default (a session or a room, the `start` customisation) and whose
// menu offers both. On the page's header it goes to the ticket's live work
// when there is any; in the Work tab (`more`) it always starts more.

import { openView, type PaneId } from "@dev-hub/core/client";
import { ActionsMenu, Button, ButtonGroup, type RowAction } from "@dev-hub/core/ui";
import {
  ChevronDownIcon,
  MessageSquareIcon,
  PlayIcon,
  PlusIcon,
  SquareArrowOutUpRightIcon,
  UsersIcon,
} from "lucide-react";
import { useSyncExternalStore } from "react";
import type { Ticket } from "../contract.ts";
import type { StartAs } from "../customisations.ts";
import { liveWork, openRoomOf } from "./apply.ts";
import { roomsOn, roomsStore, sessionsStore, workLoaded } from "./data.ts";
import { openDialog } from "./dialogs.tsx";
import { useStartAs } from "./views.ts";

type Item = Extract<RowAction, { type: "item" }>;

const open = (kind: StartAs, id: string, pane: PaneId) => openView({ kind, params: { id } }, pane);

/**
 * The ways to start work on a ticket, for a menu: a session and, while rooms
 * runs, a room; a ticket has one open room at a time, so that one is opened
 * (left out without `opens`: the button beside the menu does it).
 */
export function startActions(ticket: Ticket, pane: PaneId, opens = true): Item[] {
  const start = (as: StartAs, icon: Item["icon"]): Item => ({
    type: "item",
    label: `Start in a ${as}…`,
    icon,
    // The dialog keeps the focus once the menu has closed.
    afterClose: true,
    onSelect: () => openDialog({ kind: "start", ticketId: ticket.id, as, pane }),
  });
  const room = openRoomOf(ticket, roomsStore.getState());
  return [
    start("session", MessageSquareIcon),
    ...(room && !opens
      ? []
      : room
        ? [
            {
              type: "item" as const,
              label: "Open the room",
              icon: UsersIcon,
              onSelect: () => open("room", room, pane),
            },
          ]
        : roomsOn.get()
          ? [start("room", UsersIcon)]
          : []),
  ];
}

export function StartButton(props: { ticket: Ticket; pane: PaneId; more?: boolean }) {
  const { ticket, pane, more = false } = props;
  // Until sessions and rooms are in, a click could start work that is under way already.
  const loaded = useSyncExternalStore(workLoaded.subscribe, workLoaded.get);
  const fallback = useStartAs(ticket.projectId);
  const rooms = useSyncExternalStore(roomsOn.subscribe, roomsOn.get);
  const room = useSyncExternalStore(roomsStore.subscribe, () =>
    openRoomOf(ticket, roomsStore.getState()),
  );
  // As text, so the button renders again only when where it goes changes.
  const work = () => {
    const live = more ? null : liveWork(ticket, sessionsStore.getState(), roomsStore.getState());
    return live ? `${live.kind}:${live.id}` : "";
  };
  useSyncExternalStore(roomsStore.subscribe, work);
  const live = useSyncExternalStore(sessionsStore.subscribe, work);
  // One open room per ticket: more work beside it is a session.
  const as = more && room ? "session" : fallback;
  const [kind, id] = live.split(":") as [StartAs, string];
  const goesTo = (kind === "room" ? roomsStore : sessionsStore).getState().items.get(id)?.title;
  // A session is all there is to start, and the button starts it: nothing to choose.
  const choices = live !== "" || rooms || as !== "session";
  // A project may show the Sessions section on the Overview too: each button names itself.
  const ways = more ? "Ways to start more" : "Ways to start";
  return (
    <ButtonGroup>
      {live ? (
        <Button variant="outline" size="xs" title={goesTo} onClick={() => open(kind, id, pane)}>
          <SquareArrowOutUpRightIcon />
          Open {kind}
        </Button>
      ) : (
        <Button
          variant="outline"
          size="xs"
          title={`Starts in a ${as}`}
          disabled={!loaded}
          onClick={() => openDialog({ kind: "start", ticketId: ticket.id, as, pane })}
        >
          {more ? <PlusIcon /> : <PlayIcon />}
          {more ? `New ${as}` : "Start work"}
        </Button>
      )}
      {choices && (
        <ActionsMenu
          actions={() => startActions(ticket, pane, kind !== "room")}
          trigger={
            <Button variant="outline" size="icon-xs" aria-label={ways} title={ways}>
              <ChevronDownIcon />
            </Button>
          }
        />
      )}
    </ButtonGroup>
  );
}
