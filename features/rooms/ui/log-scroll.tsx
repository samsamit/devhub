// How a room's log scrolls, for the chat and for Show everything alike
// (docs/specs/room-one-chat.md 5.2): virtualized, it opens at its end or at
// the first unread message for the person, follows the end until the person
// scrolls up, counts what they saw, and jumps to the latest and to the next
// message for them.

import { Button } from "@dev-hub/core/ui";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDownIcon } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { markSeen, seenOf } from "./seen.ts";

export type ScrollRow = {
  key: string | number;
  /** Its message's seq; null for a row that sums others up. */
  seq: number | null;
  /** A message to the person. */
  forYou: boolean;
};

/** How near its end a log counts as at it. */
const END = 24;
/** What shows of the rows above a request brought to the top. */
const EDGE = 8;
/** How long requests that came, or were jumped to, may still move as rows are measured. */
const ARRIVING_MS = 400;

/**
 * `rows` must keep its identity while nothing in it changes. `latest`: the
 * seq that counts as seen at the end; 0 when the rows leave messages out.
 * `lastOwn`: the seq of the person's latest message; a new one brings the log
 * to its end.
 */
export function useLogScroll(props: {
  roomId: string;
  rows: readonly ScrollRow[];
  latest: number;
  lastOwn: number;
  estimate: number;
  /** A new message to the person, taller than the log, shows from its start. */
  startAtTop?: boolean;
}) {
  const { roomId, rows, latest, lastOwn, estimate, startAtTop = false } = props;
  // What the person had seen when the view opened marks the rest "new"; the live value
  // moves while they are at the end.
  const [seenAtOpen] = useState(() => seenOf(roomId));
  const [seen, setSeen] = useState(seenAtOpen);
  const viewport = useRef<HTMLDivElement>(null);
  /** What stands under the rows: the chat's requests. The log's end is the rows' end, above it. */
  const foot = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  // A row opened or closed changes the log's height; that is no reason to follow.
  const holdFollow = useRef(0);
  const hold = useCallback(() => {
    holdFollow.current = Date.now() + 500;
  }, []);
  const [atEnd, setAtEnd] = useState(true);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => viewport.current,
    estimateSize: () => estimate,
    overscan: 6,
    getItemKey: useCallback((index: number) => rows[index]?.key ?? index, [rows]),
    paddingStart: 12,
    paddingEnd: 12,
  });
  const totalSize = virtualizer.getTotalSize();
  const total = useRef(totalSize);
  // Where the requests stood on screen (`y`, px from the log's top; without any, the rows'
  // end), in a pane how high, with how much room kept over them.
  const place = useRef({ y: Infinity, height: 0, pad: 0, foot: false });
  // Requests just came, or the person jumped to them: rows still being measured move them.
  const arriving = useRef(0);
  // Every row is drawn, so every one is measured; until then the size is a guess.
  const measured = virtualizer.getVirtualItems().length === rows.length;

  // The person's unread messages, by row: where the view opens, and "Next for you".
  const unreadRows = useMemo(
    () =>
      rows.flatMap((row, index) =>
        row.forYou && row.seq !== null && seenAtOpen !== null && row.seq > seenAtOpen
          ? [index]
          : [],
      ),
    [rows, seenAtOpen],
  );

  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    let lastTop = el.scrollTop;
    // Only the person scrolling up stops following: rows that grow as they are measured
    // fire scroll events too, before the log catches up with its end.
    const onScroll = () => {
      const now = place.current;
      now.y = total.current + now.pad - el.scrollTop;
      now.height = el.clientHeight;
      const end = now.y - now.height <= END;
      if (end) following.current = true;
      else if (el.scrollTop < lastTop - 2) following.current = false;
      lastTop = el.scrollTop;
      setAtEnd(following.current);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  const opened = useRef(false);
  useLayoutEffect(() => {
    if (opened.current || rows.length === 0) return;
    opened.current = true;
    const index = unreadRows[0];
    if (index === undefined) return;
    following.current = false;
    setAtEnd(false);
    virtualizer.scrollToIndex(index, { align: "start" });
  }, [rows.length, unreadRows, virtualizer]);

  /** Puts the log where it belongs after anything in it, or its pane, changed size. */
  const settle = useCallback(() => {
    const el = viewport.current;
    const asks = foot.current;
    if (!el || !asks) return;
    const under = asks.querySelector("[data-ask]") !== null;
    const was = place.current;
    const height = el.clientHeight;
    let pad = under ? was.pad : 0;
    /** Room over the requests and a least height for them, so they can stay put in a short log. */
    const keep = (over: number, least: number) => {
      pad = over;
      asks.style.paddingTop = over > 0 ? `${over}px` : "";
      asks.style.minHeight = least > 0 ? `${least}px` : "";
    };
    if (!under) keep(0, 0);
    else if (!was.foot) arriving.current = Date.now() + ARRIVING_MS;
    const held = Date.now() <= holdFollow.current;
    if (!held && under && was.foot && Date.now() > arriving.current && was.y < was.height + END) {
      // A request is on screen: it stays exactly there, so nothing slides under the
      // person's pointer as messages arrive above it or another request below.
      const over = Math.max(0, was.y - total.current);
      keep(over, height + over - was.y);
      el.scrollTop = total.current + over - was.y;
    } else if (!held && following.current) {
      // The first request at the top, or as far as the log goes.
      if (under) keep(0, 0);
      el.scrollTop = under ? total.current - EDGE : el.scrollHeight;
    }
    const y = total.current + pad - el.scrollTop;
    place.current = { y, height, pad, foot: under };
    if (following.current && y - height > END) {
      // The row the person opened, or the composer they write in, pushed the end away.
      following.current = false;
      setAtEnd(false);
    }
  }, []);

  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    total.current = totalSize;
    // Rows that fit the pane leave nothing to scroll: that is the end.
    if (measured && virtualizer.getTotalSize() <= el.clientHeight) {
      following.current = true;
      setAtEnd(true);
    }
    settle();
  }, [totalSize, rows.length, measured, virtualizer, settle]);

  // A composer or notice that grows takes height from the log, and a request adds to it.
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      settle();
      // A pane that grew may hold the rows' end now, with no scroll to say so.
      if (place.current.y - place.current.height > END) return;
      following.current = true;
      setAtEnd(true);
    });
    observer.observe(el);
    if (foot.current) observer.observe(foot.current);
    return () => observer.disconnect();
  }, [settle]);

  useEffect(() => {
    // `following` too: the opening jump to an unread message has left the end already,
    // though this commit's `atEnd` doesn't say so yet.
    if (!atEnd || !following.current || latest === 0) return;
    markSeen(roomId, latest);
    setSeen(latest);
  }, [atEnd, latest, roomId]);

  // The person's unread messages that start below what is on screen.
  const bottom = (virtualizer.scrollOffset ?? 0) + (viewport.current?.clientHeight ?? 0);
  const below = unreadRows.filter(
    (i) => (virtualizer.measurementsCache[i]?.start ?? 0) > bottom - 24,
  );
  /** Brings a row to the top of the log; a request that was on screen no longer holds it. */
  const toTop = useCallback(
    (index: number) => {
      // Its height, and that of the rows about it, is still a guess.
      hold();
      virtualizer.scrollToIndex(index, { align: "start" });
    },
    [hold, virtualizer],
  );
  /** Brings a row to the top of the log, and stays there. */
  const reveal = useCallback(
    (index: number) => {
      following.current = false;
      setAtEnd(false);
      toTop(index);
    },
    [toTop],
  );
  // A message to the person comes whole, all at once: following its end would show only
  // the last of one taller than the pane. It starts at the top instead, unread until they
  // reach its end. With a request on screen nothing moves.
  const lastForYou = rows.reduce((last, row) => (row.forYou ? Math.max(last, row.seq!) : last), 0);
  const knownForYou = useRef(lastForYou);
  useLayoutEffect(() => {
    const known = knownForYou.current;
    const el = viewport.current;
    if (lastForYou <= known) return;
    knownForYou.current = lastForYou;
    if (!startAtTop || !el || !following.current || place.current.foot) return;
    const index = rows.findIndex((row) => row.forYou && row.seq! > known);
    // Read from what was just drawn: after a scroll the virtualizer measures rows only later.
    let height = 0;
    for (let i = index; i < rows.length; i++) {
      const row = el.querySelector<HTMLElement>(`[data-index="${i}"]`);
      height += row?.offsetHeight ?? virtualizer.options.estimateSize(i);
    }
    if (height > el.clientHeight) reveal(index);
  }, [lastForYou, rows, startAtTop, virtualizer, reveal]);
  const jump = () => {
    following.current = true;
    setAtEnd(true);
    // To the first request, else to the end. Rows measured on the way down move it;
    // following catches up.
    holdFollow.current = 0;
    arriving.current = Date.now() + ARRIVING_MS;
    settle();
  };
  const ownAtOpen = useRef(lastOwn);
  useLayoutEffect(() => {
    if (lastOwn <= ownAtOpen.current) return;
    ownAtOpen.current = lastOwn;
    jump();
    // With requests under it, what they wrote would be just out of view.
    if (place.current.foot) toTop(rows.length - 1);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- only a new message of theirs jumps
  }, [lastOwn]);
  const unseen =
    seen === null ? 0 : rows.filter((row) => row.seq !== null && row.seq > seen).length;

  return {
    viewport,
    foot,
    virtualizer,
    totalSize,
    hold,
    reveal,
    isNew: (seq: number) => seenAtOpen !== null && seq > seenAtOpen,
    jumps: { next: below.length, onNext: () => reveal(below[0]!), atEnd, unseen, onJump: jump },
  };
}

/**
 * "Next for you" and "Jump to latest", over the log's foot. `asking`: how many
 * requests wait at the end; the jump says so first.
 */
export function LogJumps(props: ReturnType<typeof useLogScroll>["jumps"] & { asking?: number }) {
  const { next, atEnd, unseen, asking = 0 } = props;
  return (
    <div className="absolute end-6 bottom-3 flex flex-col items-end gap-2">
      {next > 0 && (
        <Button
          size="sm"
          variant={asking > 0 && !atEnd ? "secondary" : "default"}
          className="shadow-md"
          onClick={props.onNext}
        >
          <ArrowDownIcon data-icon="inline-start" />
          Next for you ({next})
        </Button>
      )}
      {!atEnd && (
        <Button
          size="sm"
          variant={asking > 0 ? "default" : "secondary"}
          className="shadow-md"
          onClick={props.onJump}
        >
          <ArrowDownIcon data-icon="inline-start" />
          {asking > 0
            ? `Needs you (${asking})`
            : unseen > 0
              ? `Jump to latest (${unseen} new)`
              : "Jump to latest"}
        </Button>
      )}
    </div>
  );
}
