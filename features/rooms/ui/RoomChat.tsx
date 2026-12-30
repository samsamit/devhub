// The room as one chat with its lead (docs/specs/room-one-chat.md 5.2): the
// goal, the person's messages as bubbles, the lead's and main lead's to them
// and a member's answer in full, and every run of crew talk as one line that
// unfolds, as tool calls do in a session. While someone works the last line
// says who and at what. One centred column, one scroller, virtualized.

import { splitContext, useItemState, type ItemStore } from "@dev-hub/core/client";
import {
  Badge,
  Bubble,
  BubbleContent,
  Button,
  Markdown,
  Message as ChatMessage,
  MessageContent,
  SentContext,
  TraceDescription,
  TraceLine,
  TraceTitle,
  cn,
} from "@dev-hub/core/ui";
import { ChevronRightIcon, ClockIcon, UsersIcon } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ALL, LEAD, USER, type Message, type Room } from "../contract.ts";
import { summaryLine } from "../summary.ts";
import { chatRows, crewTitle, shownRows, type ShownRow } from "./chat-rows.ts";
import { LogJumps, useLogScroll, type ScrollRow } from "./log-scroll.tsx";
import {
  Attached,
  ChangeLine,
  dateTime,
  Folded,
  PersonAvatar,
  time,
  Verdict,
} from "./MessageCard.tsx";
import { peopleOf, type Person } from "./people.ts";
import { RoomRequests, useRoomRequests } from "./requests.tsx";
import { marksOf } from "./thread.ts";
import { useAtWork, useWorking } from "./working.ts";

type Row =
  | ShownRow
  | { kind: "goal" }
  /** Someone works, with no crew line at the end to say so on. */
  | { kind: "working" }
  | { kind: "empty" };
type CrewRow = Extract<ShownRow, { kind: "crew" }>;

const GOAL_KEY = "goal";
const keyOf = (row: Row): string | number =>
  row.kind === "message" || row.kind === "crewMessage"
    ? row.message.seq
    : row.kind === "crew"
      ? `crew:${row.key}`
      : row.kind;

