// The room's crew (docs/specs/room-one-chat.md 5.1), in its header's popover:
// each member's status, what it is doing now and its turns, its model and effort, Add member, Remove,
// and those who left, behind a closed "Left (N)" (T-115). A click opens a member's session on the right.

import {
  openView,
  useItem,
  useItemControl,
  useItemState,
  type ItemStore,
} from "@dev-hub/core/client";
import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  RowMenus,
  cn,
  type RowAction,
} from "@dev-hub/core/ui";
import {
  ChevronRightIcon,
  SquareArrowOutUpRightIcon,
  UserMinusIcon,
  UserPlusIcon,
} from "lucide-react";
import { useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { LEAD, USER, type Member, type Message, type Room } from "../contract.ts";
import { memberActivity, memberSessions } from "./data.ts";
import { AddMemberDialog, canChangeCrew, RemoveMemberDialog } from "./MemberActions.tsx";
import { ago, progressOf, type MemberProgress } from "./members.ts";
import { PersonAvatar } from "./MessageCard.tsx";
import { peopleOf, type Person } from "./people.ts";
import { SESSION_STATUS } from "./status.ts";

function useProgress(room: Room, store: ItemStore<Message>) {
  const { ids, items } = useItemState(store);
  return useMemo(
    () =>
      progressOf(
        room,
        ids.flatMap((id) => items.get(id) ?? []),
      ),
    [room, ids, items],
  );
}

/**
 * The crew's list and the dialogs it opens, drawn outside its popover, which
 * closes when one opens. `returnFocus`: where focus goes once one closes: what
 * opened it left with the popover.
 */
export function useCrew(room: Room, returnFocus: () => void) {
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  return {
    add: () => setAdding(true),
    remove: setRemoving,
    dialogs: (
      <>
        <AddMemberDialog
          room={room}
          open={adding}
          onClose={() => setAdding(false)}
          returnFocus={returnFocus}
        />
        <RemoveMemberDialog
          room={room}
          name={removing}
          onClose={() => setRemoving(null)}
          returnFocus={returnFocus}
        />
      </>
    ),
  };
}

export function CrewList(props: {
  room: Room;
  store: ItemStore<Message>;
  onAdd: () => void;
  onRemove: (name: string) => void;
  /** A member's session opened: the popover gives way to it. */
  onOpened: () => void;
}) {
  const { room, store } = props;
  const progress = useProgress(room, store);
  const who = useMemo(() => peopleOf(room), [room]);
  const changeable = canChangeCrew(room);
  // The lead first: it is who the person talks to.
  const rows = room.members
    .map((m, i) => ({ m, p: progress[i]! }))
    .toSorted((a, b) => Number(b.m.name === LEAD) - Number(a.m.name === LEAD));
  const left = rows.filter(({ m }) => m.removedAt);
  const row = ({ m, p }: (typeof rows)[number]) => (
    <MemberRow
      key={m.name}
      member={m}
      person={who(m.name)}
      progress={p}
      onOpened={props.onOpened}
      configurable={room.status !== "closed" && !m.removedAt}
      onRemove={
        changeable && m.name !== LEAD && !m.removedAt ? () => props.onRemove(m.name) : undefined
      }
    />
  );
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2 px-2">
        <h3 className="text-xs font-medium text-muted-foreground">Crew</h3>
        {changeable && (
          <Button variant="ghost" size="xs" onClick={props.onAdd}>
            <UserPlusIcon />
            Add member
          </Button>
        )}
      </div>
      {rows.filter(({ m }) => !m.removedAt).map(row)}
      {left.length > 0 && <LeftSection rows={left.map(row)} />}
    </div>
  );
}

/** Those who left, closed at first: still there to open, out of the crew's way. */
function LeftSection(props: { rows: ReactNode[] }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="flex flex-col gap-1 border-t border-border pt-2"
    >
      <CollapsibleTrigger asChild>
        <Button
          variant="ghost"
          size="xs"
          className="me-auto ms-1 gap-1 px-1 text-muted-foreground aria-expanded:bg-transparent aria-expanded:hover:bg-muted"
        >
          <ChevronRightIcon className={cn("transition-transform", open && "rotate-90")} />
          Left ({props.rows.length})
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-1">{props.rows}</CollapsibleContent>
    </Collapsible>
  );
}

function StatusLabel({ sessionId }: { sessionId: string | null }) {
  const session = useItem(memberSessions, sessionId ?? "");
  const status = session ? SESSION_STATUS[session.status] : undefined;
  if (!status) return null;
  return <span className={cn("text-xs", status.tone)}>{status.label}</span>;
}

