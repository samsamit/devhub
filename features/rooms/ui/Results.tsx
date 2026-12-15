// Results in the room's header (docs/specs/room-one-chat.md 5.1): the members'
// titled reports and the pages linked in the log, newest first. A report
// brings the chat to its message; a page opens on the right.

import {
  focusPane,
  Mention,
  useItemState,
  useMentionKinds,
  type ItemStore,
  type PaneId,
} from "@dev-hub/core/client";
import { Button, Popover, PopoverContent, PopoverTrigger } from "@dev-hub/core/ui";
import { FileCheckIcon } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { Message, Room } from "../contract.ts";
import { ago } from "./members.ts";
import { PersonAvatar, Verdict } from "./MessageCard.tsx";
import { peopleOf } from "./people.ts";
import { resultsOf, type Result } from "./results.ts";
import { Word } from "./Word.tsx";

export function ResultsButton(props: {
  room: Room;
  store: ItemStore<Message>;
  /** Shows this message in the chat. */
  onReport: (seq: number) => void;
}) {
  const { room, store } = props;
  const { ids, items } = useItemState(store);
  const kinds = useMentionKinds();
  const [open, setOpen] = useState(false);
  // What a click opened has the focus; the button doesn't take it back.
  const went = useRef(false);
  const crew = room.members.map((m) => m.name).join(",");
  const results = useMemo(() => {
    const all = resultsOf(
      ids.flatMap((id) => items.get(id) ?? []),
      room,
    );
    // Without the feature that has the pages there is nothing to open.
    return kinds.some((k) => k.kind === "page") ? all : all.filter((r) => r.kind !== "page");
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- keyed on the crew, not the room
  }, [ids, items, crew, kinds]);
  if (results.length === 0) return null;
  const go = () => {
    went.current = true;
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="shrink-0"
          title="Results: the members' reports and the pages linked here"
        >
          <FileCheckIcon />
          <Word>Results</Word>
          <span className="text-xs text-muted-foreground tabular-nums">{results.length}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={8}
        aria-label="Results"
        className="max-h-(--radix-popover-content-available-height) w-96 max-w-(--radix-popover-content-available-width) overflow-y-auto p-2"
        // The list itself: focus on a page's chip would open its card over the rest.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (e.currentTarget as HTMLElement).focus();
        }}
        onCloseAutoFocus={(e) => {
          if (went.current) e.preventDefault();
          went.current = false;
        }}
      >
        <h3 className="px-2 text-xs font-medium text-muted-foreground">Results</h3>
        <ResultList
          room={room}
          results={results}
          onReport={(seq) => {
            go();
            props.onReport(seq);
          }}
          onPage={(pane) => {
            go();
            // Once the list is gone; on a narrow screen this also brings the pane into view.
            requestAnimationFrame(() => focusPane(pane));
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

function ResultList(props: {
  room: Room;
  results: readonly Result[];
  onReport: (seq: number) => void;
  /** A page opened in this pane. */
  onPage: (pane: PaneId) => void;
}) {
  const who = useMemo(() => peopleOf(props.room), [props.room]);
  return (
    <ul className="flex flex-col gap-0.5">
      {props.results.map((result) => {
        const person = who(result.from);
        const said = `${person.label} · ${ago(result.createdAt)} · #${result.seq}`;
        if (result.kind === "page") {
          return (
            <li key={`page:${result.page}`} className="flex min-w-0 items-center gap-2 px-2 py-1.5">
              <PersonAvatar person={person} size="sm" />
              <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                <span
                  role="presentation"
                  className="flex min-w-0 text-sm"
                  onClick={(e) => {
                    if (!(e.target as Element).closest("button, a")) return;
                    props.onPage(e.altKey ? "center" : "right");
                  }}
                >
                  <Mention kind="page" target={result.page} label={null} />
                </span>
                <span className="text-xs text-muted-foreground">Linked by {said}</span>
              </span>
            </li>
          );
        }
        return (
          <li key={result.seq}>
            <Button
              variant="ghost"
              size="sm"
              className="h-auto w-full min-w-0 justify-start gap-2 px-2 py-1.5 font-normal"
              title={result.title}
              onClick={() => props.onReport(result.seq)}
            >
              <PersonAvatar person={person} size="sm" />
              <span className="flex min-w-0 flex-1 flex-col items-start">
                <span className="w-full truncate text-start">{result.title}</span>
                <span className="text-xs text-muted-foreground">{said}</span>
              </span>
              {result.verdict && <Verdict verdict={result.verdict} />}
            </Button>
          </li>
        );
      })}
    </ul>
  );
}
