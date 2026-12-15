// The `room` view (docs/specs/room-one-chat.md 5): the header, the chat with
// the room's lead (or, for tracing, everything said) and the composer. A
// proposal from before T-67 shows its members with OK and Decline instead.

import { openView, useItem, type PaneId, MentionScopeProvider } from "@dev-hub/core/client";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Skeleton,
} from "@dev-hub/core/ui";
import { useCallback, useMemo, useState } from "react";
import { LEAD, type Member, type Role, type Room, type RosterCandidate } from "../contract.ts";
import { retryLog, retryRooms, roomsStore, useLog, useRoomsLoad, useRoster } from "./data.ts";
import { peopleOf } from "./people.ts";
import { ProposalActions } from "./ProposalCard.tsx";
import { RoomRequests, useRoomRequests } from "./requests.tsx";
import { RoomChat } from "./RoomChat.tsx";
import { AsksNotice, RoomComposer, RoomNotice } from "./RoomComposer.tsx";
import { RoomHeader } from "./RoomHeader.tsx";
import { RoomLog } from "./RoomLog.tsx";
import { memberIds, useMembersInView, useUnreadMembers } from "./unread.ts";

export function RoomView({ params, pane }: { params: Record<string, string>; pane: PaneId }) {
  const id = params.id ?? "";
  const load = useRoomsLoad();
  const room = useItem(roomsStore, id);
  // Looking at the room reads what its members finished (T-56).
  useMembersInView(room ? memberIds(room) : [], pane, useUnreadMembers(room));
  if (!room) {
    if (load.state === "loading") return <ChatSkeleton />;
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>No such room</EmptyTitle>
          <EmptyDescription>
            {load.state === "error" ? load.message : "It was declined or no longer exists."}
          </EmptyDescription>
        </EmptyHeader>
        {load.state === "error" && (
          <EmptyContent>
            <Button variant="outline" size="sm" onClick={retryRooms}>
              Retry
            </Button>
          </EmptyContent>
        )}
      </Empty>
    );
  }
  return <RoomBody key={room.id} room={room} />;
}

function RoomBody({ room }: { room: Room }) {
  const { store, load } = useLog(room.id, room.projectId);
  const [everything, setEverything] = useState(false);
  // "Back to the chat" goes with the log it stands in: the chat takes its focus.
  const [cameBack, setCameBack] = useState(false);
  // The report picked in Results, until the chat shows it.
  const [show, setShow] = useState<number | null>(null);
  const shown = useCallback(() => setShow(null), []);
  const back = () => {
    setCameBack(true);
    setEverything(false);
  };
  return (
    // Live mentions in the log and in Results resolve in the room's project.
    <MentionScopeProvider
      project={room.projectId}
      chat={{ kind: "room", id: room.id }}
      chatName={room.title}
    >
      <div className="flex size-full min-h-0 flex-col">
        <RoomHeader
          room={room}
          store={store}
          loaded={load.state === "ready"}
          everything={everything}
          onEverything={(on) => {
            setCameBack(false);
            setEverything(on);
          }}
          onMessage={(seq) => {
            setCameBack(false);
            setEverything(false);
            setShow(seq);
          }}
        />
        {room.status === "proposed" ? (
          <Proposal room={room} />
        ) : (
          <>
            {load.state === "error" ? (
              <LoadFailed room={room} message={load.message} />
            ) : load.state === "loading" ? (
              <ChatSkeleton />
            ) : everything ? (
              <RoomLog store={store} room={room} onBack={back} />
            ) : (
              <RoomChat store={store} room={room} focus={cameBack} show={show} onShown={shown} />
            )}
            {room.status !== "closed" && (
              <div className="mx-auto flex w-full max-w-content shrink-0 flex-col gap-2 px-4 pt-2 pb-4">
                <AsksNotice room={room} onChat={everything ? back : null} />
                <RoomNotice room={room} store={store} />
                <RoomComposer room={room} />
              </div>
            )}
          </>
        )}
      </div>
    </MentionScopeProvider>
  );
}

/** No messages to show; what waits for the person is still theirs to answer. */
function LoadFailed({ room, message }: { room: Room; message: string }) {
  const asks = useRoomRequests(room);
  const who = useMemo(() => peopleOf(room), [room]);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-content flex-col gap-2 p-4">
        <Alert>
          <AlertTitle>The room's messages didn't load</AlertTitle>
          <AlertDescription>{message}</AlertDescription>
          <AlertAction>
            <Button size="sm" variant="outline" onClick={() => retryLog(room.id)}>
              Retry
            </Button>
          </AlertAction>
        </Alert>
        <RoomRequests asks={asks} who={who} />
      </div>
    </div>
  );
}

/** The chat's column while its messages load: a bubble and a few lines. */
function ChatSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading the room"
      className="mx-auto flex min-h-0 w-full max-w-content flex-1 flex-col gap-4 overflow-hidden p-4"
    >
      <Skeleton className="h-10 w-2/3 self-end rounded-xl" />
      <Skeleton className="h-4 w-1/2" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-4/5" />
    </div>
  );
}

