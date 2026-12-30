// A room's header (docs/specs/room-one-chat.md 5.1): one row with its state, its
// project, its goal, its results and its crew behind buttons, and "…" with Show everything,
// the loop guard and Close room. The pane's own bar shows the title; in a
// narrow pane the buttons keep their icons and lose their words.

import { errorText, type ItemStore } from "@dev-hub/core/client";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Field,
  FieldDescription,
  FieldLabel,
  Input,
  Markdown,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Spinner,
  cn,
} from "@dev-hub/core/ui";
import {
  ChevronDownIcon,
  EllipsisIcon,
  OctagonPauseIcon,
  TargetIcon,
  UsersIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { LEAD, type Message, type Room } from "../contract.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { CrewList, useCrew } from "./Crew.tsx";
import { closeRoom, setPauseAfter, stopRoom, usePauseAfter, useProjectName } from "./data.ts";
import { PersonAvatar } from "./MessageCard.tsx";
import { peopleOf } from "./people.ts";
import { CLOSE_ROOM, showRoomError } from "./RoomMenus.tsx";
import { ResultsButton } from "./Results.tsx";
import { RoomCostButton } from "./RoomCost.tsx";
import { ROW_STATE } from "./RoomRows.tsx";
import { unreadForYou, useSeen } from "./seen.ts";
import { useRoomState } from "./signal.ts";
import { Word } from "./Word.tsx";

/** How many of the crew's avatars the button shows. */
const AVATARS = 5;

export function RoomHeader(props: {
  room: Room;
  store: ItemStore<Message>;
  /** Whether its messages are here: without them there is no chat to show a report in. */
  loaded: boolean;
  /** Whether the whole log shows in place of the chat. */
  everything: boolean;
  onEverything: (on: boolean) => void;
  /** Shows one message in the chat (a report in Results). */
  onMessage: (seq: number) => void;
}) {
  const { room } = props;
  const project = useProjectName(room.projectId);
  const seen = useSeen(room.id);
  const state = useRoomState(room, unreadForYou(room.lastForYou, seen));
  const look = ROW_STATE[state?.kind ?? "quiet"];
  return (
    <div className="@container/header shrink-0 border-b border-border">
      <div className="flex h-10 items-center gap-2 px-4">
        <Badge
          variant="outline"
          className={cn("shrink-0 border-transparent", look.tone, look.soft)}
          role="status"
        >
          {look.label}
        </Badge>
        {project && (
          <span className="min-w-0 truncate text-xs text-muted-foreground" title={project}>
            {project}
          </span>
        )}
        <GoalButton goal={room.goal} />
        {props.loaded && (
          <ResultsButton room={room} store={props.store} onReport={props.onMessage} />
        )}
        {room.status !== "proposed" && <RoomCostButton room={room} />}
        <div className="ms-auto flex shrink-0 items-center gap-1">
          <StopButton room={room} />
          {room.status !== "proposed" && <CrewButton room={room} store={props.store} />}
          <RoomMenu room={room} everything={props.everything} onEverything={props.onEverything} />
        </div>
      </div>
    </div>
  );
}

/**
 * Stops the room in one click (docs/specs/room-one-chat.md 3.6): no confirmation, as
 * nothing is lost and the person's next message resumes it. Shown while it runs.
 */
function StopButton({ room }: { room: Room }) {
  const [busy, setBusy] = useState(false);
  if ((room.status !== "open" && room.status !== "paused") || room.stoppedAt) return null;
  const stop = () => {
    setBusy(true);
    stopRoom(room)
      .catch(showRoomError)
      .finally(() => setBusy(false));
  };
  return (
    <Button
      variant="ghost"
      size="sm"
      className="shrink-0"
      disabled={busy}
      onClick={stop}
      title="Stop: interrupt every member and the lead, drop waiting messages, and wait for your message"
    >
      {busy ? <Spinner /> : <OctagonPauseIcon />}
      <Word>Stop</Word>
    </Button>
  );
}

function GoalButton({ goal }: { goal: string }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="shrink-0" title="Goal: what the room is for">
          <TargetIcon />
          <Word>Goal</Word>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={8}
        className="max-h-(--radix-popover-content-available-height) w-96 max-w-(--radix-popover-content-available-width) overflow-y-auto p-3"
      >
        <h3 className="text-xs font-medium text-muted-foreground">Goal</h3>
        <div className="min-w-0 text-sm wrap-break-word [&_p]:whitespace-pre-wrap">
          <Markdown text={goal} />
        </div>
      </PopoverContent>
    </Popover>
  );
}

