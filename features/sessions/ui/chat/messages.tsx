// The plain chat items: the user's and Claude's messages, thinking, notices
// and the end-of-turn footer.

import {
  Bubble,
  BubbleContent,
  Marker,
  MarkerContent,
  MarkerIcon,
  Markdown,
  Message,
  MessageContent,
  Trace,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
  SentContext,
} from "@dev-hub/core/ui";
import {
  BrainIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  ClockIcon,
  ImageIcon,
  InfoIcon,
  MailIcon,
} from "lucide-react";
import { Mention, splitContext } from "@dev-hub/core/client";
import { useEffect, useMemo, useState } from "react";
import type { Attachment, ChatItem } from "../../chat.ts";
import { ExpandableLine } from "./ExpandableLine.tsx";

type Of<K extends ChatItem["kind"]> = Extract<ChatItem, { kind: K }>;

export function UserMessage({
  item,
  queued = false,
  loadAttachment,
}: {
  item: Of<"user">;
  /** Sent while Claude worked and not read yet. */
  queued?: boolean;
  loadAttachment?: (id: string) => Promise<string>;
}) {
  // Context the person attached shows as chips, not as its block (context-picker.md 2).
  const { text, items, block } = useMemo(() => splitContext(item.text), [item.text]);
  if (item.from) return <FromMessage item={item} from={item.from} queued={queued} />;
  return (
    <Message align="end">
      <MessageContent className="items-end">
        {item.attachments.length > 0 ? (
          <div className="flex flex-wrap justify-end gap-2">
            {item.attachments.map((a) => (
              <AttachmentImage key={a.id} attachment={a} load={loadAttachment} />
            ))}
          </div>
        ) : null}
        {text ? (
          <Bubble variant="secondary" align="end">
            <BubbleContent className="whitespace-pre-wrap">{text}</BubbleContent>
          </Bubble>
        ) : null}
        {item.files?.length ? (
          // Copies dev-hub keeps; Claude got their paths. A click shows one in the file browser.
          <div className="flex flex-col items-end gap-1">
            <div
              role="group"
              aria-label="Attached files"
              className="flex flex-wrap justify-end gap-1.5"
            >
              {item.files.map((f) => (
                <Mention key={f.path} kind="path" target={f.path} label={f.name} />
              ))}
            </div>
            <span className="text-xs text-muted-foreground">
              {item.files.length === 1 ? "A copy" : "Copies"} sent to Claude as{" "}
              {item.files.length === 1 ? "a path" : "paths"}
            </span>
          </div>
        ) : null}
        <SentContext items={items} block={block} className="items-end justify-end" />
        {queued ? (
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <ClockIcon className="size-3" aria-hidden />
            Queued · Claude reads it after its current step
          </span>
        ) : null}
      </MessageContent>
    </Message>
  );
}

/**
 * A message that isn't the user's own (sessions.send's `from`: dev-hub's report
 * to the lead, another session's agent): a muted line naming the sender and
 * the text's first line, opening to the whole text.
 */
function FromMessage({ item, from, queued }: { item: Of<"user">; from: string; queued: boolean }) {
  const first = item.text.split("\n", 1)[0] ?? "";
  return (
    <Trace>
      <ExpandableLine
        line={
          <TraceLine>
            <TraceIcon>
              <MailIcon />
            </TraceIcon>
            <TraceTitle className="shrink-0">From {from}</TraceTitle>
            {first ? (
              <TraceDescription className="min-w-0 shrink truncate">{first}</TraceDescription>
            ) : null}
            {queued ? <TraceDescription>· queued</TraceDescription> : null}
          </TraceLine>
        }
      >
        <Markdown text={item.text} />
      </ExpandableLine>
    </Trace>
  );
}

function AttachmentImage({
  attachment,
  load,
}: {
  attachment: Attachment;
  load?: (id: string) => Promise<string>;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!load) return;
    let live = true;
    load(attachment.id).then(
      (url) => live && setSrc(url),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [attachment.id, load]);
  if (src) {
    return (
      <img
        src={src}
        alt={attachment.name}
        title={attachment.name}
        className="max-h-48 max-w-64 rounded-lg border border-border object-contain"
      />
    );
  }
  return (
    <span
      className="flex h-20 w-28 items-center justify-center gap-1 rounded-lg border border-border px-2 text-xs text-muted-foreground"
      title={attachment.name}
    >
      <ImageIcon className="size-4 shrink-0" aria-hidden />
      <span className="truncate">{failed || !load ? attachment.name : "Loading…"}</span>
    </span>
  );
}

export function AssistantMessage({ item }: { item: Of<"assistant"> }) {
  return (
    <Message align="start" aria-busy={item.streaming || undefined}>
      <MessageContent>
        {item.text ? <Markdown text={item.text} /> : null}
        {item.streaming ? (
          <span className="text-xs text-muted-foreground shimmer">
            {item.text ? "Writing…" : "Thinking…"}
          </span>
        ) : null}
      </MessageContent>
    </Message>
  );
}

export function Thinking({ item }: { item: Of<"thinking"> }) {
  return (
    <Trace>
      <ExpandableLine
        line={
          <TraceLine>
            <TraceIcon>
              <BrainIcon />
            </TraceIcon>
            <TraceTitle>Thought</TraceTitle>
          </TraceLine>
        }
        contentClassName="whitespace-pre-wrap"
      >
        {item.text}
      </ExpandableLine>
    </Trace>
  );
}

export function SystemNotice({ item }: { item: Of<"system"> }) {
  return (
    <Marker variant="separator" role="note">
      <MarkerIcon>
        <InfoIcon />
      </MarkerIcon>
      <MarkerContent className="flex-initial! text-xs">{item.text}</MarkerContent>
    </Marker>
  );
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)} s`;
  const m = Math.floor(s / 60);
  return `${m} min ${Math.round(s % 60)} s`;
}

export function formatCost(usd: number): string {
  return usd < 0.01 ? "<$0.01" : `$${usd.toFixed(2)}`;
}

export function ResultFooter({ item }: { item: Of<"result"> }) {
  const Icon = item.isError ? CircleAlertIcon : CircleCheckIcon;
  return (
    <Marker
      variant="separator"
      className={item.isError ? "text-status-danger" : undefined}
      role="note"
    >
      <MarkerIcon>
        <Icon />
      </MarkerIcon>
      <MarkerContent className="flex-initial! text-xs tabular-nums">
        {item.isError ? "Turn failed" : "Turn done"} · {formatDuration(item.durationMs)}
        {item.costUsd === null ? null : (
          <span title="What this turn would cost at API prices; subscriptions are not billed per turn.">
            {" "}
            · ~{formatCost(item.costUsd)} API-price estimate
          </span>
        )}
      </MarkerContent>
    </Marker>
  );
}
