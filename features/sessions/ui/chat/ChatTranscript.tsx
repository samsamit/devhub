// A session's transcript: virtualized (only the rows on screen mount, D13),
// stuck to the bottom while content streams unless the user scrolled up,
// then a "Jump to latest" control brings it back. Items tagged as a relay to a
// subagent fold into one line per relay (rows.ts, RelayGroup), and the tool
// calls one of Claude Code's summaries covers fold under it (ToolSummary).
//
// shadcn's MessageScroller was checked: it follows streams but mounts every
// row (content-visibility only skips painting), so long transcripts use
// @tanstack/react-virtual here instead.

import { Button, cn } from "@dev-hub/core/ui";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDownIcon } from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { ChatItem } from "../../chat.ts";
import { ChatItemView, type ChatActions } from "./ChatItemView.tsx";
import { RelayGroup, type SubsessionTitle } from "./RelayGroup.tsx";
import { transcriptRows, type TranscriptRow } from "./rows.ts";
import type { SubsessionControls, SubsessionProgress } from "./ToolCall.tsx";
import { ToolSummary } from "./ToolSummary.tsx";

/** How close to the end (px) still counts as "at the bottom". */
const STICK_THRESHOLD = 24;
/** A scroll this soon (ms) after wheel, touch, key or pointer input is the user's. */
const USER_SCROLL_WINDOW = 1000;

export type ChatTranscriptProps = Partial<ChatActions> & {
  /** In display order. A changed item must be a new object; unchanged ones keep identity. */
  items: readonly ChatItem[];
  /** Shown when there are no items. */
  empty?: ReactNode;
  /** User items Claude hasn't read yet (sent mid-turn). */
  queued?: ReadonlySet<string>;
  /** Shows a subsession's title in a relay line; keep it stable (a module-level component). */
  subsessionTitle?: SubsessionTitle;
  /** Shown on a subagent's row (its state, Stop); keep it stable (a module-level component). */
  subsessionControls?: SubsessionControls;
  /** Shown under a running subagent's row (what it is doing); keep it stable. */
  subsessionProgress?: SubsessionProgress;
  className?: string;
};

/** Re-renders only when its summary or one of its folded calls changed. */
const SummaryRow = memo(ToolSummary);

const noop = () => {};
const noImage = () => Promise.reject(new Error("images aren't available here"));
const none: ReadonlySet<string> = new Set();

export function ChatTranscript({
  items,
  empty,
  className,
  onOpenSubsession,
  onAnswerPermission,
  onAnswerQuestion,
  onDeclineQuestion,
  loadAttachment,
  queued = none,
  subsessionTitle,
  subsessionControls,
  subsessionProgress,
}: ChatTranscriptProps) {
  // Items get one stable actions object, so a new callback from the parent
  // never re-renders them; it reads the latest callbacks when called.
  const latest = useRef({
    onOpenSubsession,
    onAnswerPermission,
    onAnswerQuestion,
    onDeclineQuestion,
    loadAttachment,
  });
  useLayoutEffect(() => {
    latest.current = {
      onOpenSubsession,
      onAnswerPermission,
      onAnswerQuestion,
      onDeclineQuestion,
      loadAttachment,
    };
  });
  const actions = useMemo<ChatActions>(
    () => ({
      onOpenSubsession: (id) => (latest.current.onOpenSubsession ?? noop)(id),
      onAnswerPermission: (id, d) => (latest.current.onAnswerPermission ?? noop)(id, d),
      onAnswerQuestion: (id, a) => (latest.current.onAnswerQuestion ?? noop)(id, a),
      onDeclineQuestion: (id) => (latest.current.onDeclineQuestion ?? noop)(id),
      loadAttachment: (id) => (latest.current.loadAttachment ?? noImage)(id),
    }),
    [],
  );

  // Unchanged rows keep their object, so a relay line re-renders only when its items change.
  const previousRows = useRef<readonly TranscriptRow[]>([]);
  const rows = useMemo(() => transcriptRows(items, previousRows.current), [items]);
  useLayoutEffect(() => {
    previousRows.current = rows;
  }, [rows]);

  const viewport = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => viewport.current,
    estimateSize: () => 72,
    overscan: 6,
    getItemKey: (index) => rows[index]?.key ?? index,
    paddingStart: 16,
    paddingEnd: 16,
  });

  // Following the end: true until the user scrolls away from it. Only a
  // scroll the user started (wheel, touch, keys, scrollbar) stops following;
  // our own scrolls and rows growing as they are measured never do.
  const following = useRef(true);
  const [atEnd, setAtEnd] = useState(true);

  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    let intentAt = -Infinity;
    const intent = () => {
      intentAt = performance.now();
    };
    const onScroll = () => {
      const end = el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_THRESHOLD;
      if (end) following.current = true;
      else if (performance.now() - intentAt < USER_SCROLL_WINDOW) following.current = false;
      setAtEnd(following.current);
    };
    const passive = { passive: true };
    el.addEventListener("scroll", onScroll, passive);
    el.addEventListener("wheel", intent, passive);
    el.addEventListener("touchmove", intent, passive);
    el.addEventListener("pointerdown", intent, passive);
    el.addEventListener("keydown", intent, passive);
    return () => {
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("wheel", intent);
      el.removeEventListener("touchmove", intent);
      el.removeEventListener("pointerdown", intent);
      el.removeEventListener("keydown", intent);
    };
  }, []);

  const totalSize = virtualizer.getTotalSize();
  useLayoutEffect(() => {
    const el = viewport.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [totalSize, rows.length]);

  const jumpToLatest = useCallback(() => {
    following.current = true;
    setAtEnd(true);
    if (rows.length > 0) virtualizer.scrollToIndex(rows.length - 1, { align: "end" });
    const el = viewport.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [rows.length, virtualizer]);

  return (
    <div className={cn("relative flex size-full min-h-0 flex-col", className)}>
      <div
        ref={viewport}
        data-chat-viewport=""
        role="log"
        aria-label="Transcript"
        aria-live="off"
        tabIndex={0}
        className="size-full min-h-0 overflow-y-auto overscroll-contain outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {items.length === 0 ? empty : null}
        <div className="relative mx-auto w-full max-w-content" style={{ height: totalSize }}>
          {virtualizer.getVirtualItems().map((row) => {
            const entry = rows[row.index];
            if (!entry) return null;
            return (
              <div
                key={row.key}
                data-index={row.index}
                ref={virtualizer.measureElement}
                className="absolute inset-x-0 top-0 px-4 py-2"
                style={{ transform: `translateY(${row.start}px)` }}
              >
                {entry.kind === "item" ? (
                  <ChatItemView
                    item={entry.item}
                    actions={actions}
                    queued={queued.has(entry.item.id)}
                    subsessionControls={subsessionControls}
                    subsessionProgress={subsessionProgress}
                  />
                ) : entry.kind === "summary" ? (
                  <SummaryRow
                    item={entry.item}
                    tools={entry.tools}
                    onOpenSubsession={actions.onOpenSubsession}
                  />
                ) : (
                  <RelayGroup row={entry} actions={actions} Title={subsessionTitle} />
                )}
              </div>
            );
          })}
        </div>
      </div>
      {atEnd ? null : (
        <Button
          variant="outline"
          size="sm"
          onClick={jumpToLatest}
          className="absolute bottom-3 left-1/2 -translate-x-1/2 shadow-sm"
        >
          <ArrowDownIcon data-icon="inline-start" />
          Jump to latest
        </Button>
      )}
    </div>
  );
}
