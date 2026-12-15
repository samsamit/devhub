// Show everything (docs/specs/room-one-chat.md 5.1; room-view.md 2, 3, 5): a
// room's whole log, for tracing who said what to whom. Threads or the
// timeline, filtered by member or "to lead"; verdicts, blockers and failed
// deliveries marked, a "New" mark on what the person hadn't seen. The room's
// chat (RoomChat.tsx) is what they read otherwise. Virtualized; each row
// subscribes to its own message (D13).

import { useItem, useItemState, type ItemStore } from "@dev-hub/core/client";
import {
  Badge,
  Button,
  NativeSelect,
  NativeSelectOption,
  ToggleGroup,
  ToggleGroupItem,
  cn,
} from "@dev-hub/core/ui";
import { ArrowLeftIcon } from "lucide-react";
import { memo, useCallback, useMemo, useState } from "react";
import { LEAD, USER, type Message, type Room } from "../contract.ts";
import { LogJumps, useLogScroll } from "./log-scroll.tsx";
import { ChangeLine, MessageCard } from "./MessageCard.tsx";
import { peopleOf, type Person } from "./people.ts";
import { marksOf, matches, threadRows, type Filter, type Layout } from "./thread.ts";

const LAYOUT_KEY = "dev-hub.rooms.layout";
/** What the log shows, per room: everything unless the person chose otherwise. */
const showKey = (roomId: string) => `dev-hub.rooms.show.${roomId}`;

const filterValue = (f: Filter) =>
  f.kind === "everyone" ? f.kind : f.kind === "to" ? `to:${f.name}` : `member:${f.name}`;
/** The filter a stored or chosen value names; everything when it names no one the room has. */
function filterFrom(value: string | null, room: Pick<Room, "members">): Filter {
  const has = (name: string) => room.members.some((m) => m.name === name);
  if (value === `to:${LEAD}` && has(LEAD)) return { kind: "to", name: LEAD };
  if (value?.startsWith("member:") && has(value.slice(7))) {
    return { kind: "member", name: value.slice(7) };
  }
  return { kind: "everyone" };
}

