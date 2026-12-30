// A room's estimated cost in its header (T-102): its lead's and members'
// costs added up as the session events bring them, removed members included.
// Opened, it reads each one's tokens and cost by kind (sessions.tokenUse) for
// the room's figures and each member's part: its cost, its size at the first
// call and its rewrites after an expired cache.

import { callVerb } from "@dev-hub/core/client";
import {
  Button,
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@dev-hub/core/ui";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { Room } from "../contract.ts";
import {
  costedMembers,
  formatTokens,
  formatUsd,
  KINDS,
  roomTotal,
  totalTokens,
  type MemberUse,
  type TokenUse,
} from "./cost.ts";
import { memberSessions } from "./data.ts";
import { peopleOf } from "./people.ts";

/** The room's cost so far, from the members' sessions as the store holds them. */
function useRoomCost(room: Room): number {
  const read = () =>
    costedMembers(room).reduce(
      (sum, m) => sum + (memberSessions.getState().items.get(m.sessionId)?.cost ?? 0),
      0,
    );
  return useSyncExternalStore(memberSessions.subscribe, read, read);
}

export function RoomCostButton({ room }: { room: Room }) {
  const cost = useRoomCost(room);
  const [open, setOpen] = useState(false);
  if (cost <= 0) return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="shrink-0 tabular-nums"
          aria-label={`Estimated cost ${formatUsd(cost)}: tokens and cost`}
          title="Tokens and estimated cost"
        >
          ~{formatUsd(cost)}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={8}
        className="flex max-h-(--radix-popover-content-available-height) w-96 max-w-(--radix-popover-content-available-width) flex-col gap-3 overflow-y-auto"
      >
        <PopoverHeader>
          <PopoverTitle>Tokens and cost</PopoverTitle>
          <PopoverDescription>
            The lead and every member, removed ones too. Estimates at API list price: on a
            subscription they show proportions, not a bill.
          </PopoverDescription>
        </PopoverHeader>
        {open ? <RoomCostDetails key={room.id} room={room} cost={cost} /> : null}
      </PopoverContent>
    </Popover>
  );
}

type Load = { state: "loading" } | { state: "ready"; members: MemberUse[] };

/** Each member's use, read while open, and again when the room's cost changes. */
function RoomCostDetails({ room, cost }: { room: Room; cost: number }) {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  // The members as one string: a room event that leaves them as they were reads nothing again.
  const who = JSON.stringify(costedMembers(room).map((m) => [m.name, m.sessionId, !!m.removedAt]));
  useEffect(() => {
    let live = true;
    const wanted = JSON.parse(who) as [string, string, boolean][];
    void Promise.all(
      wanted.map(async ([name, id, removed]) => ({
        name,
        removed,
        use: await callVerb<{ use: TokenUse }>("sessions.tokenUse", { id })
          .then((r) => r.use)
          .catch(() => null),
      })),
    ).then((read) => live && setLoad({ state: "ready", members: read }));
    return () => {
      live = false;
    };
  }, [who, cost, attempt]);
  if (load.state === "loading") {
    return (
      <div className="flex flex-col gap-2">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-3/4" />
      </div>
    );
  }
  if (load.members.every((m) => m.use === null)) {
    return (
      <div className="flex flex-col items-start gap-2">
        <p role="alert" className="text-sm text-destructive">
          Couldn't read the members' token use.
        </p>
        <Button size="xs" variant="outline" onClick={() => setAttempt((n) => n + 1)}>
          Try again
        </Button>
      </div>
    );
  }
  return <RoomFigures room={room} members={load.members} />;
}

function RoomFigures({ room, members }: { room: Room; members: MemberUse[] }) {
  const total = roomTotal(members);
  const who = useMemo(() => peopleOf(room), [room]);
  const head = "h-7 text-right";
  const cell = "py-1 text-right tabular-nums";
  const rewrites = total.expiredRewrites;
  return (
    <>
      <Table className="text-xs">
        <TableHeader>
          <TableRow>
            <TableHead className="h-7">Kind</TableHead>
            <TableHead className={head}>Tokens</TableHead>
            <TableHead className={head}>Cost</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {KINDS.map(([kind, label]) => (
            <TableRow key={kind}>
              <TableCell className="py-1">{label}</TableCell>
              <TableCell className={cell}>{formatTokens(total.kinds[kind].tokens)}</TableCell>
              <TableCell className={cell}>{formatUsd(total.kinds[kind].costUsd)}</TableCell>
            </TableRow>
          ))}
          <TableRow className="font-medium">
            <TableCell className="py-1">Total</TableCell>
            <TableCell className={cell}>{formatTokens(totalTokens(total))}</TableCell>
            <TableCell className={cell}>{formatUsd(total.costUsd)}</TableCell>
          </TableRow>
        </TableBody>
      </Table>
      <dl className="flex flex-col gap-1 text-xs">
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">Rewrites after an expired cache</dt>
          <dd className="text-right tabular-nums">
            {rewrites.count === 0
              ? "None"
              : `${rewrites.count} · ${formatTokens(rewrites.tokens)} · ${formatUsd(rewrites.costUsd)}`}
          </dd>
        </div>
      </dl>
      <Table className="text-xs">
        <TableHeader>
          <TableRow>
            <TableHead className="h-7">Member</TableHead>
            <TableHead className={head}>First call</TableHead>
            <TableHead className={head}>Rewrites</TableHead>
            <TableHead className={head}>Cost</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {members.map((m) => (
            <TableRow key={m.name}>
              <TableCell className="max-w-32 truncate py-1" title={who(m.name).label}>
                {who(m.name).label}
                {m.removed ? <span className="text-muted-foreground"> (removed)</span> : null}
              </TableCell>
              {m.use ? (
                <>
                  <TableCell className={cell}>
                    {m.use.firstCallTokens === null ? "–" : formatTokens(m.use.firstCallTokens)}
                  </TableCell>
                  <TableCell className={cell}>{m.use.expiredRewrites.count || "–"}</TableCell>
                  <TableCell className={cell}>{formatUsd(m.use.costUsd)}</TableCell>
                </>
              ) : (
                <TableCell colSpan={3} className="py-1 text-right text-muted-foreground">
                  Couldn't read it
                </TableCell>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <p className="text-xs text-muted-foreground">
        Includes compaction and subagents. First call: a member's size when it started. A rewrite
        writes its whole context to the cache again after it sat idle past the cache's life.
      </p>
    </>
  );
}