export function RoomChat(props: {
  store: ItemStore<Message>;
  room: Room;
  /** Take focus as it opens: the button that brought it back is gone. */
  focus?: boolean;
  /** A message to show (its seq): opened, its crew line too, at the log's top. */
  show?: number | null;
  /** It shows now. */
  onShown?: () => void;
}) {
  const { store, room } = props;
  const { ids, items } = useItemState(store);
  // Rebuilt when the crew changes, not on every room update (its loop guard count).
  const crew = room.members.map((m) => `${m.name}:${m.role}`).join(",");
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- keyed on the crew, not the room
  const who = useMemo(() => peopleOf(room), [crew]);
  const working = useWorking(room);
  // Which crew lines the person opened (by a seq of theirs), and which long texts.
  const [openRuns, setOpenRuns] = useState<ReadonlySet<number>>(new Set());
  const [expanded, setExpanded] = useState<ReadonlySet<string | number>>(new Set());

  const messages = useMemo(() => ids.flatMap((id) => items.get(id) ?? []), [ids, items]);
  const chat = useMemo(() => chatRows(messages), [messages]);
  const rows = useMemo((): Row[] => {
    const log = shownRows(chat, openRuns);
    const tail: Row[] =
      log.length === 0 && !working
        ? [{ kind: "empty" }]
        : working && chat.at(-1)?.kind !== "crew"
          ? [{ kind: "working" }]
          : [];
    return [{ kind: "goal" }, ...log, ...tail];
  }, [chat, openRuns, working]);
  const lastRun = chat.at(-1);
  const busyRun = working && lastRun?.kind === "crew" ? lastRun.key : null;

  const scrollRows = useMemo(
    () =>
      rows.map((row): ScrollRow => {
        const full = row.kind === "message" ? row.message : null;
        return {
          key: keyOf(row),
          seq: full?.seq ?? null,
          forYou: full?.to === USER,
        };
      }),
    [rows],
  );
  const { viewport, foot, virtualizer, totalSize, hold, reveal, isNew, jumps } = useLogScroll({
    roomId: room.id,
    rows: scrollRows,
    // The crew's lines sum the rest up: at the end, all of it counts as seen.
    latest: messages.at(-1)?.seq ?? 0,
    lastOwn: messages.findLast((m) => m.from === USER)?.seq ?? 0,
    estimate: 72,
    startAtTop: true,
  });

  const asks = useRoomRequests(room);
  const takesFocus = useRef(props.focus === true);
  useEffect(() => {
    if (takesFocus.current) viewport.current?.focus();
  }, [viewport]);

  const { show = null, onShown } = props;
  useEffect(() => {
    if (show === null) return;
    const index = scrollRows.findIndex((row) => row.key === show);
    // First its crew line and its text open; then, with a row of its own, it comes into view.
    if (index < 0 || !expanded.has(show)) {
      setOpenRuns((now) => (now.has(show) ? now : new Set(now).add(show)));
      setExpanded((now) => (now.has(show) ? now : new Set(now).add(show)));
      return;
    }
    reveal(index);
    let tries = 0;
    const land = () => {
      const row = viewport.current?.querySelector<HTMLElement>(`[data-index="${index}"]`);
      // The line that says who wrote to whom, when the message has one.
      const line = row?.querySelector<HTMLElement>("button[aria-expanded]") ?? row;
      if (line) line.focus({ preventScroll: true });
      // The rows there are drawn once the scroll has moved.
      else if (tries++ < 20) requestAnimationFrame(land);
    };
    // The virtualizer draws the rows there anew once it has scrolled.
    requestAnimationFrame(() => requestAnimationFrame(land));
    onShown?.();
  }, [show, scrollRows, expanded, reveal, viewport, onShown]);

  const toggleText = useCallback(
    (key: string | number) => {
      hold();
      setExpanded((now) => {
        const next = new Set(now);
        if (!next.delete(key)) next.add(key);
        return next;
      });
    },
    [hold],
  );
  const toggleRun = useCallback(
    (row: CrewRow) => {
      hold();
      setOpenRuns((now) => {
        const next = new Set(now);
        if (row.open) for (const msg of row.messages) next.delete(msg.seq);
        else next.add(row.key);
        return next;
      });
    },
    [hold],
  );

  const draw = (row: Row): ReactNode => {
    switch (row.kind) {
      case "goal":
        return (
          <Goal
            text={room.goal}
            expanded={expanded.has(GOAL_KEY)}
            onToggle={() => toggleText(GOAL_KEY)}
          />
        );
      case "message":
        return (
          <FullMessage
            message={row.message}
            who={who}
            answersYou={row.answersYou}
            isNew={isNew(row.message.seq)}
            expanded={expanded.has(row.message.seq)}
            onToggle={toggleText}
          />
        );
      case "crew":
        return (
          <CrewLine
            row={row}
            who={who}
            room={busyRun === row.key ? room : null}
            onToggle={toggleRun}
          />
        );
      case "crewMessage":
        return (
          <CrewMessage
            message={row.message}
            who={who}
            expanded={expanded.has(row.message.seq)}
            onToggle={toggleText}
          />
        );
      case "working":
        return (
          <TraceLine status="running">
            <UsersIcon aria-hidden className="size-4 shrink-0" />
            <WorkTitle room={room} starting={messages.length === 0} />
          </TraceLine>
        );
      case "empty":
        return (
          <p className="text-sm text-muted-foreground">
            No messages yet.{room.status === "closed" ? "" : " Write to the lead below."}
          </p>
        );
    }
  };

  return (
    <div className="@container/chat relative flex min-h-0 flex-1 flex-col">
      <div
        ref={viewport}
        role="log"
        aria-label="Room chat"
        aria-live="off"
        tabIndex={0}
        className="min-h-0 flex-1 overflow-y-auto [overflow-anchor:none] overscroll-contain outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <div className="relative mx-auto w-full max-w-content" style={{ height: totalSize }}>
          {virtualizer.getVirtualItems().map((item) => {
            const row = rows[item.index];
            if (!row) return null;
            return (
              <div
                key={item.key}
                data-index={item.index}
                ref={virtualizer.measureElement}
                tabIndex={-1}
                className={cn(
                  "absolute inset-x-0 top-0 rounded-lg px-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset",
                  row.kind === "crewMessage" ? "py-0" : "py-2",
                )}
                style={{ transform: `translateY(${item.start}px)` }}
              >
                {draw(row)}
              </div>
            );
          })}
        </div>
        {/* Outside the virtualized rows: an answer half typed stays while the person scrolls.
            `relative` keeps the cards' sr-only labels inside the scroller. */}
        <div ref={foot} data-log-foot className="relative mx-auto w-full max-w-content px-4">
          <RoomRequests asks={asks} who={who} log={viewport} />
        </div>
      </div>
      <LogJumps
        {...jumps}
        asking={asks.length}
        onJump={() => {
          jumps.onJump();
          // The button goes with the jump: the request it led to takes the focus.
          const first = foot.current?.querySelector<HTMLElement>("[data-ask]");
          (first ?? viewport.current)?.focus({ preventScroll: true });
        }}
      />
    </div>
  );
}

