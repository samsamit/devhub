// One message of a room's whole log (docs/specs/room-view.md 1–3): the
// sender's avatar, name and role, its recipients as chips with their delivery,
// the time, and the text in Markdown, folded when long. The pieces the room's
// chat draws with too: avatars, the fold, a crew change's line, the images
// and files the person attached.

import { splitContext } from "@dev-hub/core/client";
import { Avatar, AvatarFallback, Badge, Button, Markdown, SentContext, cn } from "@dev-hub/core/ui";
import { fileSizeText } from "@dev-hub/core/pure";
import {
  CompassIcon,
  FileIcon,
  ImageIcon,
  UserIcon,
  UserMinusIcon,
  UserPlusIcon,
} from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { ALL, MAIN_LEAD, USER, type Delivery, type Message } from "../contract.ts";
import { foldOf } from "./fold.ts";
import { TONE_EDGE, TONE_FILL, TONE_RING, type Person } from "./people.ts";
import { DELIVERY } from "./status.ts";

export const time = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
export const dateTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** A person's avatar: a member's initials in its colour's ring, the lead's and the person's icons. */
export function PersonAvatar({
  person,
  size = "default",
}: {
  person: Person;
  size?: "default" | "sm";
}) {
  const icon = size === "sm" ? "size-3" : "size-4";
  return (
    <Avatar size={size} aria-hidden className="after:hidden">
      <AvatarFallback
        className={cn(
          "font-medium text-foreground ring-2 ring-inset",
          person.kind === "lead" && "bg-primary text-primary-foreground ring-primary",
          person.kind === "user" && "bg-muted ring-border",
          person.kind === "all" && "bg-background ring-border",
          person.kind === "member" &&
            (person.tone === null
              ? "bg-muted ring-border"
              : cn(TONE_RING[person.tone], TONE_FILL[person.tone])),
        )}
      >
        {person.kind === "lead" ? (
          <CompassIcon className={icon} />
        ) : person.kind === "user" ? (
          <UserIcon className={icon} />
        ) : (
          person.initials
        )}
      </AvatarFallback>
    </Avatar>
  );
}

/** A recipient as a chip: its small avatar and name, and its delivery when not delivered. */
export function PersonChip(props: {
  person: Person;
  delivery?: Delivery;
  count?: number;
  children?: ReactNode;
}) {
  const { person, delivery } = props;
  const mark = delivery && delivery !== "delivered" ? DELIVERY[delivery] : undefined;
  return (
    <span
      className={cn(
        "inline-flex max-w-48 min-w-0 items-center gap-1 rounded-full border border-border py-0.5 ps-0.5 pe-2 text-xs text-foreground",
        mark && mark.soft,
      )}
    >
      <PersonAvatar person={person} size="sm" />
      <span className="truncate">{person.label}</span>
      {props.count !== undefined && <span className="text-muted-foreground">({props.count})</span>}
      {mark && <span className={cn("shrink-0", mark.tone)}>· {mark.label}</span>}
    </span>
  );
}

/** A message's verdict, in a word. */
export function Verdict({ verdict }: { verdict: "ready" | "not ready" }) {
  return verdict === "ready" ? (
    <Badge className="border-transparent bg-status-success-soft text-status-success">Ready</Badge>
  ) : (
    <Badge className="border-transparent bg-status-danger-soft text-status-danger">Not ready</Badge>
  );
}

/** A text's body, cut to its start with "Show all" when it is long (room-view.md 3). */
export function Folded(props: {
  text: string;
  expanded: boolean;
  onToggle: () => void;
  /** Lead the folded form with the text's summary line; on unless false. */
  summary?: boolean;
  /** The text as it is drawn. */
  children: ReactNode;
}) {
  const fold = useMemo(() => foldOf(props.text), [props.text]);
  const folded = fold.folds && !props.expanded;
  return (
    <>
      {fold.summary && folded && props.summary !== false && (
        <p className="text-sm font-medium">{fold.summary}</p>
      )}
      {/* Markdown, keeping the message's own line breaks; never wider than the pane. */}
      <div
        // Folded, the hidden rest takes no focus: Tab would scroll the clipped box.
        inert={folded || undefined}
        className={cn(
          "relative min-w-0 [&_p]:whitespace-pre-wrap",
          folded && "max-h-44 overflow-hidden mask-b-from-60% mask-b-to-100%",
        )}
      >
        {props.children}
      </div>
      {fold.folds && (
        <Button
          variant="link"
          size="xs"
          className="self-start px-0"
          aria-expanded={props.expanded}
          onClick={props.onToggle}
        >
          {props.expanded ? "Show less" : `Show all (${fold.lines} lines)`}
        </Button>
      )}
    </>
  );
}