function CrewButton({ room, store }: { room: Room; store: ItemStore<Message> }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const crew = useCrew(room, () => button.current?.focus());
  const who = useMemo(() => peopleOf(room), [room]);
  const here = room.members
    .filter((m) => !m.removedAt)
    .toSorted((a, b) => Number(b.name === LEAD) - Number(a.name === LEAD));
  const size = here.filter((m) => m.name !== LEAD).length;
  const then = (run: () => void) => () => {
    setOpen(false);
    run();
  };
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button ref={button} variant="ghost" size="sm" aria-label={`Crew: ${size}`}>
            <span aria-hidden className="hidden items-center gap-0.5 @lg/header:flex">
              {here.slice(0, AVATARS).map((m) => (
                <PersonAvatar key={m.name} person={who(m.name)} size="sm" />
              ))}
              {here.length > AVATARS && (
                <span className="text-xs text-muted-foreground">+{here.length - AVATARS}</span>
              )}
            </span>
            <span className="flex items-center gap-1 tabular-nums @lg/header:hidden">
              <UsersIcon />
              {size}
            </span>
            <Word>Crew</Word>
            <ChevronDownIcon />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          collisionPadding={8}
          aria-label="Crew"
          className="max-h-(--radix-popover-content-available-height) w-80 max-w-(--radix-popover-content-available-width) overflow-y-auto p-2"
        >
          <CrewList
            room={room}
            store={store}
            onAdd={then(crew.add)}
            onRemove={(name) => then(() => crew.remove(name))()}
            onOpened={() => setOpen(false)}
          />
        </PopoverContent>
      </Popover>
      {crew.dialogs}
    </>
  );
}

function RoomMenu(props: { room: Room; everything: boolean; onEverything: (on: boolean) => void }) {
  const { room, everything } = props;
  const pauseAfter = usePauseAfter();
  const [dialog, setDialog] = useState<"pause" | "close" | null>(null);
  const proposed = room.status === "proposed";
  const button = useRef<HTMLButtonElement>(null);
  // The menu's item that opened the dialog is gone by the time it closes.
  const backToMenu = (event: Event) => {
    event.preventDefault();
    button.current?.focus();
  };
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button ref={button} variant="ghost" size="icon-sm" aria-label="Room actions">
            <EllipsisIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto">
          {!proposed && (
            <DropdownMenuItem onSelect={() => props.onEverything(!everything)}>
              {everything ? "Back to the chat" : "Show everything"}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => setDialog("pause")}>
            {pauseAfter === 0 ? "Loop guard: never pauses…" : "Loop guard…"}
            {pauseAfter !== null && pauseAfter > 0 && room.status !== "closed" && !proposed && (
              <span className="text-xs text-muted-foreground">
                {room.sincePerson} of {pauseAfter} messages without you
              </span>
            )}
          </DropdownMenuItem>
          {room.status !== "closed" && !proposed && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => setDialog("close")}>
                Close room…
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <PauseAfterDialog
        open={dialog === "pause"}
        current={pauseAfter}
        onClose={() => setDialog(null)}
        onCloseAutoFocus={backToMenu}
      />
      <ConfirmDialog
        open={dialog === "close"}
        title="Close this room?"
        description={CLOSE_ROOM}
        action="Close room"
        run={() => closeRoom(room)}
        onClose={() => setDialog(null)}
        onCloseAutoFocus={backToMenu}
      />
    </>
  );
}

function PauseAfterDialog(props: {
  open: boolean;
  current: number | null;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (props.open) {
      setValue(String(props.current ?? 40));
      setError(undefined);
    }
  }, [props.open, props.current]);
  const save = (e: FormEvent) => {
    e.preventDefault();
    const n = Number(value);
    if (!Number.isInteger(n) || n < 0) {
      setError("Enter a whole number, 0 or more.");
      return;
    }
    setBusy(true);
    setPauseAfter(n).then(
      () => {
        setBusy(false);
        props.onClose();
      },
      (err: unknown) => {
        setBusy(false);
        setError(errorText(err));
      },
    );
  };
  return (
    <Dialog open={props.open} onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent onCloseAutoFocus={props.onCloseAutoFocus}>
        <form onSubmit={save} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Loop guard</DialogTitle>
            <DialogDescription>
              A room pauses after this many messages are delivered without a message from you.
              Applies to every room.
            </DialogDescription>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor="rooms-pause-after">Pause after (messages)</FieldLabel>
            <Input
              id="rooms-pause-after"
              type="number"
              min={0}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
            <FieldDescription>0 never pauses.</FieldDescription>
            {error && <p className="text-sm text-status-danger">{error}</p>}
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={props.onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy && <Spinner />}
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