/** What the room is for, as the chat's first bubble. */
function Goal(props: { text: string; expanded: boolean; onToggle: () => void }) {
  const fold = { expanded: props.expanded, onToggle: props.onToggle };
  return (
    <ChatMessage align="end" role="article" aria-label="Goal">
      <MessageContent className="items-end gap-1">
        <span className="text-xs text-muted-foreground">Goal</span>
        <Bubble variant="secondary" align="end">
          <BubbleContent className="flex flex-col gap-1">
            <Folded text={props.text} summary={false} {...fold}>
              <Markdown text={props.text} />
            </Folded>
          </BubbleContent>
        </Bubble>
      </MessageContent>
    </ChatMessage>
  );
}

const New = () => (
  <Badge className="border-transparent bg-status-info-soft text-status-info">New</Badge>
);
const NotDelivered = () => (
  <Badge className="border-transparent bg-status-danger-soft text-status-danger">
    Not delivered
  </Badge>
);
const FullMessage = memo(function FullMessage(props: {
  message: Message;
  who: (name: string) => Person;
  answersYou: boolean;
  isNew: boolean;
  expanded: boolean;
  onToggle: (key: number) => void;
}) {
  const { message, who } = props;
  const from = who(message.from);
  const to = who(message.to);
  const label = `${from.label} to ${to.label}`;
  const toggle = () => props.onToggle(message.seq);
  if (from.kind === "user") {
    return <Yours {...props} label={label} onToggle={toggle} />;
  }
  return (
    <ChatMessage role="article" aria-label={label} className="flex-col gap-1">
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <PersonAvatar person={from} size="sm" />
        <span className="text-sm font-medium text-foreground">{from.label}</span>
        {message.to !== USER && <span>to {to.label}</span>}
        <span title={dateTime(message.createdAt)}>{time(message.createdAt)}</span>
        {/* Agents name messages by their number. */}
        <span>#{message.seq}</span>
        {props.answersYou && <span>· answers you</span>}
        {props.isNew && <New />}
        {marksOf(message).failed && <NotDelivered />}
      </header>
      <div className="flex min-w-0 flex-col gap-1">
        {message.to === USER ? (
          // Theirs to read: whole, however long (T-94).
          <div className="min-w-0 [&_p]:whitespace-pre-wrap">
            <Markdown text={message.text} />
          </div>
        ) : (
          <Folded text={message.text} expanded={props.expanded} onToggle={toggle}>
            <Markdown text={message.text} />
          </Folded>
        )}
      </div>
    </ChatMessage>
  );
});