// ---- Proposal -----------------------------------------------------------------

function Proposal({ room }: { room: Room }) {
  const { roles, candidates, error: rosterError, retry: retryRoster } = useRoster(room.projectId);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
      <p className="text-sm">
        {room.proposedBy === "agent" ? "The lead proposed" : "You proposed"} this room before rooms
        started at once. Nothing runs until you start it: then it gets a lead of its own, and each
        member starts as its own session in this project, in your start mode (Settings →
        Permissions).
      </p>
      <ul className="flex flex-col gap-2">
        {room.members.map((m) => {
          const role = roles?.find((r) => r.name === m.role);
          return (
            <li key={m.name} className="rounded-md border border-border p-3">
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="font-medium">{m.name}</span>
                <span className="text-xs text-muted-foreground">
                  {m.name === LEAD ? "a lead session of this room's own" : m.role}
                </span>
              </div>
              {m.candidate ? (
                <CandidateDetails
                  member={m}
                  projectId={room.projectId}
                  candidate={candidates.find((c) => c.id === m.candidate!.id)}
                  loading={roles === undefined && !rosterError}
                />
              ) : (
                m.name !== LEAD && (
                  <RoleDetails
                    role={role}
                    loading={roles === undefined && !rosterError}
                    missing={roles !== undefined && !role}
                  />
                )
              )}
            </li>
          );
        })}
      </ul>
      {rosterError && (
        <p className="text-sm text-status-danger">
          The roles didn't load: {rosterError}{" "}
          <Button variant="link" size="xs" className="px-0" onClick={retryRoster}>
            Retry
          </Button>
        </p>
      )}
      <ProposalActions room={room} />
    </div>
  );
}

/** A member that is a waiting candidate (hiring): hired when the person OKs the room. */
function CandidateDetails(props: {
  member: Member;
  projectId: string;
  candidate: RosterCandidate | undefined;
  loading: boolean;
}) {
  const { member, candidate } = props;
  if (props.loading) return <Skeleton className="mt-2 h-4 w-2/3" />;
  const review = () => openView({ kind: "hiring", params: { id: member.candidate!.id } }, "right");
  // Hiring's `recruiter` view: the recruiter's chat about this candidate (T-54).
  const chat = () =>
    openView(
      { kind: "recruiter", params: { candidate: member.candidate!.id, project: props.projectId } },
      "right",
    );
  const changed = candidate && candidate.revision !== member.candidate!.revision;
  return (
    <div className="mt-1 flex flex-col gap-1 text-sm">
      <p>
        <Badge
          variant="outline"
          className="border-transparent bg-status-waiting-soft text-status-waiting"
        >
          Candidate
        </Badge>{" "}
        Hired as {member.role} when you OK the room.
      </p>
      {candidate?.description && <p>{candidate.description}</p>}
      {candidate && candidate.asks.length > 0 && (
        <p className="text-xs text-status-warning">Asks for: {candidate.asks.join(", ")}</p>
      )}
      {!candidate && (
        <p className="text-xs text-muted-foreground">
          No longer waiting: hired, it joins as that role; declined, the OK is refused.
        </p>
      )}
      {changed && (
        <p className="text-xs text-status-danger">
          It changed since the proposal, so the OK will be refused. Hire it in Hirings first (it
          then joins as that role), or ask for a new proposal.
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <Button variant="link" size="xs" className="px-0" onClick={review}>
          Review in Hirings
        </Button>
        {candidate && (
          <Button variant="link" size="xs" className="px-0" onClick={chat}>
            Chat with recruiter
          </Button>
        )}
      </div>
    </div>
  );
}

function RoleDetails(props: { role: Role | undefined; loading: boolean; missing: boolean }) {
  const { role } = props;
  if (props.loading) return <Skeleton className="mt-2 h-4 w-2/3" />;
  if (props.missing || !role) {
    return (
      <p className="mt-1 text-sm text-status-danger">This role is no longer in the library.</p>
    );
  }
  const facts = [
    `prompt: ${role.systemPrompt === "replace" ? "replaces Claude Code's" : "added to Claude Code's"}`,
    `tools: ${role.tools ? role.tools.join(", ") : "all"}`,
    `model: ${role.model ?? "your default"}`,
    ...(role.effort ? [`effort: ${role.effort}`] : []),
  ];
  return (
    <div className="mt-1 flex flex-col gap-1 text-sm">
      {role.description && <p>{role.description}</p>}
      <p className="text-xs text-muted-foreground">{facts.join(" · ")}</p>
      {role.ignored.length > 0 && (
        <p className="text-xs text-muted-foreground">Ignored in rooms: {role.ignored.join(", ")}</p>
      )}
      {role.problems.length > 0 && (
        <p className="text-xs text-status-danger">{role.problems.join("; ")}</p>
      )}
    </div>
  );
}