export function MessageCard(props: {
  message: Message;
  who: (name: string) => Person;
  expanded: boolean;
  onToggle: () => void;
  /** Badges and marks from the log; shown after the time. */
  marks?: ReactNode;
  /** Addressed to the lead or the person: a quiet background sets it apart. */
  highlight?: boolean;
}) {
  const { message, who } = props;
  const sent = useMemo(
    () =>
      message.from === USER
        ? splitContext(message.text)
        : { text: message.text, items: [], block: "" },
    [message],
  );
  const from = who(message.from);
  const failed = Object.values(message.recipients).includes("not delivered");
  return (
    <article
      aria-label={`${from.label} to ${who(message.to).label}`}
      className={cn(
        "flex min-w-0 gap-3 rounded-md border-l-4 px-3 py-2",
        from.kind === "user" ? "border-l-border bg-muted" : "border-l-transparent",
        props.highlight && from.kind !== "user" && "bg-accent/60",
        from.kind === "lead" && "border-l-primary",
        from.kind === "member" && from.tone !== null && TONE_EDGE[from.tone],
        failed && "ring-1 ring-status-danger",
      )}
    >
      <PersonAvatar person={from} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <header className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          <span className="text-sm font-medium text-foreground">{from.label}</span>
          {from.kind === "lead" ? (
            <span className="text-muted-foreground">
              {from.name === MAIN_LEAD ? "your main lead" : "the room's lead"}
            </span>
          ) : (
            from.role && <span className="text-muted-foreground">{from.role}</span>
          )}
          <span aria-hidden className="text-muted-foreground">
            →
          </span>
          <span className="sr-only">to</span>
          <Recipients message={message} who={who} />
          <span className="text-muted-foreground" title={dateTime(message.createdAt)}>
            {time(message.createdAt)}
          </span>
          <span className="text-muted-foreground">#{message.seq}</span>
          {props.marks}
        </header>
        <Folded text={sent.text} expanded={props.expanded} onToggle={props.onToggle}>
          <Markdown text={sent.text} />
        </Folded>
        <Attached message={message} />
        <SentContext items={sent.items} block={sent.block} />
      </div>
    </article>
  );
}

/**
 * The images and files the person attached (T-123): each image from core's
 * file route, opening whole in a new tab, and each file by name and size, as
 * every recipient got its own copy. `align` "end" for the person's bubble.
 */
export function Attached({
  message,
  align = "start",
}: {
  message: Message;
  align?: "start" | "end";
}) {
  const list = message.attachments ?? [];
  if (list.length === 0) return null;
  const images = list.filter((a) => a.kind === "image");
  const files = list.filter((a) => a.kind === "file");
  const side = align === "end" ? "justify-end" : "justify-start";
  return (
    <>
      {images.length > 0 && (
        <div className={cn("flex flex-wrap gap-2", side)}>
          {images.map((a) => (
            <AttachedImage key={a.id} id={a.id} name={a.name} />
          ))}
        </div>
      )}
      {files.length > 0 && (
        <div className={cn("flex flex-col gap-1", align === "end" ? "items-end" : "items-start")}>
          <div
            role="group"
            aria-label="Attached files"
            className={cn("flex flex-wrap gap-1.5", side)}
          >
            {files.map((a) => (
              <Badge key={a.id} variant="outline" className="max-w-full min-w-0" title={a.name}>
                <FileIcon aria-hidden />
                <span className="min-w-0 truncate">{a.name}</span>
                <span className="text-muted-foreground">{fileSizeText(a.size)}</span>
              </Badge>
            ))}
          </div>
          <span className="text-xs text-muted-foreground">
            Each recipient gets its own {files.length === 1 ? "copy" : "copies"}, read by path
          </span>
        </div>
      )}
    </>
  );
}

/** The recipients: one chip, or `all` with any that weren't delivered named after it. */
function Recipients({ message, who }: { message: Message; who: (name: string) => Person }) {
  const deliveries = Object.entries(message.recipients);
  if (message.to === ALL) {
    const marked = deliveries.filter(([, d]) => d !== "delivered");
    return (
      <>
        <PersonChip person={who(ALL)} count={deliveries.length} />
        {marked.map(([name, d]) => (
          <PersonChip key={name} person={who(name)} delivery={d} />
        ))}
      </>
    );
  }
  return <PersonChip person={who(message.to)} delivery={message.recipients[message.to]} />;
}

/** A member added or removed (docs/specs/room-members.md 7): one line, not a message. */
export function ChangeLine(props: {
  message: Message;
  who: (name: string) => Person;
  isNew: boolean;
}) {
  const { message, who } = props;
  const change = message.change!;
  const added = change.action === "added";
  const Icon = added ? UserPlusIcon : UserMinusIcon;
  const by = who(message.from).label;
  return (
    <div
      className="flex items-start gap-2 px-3 py-1.5 text-sm text-muted-foreground"
      data-room-change={change.action}
    >
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <p className="min-w-0 flex-1">
        <span className="text-foreground">{by}</span> {added ? "added" : "removed"}{" "}
        <span className="text-foreground">{change.member}</span>{" "}
        <span className="text-xs">({change.role})</span>
        {change.reason && <span>: {change.reason}</span>}
      </p>
      {props.isNew && (
        <Badge className="border-transparent bg-status-info-soft text-status-info">New</Badge>
      )}
      <span className="shrink-0 text-xs" title={dateTime(message.createdAt)}>
        {time(message.createdAt)}
      </span>
    </div>
  );
}

/** One attached image, opening whole in a new tab; a tile with its name when it can't load. */
function AttachedImage({ id, name }: { id: string; name: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <span
        title={name}
        className="flex h-20 w-28 items-center justify-center gap-1 rounded-lg border border-border px-2 text-xs text-muted-foreground"
      >
        <ImageIcon aria-hidden className="size-4 shrink-0" />
        <span className="truncate">{name}</span>
      </span>
    );
  }
  return (
    <a
      href={`/api/files/${id}`}
      target="_blank"
      rel="noreferrer"
      aria-label={`Open ${name} in a new tab`}
      className="rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <img
        src={`/api/files/${id}`}
        alt={name}
        title={name}
        loading="lazy"
        onError={() => setFailed(true)}
        className="max-h-48 max-w-64 rounded-lg border border-border object-contain"
      />
    </a>
  );
}