/** The person's own message: a bubble, with `@name` when it went to one member or everyone. */
function Yours(props: {
  message: Message;
  who: (name: string) => Person;
  label: string;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { message, who } = props;
  const sent = useMemo(() => splitContext(message.text), [message.text]);
  const named = (state: string) =>
    Object.entries(message.recipients)
      .filter(([, d]) => d === state)
      .map(([name]) => who(name).label)
      .join(", ");
  const waiting = named("waiting");
  const lost = named("not delivered");
  const to = message.to !== LEAD && (
    <span className="font-medium text-status-info">
      @{message.to === ALL ? "everyone" : message.to}{" "}
    </span>
  );
  return (
    <ChatMessage align="end" role="article" aria-label={props.label}>
      <MessageContent className="items-end gap-1">
        {sent.text ? (
          <Bubble variant="secondary" align="end">
            <BubbleContent className="flex flex-col gap-1 whitespace-pre-wrap">
              <Folded text={sent.text} expanded={props.expanded} onToggle={props.onToggle}>
                {to}
                {sent.text}
              </Folded>
            </BubbleContent>
          </Bubble>
        ) : (
          to && <span className="text-sm">{to}</span>
        )}
        <Attached message={message} align="end" />
        <SentContext items={sent.items} block={sent.block} className="items-end justify-end" />
        <span className="text-xs text-muted-foreground" title={dateTime(message.createdAt)}>
          {time(message.createdAt)} · #{message.seq}
        </span>
        {waiting && (
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <ClockIcon aria-hidden className="size-3" />
            Waiting to reach {waiting}
          </span>
        )}
        {lost && <span className="text-xs text-status-danger">Not delivered to {lost}</span>}
      </MessageContent>
    </ChatMessage>
  );
}

/** Who works and at what; alone it wakes on each of their tool calls. */
function WorkTitle({ room, starting = false }: { room: Room; starting?: boolean }) {
  const work = useAtWork(room);
  if (!work) return null;
  const at = work.line ? ` · ${work.line}` : "";
  const text =
    work.name !== LEAD
      ? `Crew at work: ${work.name}${at}`
      : starting
        ? `The lead is starting${at}`
        : `Lead at work${at}`;
  return <TraceTitle title={text}>{text}</TraceTitle>;
}

/** A run of crew talk: who wrote and how many messages, its last verdict, a failed delivery. */
const CrewLine = memo(function CrewLine(props: {
  row: CrewRow;
  who: (name: string) => Person;
  /** The room, when this run is the last and someone works. */
  room: Room | null;
  onToggle: (row: CrewRow) => void;
}) {
  const { row, who } = props;
  const { title, count } = crewTitle(row.messages, (name) => who(name).label);
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-expanded={row.open}
      className="-ms-2 h-auto max-w-full min-w-0 justify-start px-2 py-0.5 font-normal"
      onClick={() => props.onToggle(row)}
    >
      <TraceLine status={props.room ? "running" : undefined}>
        <UsersIcon aria-hidden className="size-4 shrink-0" />
        {props.room ? (
          <WorkTitle room={props.room} />
        ) : (
          <TraceTitle title={title}>{title}</TraceTitle>
        )}
        {count && (
          // In a narrow pane what the crew does now says more than how much it said.
          <TraceDescription
            className={cn("text-muted-foreground", props.room && "hidden @md/chat:inline")}
          >
            {count}
          </TraceDescription>
        )}
        {row.verdict && <Verdict verdict={row.verdict} />}
        {row.failed && <NotDelivered />}
        <ChevronRightIcon
          aria-hidden
          className={cn("size-4 shrink-0 transition-transform", row.open && "rotate-90")}
        />
      </TraceLine>
    </Button>
  );
});

/** One message of an opened run: a line with who wrote to whom, which opens to its text. */
const CrewMessage = memo(function CrewMessage(props: {
  message: Message;
  who: (name: string) => Person;
  expanded: boolean;
  onToggle: (key: number) => void;
}) {
  const { message, who, expanded } = props;
  const from = who(message.from);
  const to = who(message.to).label;
  const marks = marksOf(message);
  return (
    <div className="ms-2 border-l border-border ps-3">
      {message.change ? (
        <ChangeLine message={message} who={who} isNew={false} />
      ) : (
        <>
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={expanded}
            className="h-auto max-w-full min-w-0 flex-wrap justify-start gap-x-2 gap-y-0.5 px-2 py-1 font-normal @md/chat:flex-nowrap"
            title={dateTime(message.createdAt)}
            onClick={() => props.onToggle(message.seq)}
          >
            <PersonAvatar person={from} size="sm" />
            <span className="max-w-full min-w-0 truncate text-muted-foreground @md/chat:shrink-0">
              {from.label} <span aria-hidden>→</span>
              <span className="sr-only">to</span> {to}
            </span>
            {/* In a narrow pane the summary has a line of its own, under who and the marks. */}
            <span className="order-last w-full min-w-0 truncate text-start @md/chat:order-none @md/chat:w-auto">
              {summaryLine(message.text)}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">#{message.seq}</span>
            {marks.verdict && <Verdict verdict={marks.verdict} />}
            {marks.blocker && marks.verdict !== "ready" && (
              <Badge className="border-transparent bg-status-warning-soft text-status-warning">
                Blocker
              </Badge>
            )}
            {marks.failed && <NotDelivered />}
          </Button>
          {expanded && (
            <div className="min-w-0 px-2 pt-1 pb-3 [&_p]:whitespace-pre-wrap">
              <Markdown text={message.text} />
            </div>
          )}
        </>
      )}
    </div>
  );
});
