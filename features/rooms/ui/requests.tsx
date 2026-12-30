// What waits for the person in a room, at the end of its chat
// (docs/specs/room-one-chat.md 5.4): the lead's questions as the lead's, and
// permissions, each with who needs it above its card. The cards and their
// answers are the sessions feature's own (core's `requests`).

import { useItemRequests, type ItemRequests, type RequestEntry } from "@dev-hub/core/client";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import type { Room } from "../contract.ts";
import { PersonAvatar } from "./MessageCard.tsx";
import type { Person } from "./people.ts";

/** One request of a room: whose session it waits on. */
export type RoomAsk = RequestEntry & { member: string; sessionId: string };
type Asks = readonly RoomAsk[];

const none: Asks = [];

/** Every session of the room's requests, of those who left too, the longest waiting first. */
export function roomAsks(room: Room, read: ItemRequests["read"]): Asks {
  if (room.status === "closed" || room.status === "proposed") return none;
  return room.members
    .flatMap((m) =>
      m.sessionId
        ? read(m.sessionId).map((r) => ({ ...r, member: m.name, sessionId: m.sessionId! }))
        : [],
    )
    .toSorted((a, b) => a.since.localeCompare(b.since));
}

const WANTS = { answer: "asks you", permission: "needs a permission" } as const;
const askOf = (ask: RoomAsk, who: (name: string) => Person) =>
  `${who(ask.member).label} ${WANTS[ask.wants]}`;
const waiting = (n: number) => `${n} ${n === 1 ? "waits" : "wait"} for you`;
/** How long clicks rest once a card left (a double click's second one). */
const QUIET_MS = 500;

const nothing = () => () => {};

/** The room's requests now; wakes its view only when one comes or goes. */
export function useRoomRequests(room: Room): Asks {
  const requests = useItemRequests("session");
  const last = useRef<Asks>(none);
  const snapshot = useCallback(() => {
    const now = requests ? roomAsks(room, requests.read) : none;
    const had = last.current;
    const same = had.length === now.length && had.every((r, i) => r.key === now[i]!.key);
    return same ? had : (last.current = now);
  }, [requests, room]);
  return useSyncExternalStore(requests?.subscribe ?? nothing, snapshot, snapshot);
}

export function RoomRequests(props: {
  asks: Asks;
  who: (name: string) => Person;
  /** The chat's log: it takes the focus once nothing is left to answer. */
  log?: RefObject<HTMLElement | null>;
}) {
  const { asks, who, log } = props;
  const Request = useItemRequests("session")?.Request;
  const list = useRef<HTMLElement>(null);
  const [said, setSaid] = useState("");
  // Once a card leaves, what stood beside it may slide under the pointer: the second
  // click of a double click must not answer that one too.
  const quietUntil = useRef(0);
  const had = useRef<Asks>(none);
  useLayoutEffect(() => {
    const before = had.current;
    had.current = asks;
    const came = asks.findLast((r) => !before.some((b) => b.key === r.key));
    const left = before.some((b) => !asks.some((r) => r.key === b.key));
    if (left) quietUntil.current = Date.now() + QUIET_MS;
    if (came) setSaid(`${askOf(came, who)}. ${waiting(asks.length)}.`);
    else if (left) setSaid(`Answered. ${asks.length > 0 ? `${waiting(asks.length)}.` : ""}`);
  }, [asks, who]);
  // An answered card takes the focus with it: the next one gets it, or the log.
  const held = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (held.current === null || asks.some((r) => r.key === held.current)) return;
    held.current = null;
    const now = document.activeElement;
    if (now && now !== document.body) return;
    const next = list.current?.querySelector<HTMLElement>("[data-ask]") ?? log?.current;
    next?.focus({ preventScroll: next === log?.current });
  }, [asks, log]);
  const status = (
    <p role="status" className="sr-only">
      {said}
    </p>
  );
  if (asks.length === 0 || !Request) return status;
  return (
    <section
      ref={list}
      aria-label="Waiting for you"
      className="flex flex-col gap-4 pt-2 pb-4"
      onClickCapture={(e) => {
        // A keyboard's click (detail 0) lands where the focus is, so it is meant.
        if (e.detail > 0 && Date.now() < quietUntil.current) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      {status}
      {/* For one too: a line that came with the second would push the first down. */}
      <p className="text-sm font-medium text-status-waiting">{waiting(asks.length)}</p>
      {asks.map((ask) => {
        const { member, key } = ask;
        const person = who(member);
        return (
          <div
            key={key}
            data-ask
            role="group"
            aria-label={askOf(ask, who)}
            tabIndex={-1}
            className="flex min-w-0 flex-col gap-1 rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            onFocus={() => (held.current = key)}
            onBlur={(e) => {
              if (e.relatedTarget && e.currentTarget.contains(e.relatedTarget)) return;
              // The person left it, unless its answer took the button away from them.
              const from = e.target;
              queueMicrotask(() => {
                if (from.isConnected && !from.matches(":disabled")) held.current = null;
              });
            }}
          >
            <Request
              id={ask.sessionId}
              request={key}
              heading={
                <>
                  <PersonAvatar person={person} size="sm" />
                  <span className="text-sm font-medium text-foreground">{person.label}</span>
                  <span>{WANTS[ask.wants]}</span>
                </>
              }
            />
          </div>
        );
      })}
    </section>
  );
}