function MemberRow(props: {
  member: Member;
  person: Person;
  progress: MemberProgress;
  onOpened: () => void;
  /** It still works in the room: its model and effort can change. */
  configurable: boolean;
  /** The person's Remove, for a member they may remove now. */
  onRemove?: () => void;
}) {
  const { member, person, progress } = props;
  const ModelControl = useItemControl("session");
  const open = () => {
    if (!member.sessionId) return;
    openView({ kind: "session", params: { id: member.sessionId } }, "right");
    props.onOpened();
  };
  const session = useItem(memberSessions, member.sessionId ?? "");
  const activity = useItem(memberActivity, member.sessionId ?? "");
  const working = session?.status === "running" || session?.status === "starting";
  // Past auto, a member takes only the person's messages; in auto the room's still reach it.
  const loose =
    session &&
    session.permissionMode !== "default" &&
    session.permissionMode !== "plan" &&
    session.permissionMode !== "auto";
  useMinute();
  const last = progress.lastPost;
  const now = working
    ? (activity?.line ?? "working…")
    : last
      ? `posted ${ago(last.createdAt)} to ${last.to === USER ? "you" : last.to}`
      : "no posts yet";
  return (
    <div className="flex flex-col px-2 py-1.5" data-member={member.name}>
      <div className="flex min-w-0 items-center gap-2">
        {/* Only the name opens the session; the details read as text, not as its label. */}
        <RowMenus label={person.label} actions={() => memberActions(member, open, props.onRemove)}>
          <Button
            variant="ghost"
            size="sm"
            className="-ms-1 h-auto min-w-0 justify-start gap-2 px-1 py-0.5"
            disabled={!member.sessionId}
            title={
              member.name === LEAD
                ? "Open the room lead's session"
                : `Open ${member.name}'s session`
            }
            onClick={open}
          >
            <PersonAvatar person={person} size="sm" />
            <span className="truncate text-sm font-medium">{person.label}</span>
          </Button>
        </RowMenus>
        <span className="ms-auto flex shrink-0 items-center gap-2">
          {member.removedAt && (
            <span className="text-xs text-muted-foreground">left {ago(member.removedAt)}</span>
          )}
          {/* One who left is only worth a state while its session is on again (T-96). */}
          {member.removedAt && session?.unread && (
            <span className="text-xs text-status-info">Unread</span>
          )}
          {(!member.removedAt || (session && session.status !== "stopped")) && (
            <StatusLabel sessionId={member.sessionId} />
          )}
        </span>
      </div>
      <div className="flex min-w-0 flex-col gap-0.5 ps-8 text-xs text-muted-foreground">
        {(person.role || person.kind === "lead") && (
          <span className="truncate">
            {person.kind !== "lead"
              ? person.role
              : member.sessionId
                ? "the room's lead"
                : "the main lead, not moved to a lead of its own"}
          </span>
        )}
        {member.part && (
          <span className="line-clamp-2" title={member.part}>
            Part: {member.part}
          </span>
        )}
        <span className="flex min-w-0 gap-1">
          <span className="min-w-0 truncate text-foreground" title={now}>
            {now}
          </span>
          <span className="shrink-0">
            · {progress.turns} {progress.turns === 1 ? "turn" : "turns"}
          </span>
        </span>
        {loose && (
          <span className="text-status-warning">
            {session.permissionMode} mode: takes only your messages
          </span>
        )}
        {ModelControl && props.configurable && member.sessionId && (
          // Its icon stands under the name's first letter, its label after it.
          <div className="-ms-2 flex min-w-0 flex-wrap items-center">
            <ModelControl
              id={member.sessionId}
              whose={member.name === LEAD ? "The lead" : member.name}
            />
          </div>
        )}
      </div>
    </div>
  );
}

/** A member row's actions: open its session, and the person's Remove when they may. */
function memberActions(member: Member, open: () => void, onRemove?: () => void): RowAction[] {
  return [
    ...(member.sessionId
      ? [
          {
            type: "item" as const,
            label: "Open its session",
            icon: SquareArrowOutUpRightIcon,
            onSelect: open,
          },
        ]
      : []),
    ...(onRemove
      ? [
          { type: "separator" as const },
          {
            type: "item" as const,
            label: "Remove from the room…",
            icon: UserMinusIcon,
            destructive: true,
            afterClose: true,
            onSelect: onRemove,
          },
        ]
      : []),
  ];
}

/** Re-renders once a minute, so "posted 3 min ago" keeps up. */
const minute = (() => {
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let tick = 0;
  return {
    get: () => tick,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      timer ??= setInterval(() => {
        tick++;
        for (const l of listeners) l();
      }, 60_000);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && timer) {
          clearInterval(timer);
          timer = undefined;
        }
      };
    },
  };
})();
function useMinute() {
  useSyncExternalStore(minute.subscribe, minute.get);
}