export function RoomLog(props: { store: ItemStore<Message>; room: Room; onBack: () => void }) {
  const { store, room } = props;
  const { ids, items } = useItemState(store);
  // Rebuilt when the crew changes, not on every room update (its loop guard count).
  const crew = room.members.map((m) => `${m.name}:${m.role}`).join(",");
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- keyed on the crew, not the room
  const who = useMemo(() => peopleOf(room), [crew]);
  const [layout, setLayout] = useState<Layout>(() =>
    localStorage.getItem(LAYOUT_KEY) === "timeline" ? "timeline" : "threads",
  );
  const [filter, setFilterState] = useState<Filter>(() =>
    filterFrom(localStorage.getItem(showKey(room.id)), room),
  );
  const setFilter = (next: Filter) => {
    setFilterState(next);
    localStorage.setItem(showKey(room.id), filterValue(next));
  };

  const messages = useMemo(() => ids.flatMap((id) => items.get(id) ?? []), [ids, items]);
  const bySeq = useMemo(() => new Map(messages.map((m) => [m.seq, m])), [messages]);
  const everyone = filter.kind === "everyone";
  const rows = useMemo(
    () => threadRows(messages, layout, everyone ? undefined : (m) => matches(m, filter)),
    [messages, layout, filter, everyone],
  );
  const scrollRows = useMemo(
    () =>
      rows.map(({ seq }) => {
        const msg = bySeq.get(seq);
        // A crew change is stored as to the person, but is no message to them.
        const forYou = msg?.to === USER && !msg.change;
        return { key: seq, seq, forYou };
      }),
    [rows, bySeq],
  );
  const { viewport, virtualizer, totalSize, hold, isNew, jumps } = useLogScroll({
    roomId: room.id,
    rows: scrollRows,
    // With a filter on, the messages it hides stay unseen.
    latest: everyone ? (messages.at(-1)?.seq ?? 0) : 0,
    lastOwn: messages.findLast((m) => m.from === USER)?.seq ?? 0,
    estimate: 96,
  });

  // Which long messages the person opened, kept while the view is (rows come and go).
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const toggle = useCallback(
    (id: string) => {
      hold();
      setExpanded((now) => {
        const next = new Set(now);
        if (!next.delete(id)) next.add(id);
        return next;
      });
    },
    [hold],
  );

  const members = room.members.filter((m) => m.name !== LEAD);
  const hasLead = room.members.some((m) => m.name === LEAD);
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-1.5">
        <Button variant="ghost" size="sm" className="-ms-2" onClick={props.onBack}>
          <ArrowLeftIcon data-icon="inline-start" />
          Back to the chat
        </Button>
        <label htmlFor={`room-filter-${room.id}`} className="text-xs text-muted-foreground">
          Show
        </label>
        <NativeSelect
          id={`room-filter-${room.id}`}
          size="sm"
          value={filterValue(filter)}
          onChange={(e) => setFilter(filterFrom(e.target.value, room))}
        >
          <NativeSelectOption value="everyone">Everything</NativeSelectOption>
          {hasLead && <NativeSelectOption value={`to:${LEAD}`}>To the lead</NativeSelectOption>}
          {hasLead && <NativeSelectOption value={`member:${LEAD}`}>lead</NativeSelectOption>}
          {members.map((m) => (
            <NativeSelectOption key={m.name} value={`member:${m.name}`}>
              {m.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <ToggleGroup
          type="single"
          size="sm"
          variant="outline"
          value={layout}
          onValueChange={(v) => {
            if (!v) return;
            setLayout(v as Layout);
            localStorage.setItem(LAYOUT_KEY, v);
          }}
          aria-label="Log layout"
        >
          <ToggleGroupItem value="threads">Threads</ToggleGroupItem>
          <ToggleGroupItem value="timeline">Timeline</ToggleGroupItem>
        </ToggleGroup>
        {!everyone && (
          <span aria-live="polite" className="text-xs text-muted-foreground">
            {rows.length} of {messages.length}
          </span>
        )}
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={viewport}
          role="log"
          aria-label="Everything said in the room"
          tabIndex={0}
          className="min-h-0 flex-1 overflow-y-auto px-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {messages.length === 0 ? (
            <p className="py-4 text-sm text-muted-foreground">No messages yet.</p>
          ) : rows.length === 0 ? (
            <p className="py-4 text-sm text-muted-foreground">
              No messages match.{" "}
              <Button
                variant="link"
                size="xs"
                className="px-0"
                onClick={() => setFilter({ kind: "everyone" })}
              >
                Show everyone's
              </Button>
            </p>
          ) : (
            <div className="relative mx-auto w-full max-w-content" style={{ height: totalSize }}>
              {virtualizer.getVirtualItems().map((row) => {
                const { seq, depth } = rows[row.index]!;
                const id = bySeq.get(seq)?.id;
                if (!id) return null;
                return (
                  <div
                    key={row.key}
                    data-index={row.index}
                    ref={virtualizer.measureElement}
                    className={cn(
                      "absolute inset-x-0 top-0 py-1",
                      depth === 1 && "ms-6 border-l border-border ps-3",
                    )}
                    style={{ transform: `translateY(${row.start}px)` }}
                  >
                    <MessageRow
                      store={store}
                      id={id}
                      who={who}
                      isNew={isNew(seq)}
                      expanded={expanded.has(id)}
                      onToggle={toggle}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>
        {rows.length > 0 && <LogJumps {...jumps} />}
      </div>
    </div>
  );
}

const MessageRow = memo(function MessageRow(props: {
  store: ItemStore<Message>;
  id: string;
  who: (name: string) => Person;
  isNew: boolean;
  expanded: boolean;
  onToggle: (id: string) => void;
}) {
  const message = useItem(props.store, props.id);
  const marks = useMemo(() => message && marksOf(message), [message]);
  if (!message || !marks) return null;
  if (message.change) return <ChangeLine message={message} who={props.who} isNew={props.isNew} />;
  return (
    <MessageCard
      message={message}
      who={props.who}
      expanded={props.expanded}
      onToggle={() => props.onToggle(props.id)}
      highlight={marks.to !== null}
      marks={
        <>
          {props.isNew && (
            <Badge className="border-transparent bg-status-info-soft text-status-info">New</Badge>
          )}
          {marks.to === USER && (
            <Badge className="border-transparent bg-status-waiting-soft text-status-waiting">
              For you
            </Badge>
          )}
          {marks.to === LEAD && (
            <Badge variant="outline" className="border-transparent bg-muted text-foreground">
              For the lead
            </Badge>
          )}
          {marks.verdict === "ready" && (
            <Badge className="border-transparent bg-status-success-soft text-status-success">
              Verdict: ready
            </Badge>
          )}
          {marks.verdict === "not ready" && (
            <Badge className="border-transparent bg-status-danger-soft text-status-danger">
              Verdict: not ready
            </Badge>
          )}
          {marks.failed && (
            <Badge className="border-transparent bg-status-danger-soft text-status-danger">
              Not delivered
            </Badge>
          )}
          {marks.blocker && (
            <Badge className="border-transparent bg-status-warning-soft text-status-warning">
              Blocker
            </Badge>
          )}
        </>
      }
    />
  );
});
