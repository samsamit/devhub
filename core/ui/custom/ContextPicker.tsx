// The context picker (docs/specs/context-picker.md): what the person attaches
// to a chat message. One piece for every composer, since features can't
// import each other:
// - `useContextPick`: the Context button's pick mode, where the person clicks
//   the items they want wherever dev-hub shows them (the DOM side is
//   `watchPicks` in core/client/context.ts).
// - `ContextResults`: the rows of a composer's own @ menu.
// - `ContextChips`: the picked items above the text, each with its mode and
//   size, and the budget.
// - `SentContext`: the chips on a sent message.
// - `AttachedDrafts` and `AttachButton`: the images and files a message
//   carries besides context (`useAttachments`, docs/specs/chat-attachments.md).

import {
  CheckIcon,
  FileIcon,
  FileTextIcon,
  FolderIcon,
  ImagePlusIcon,
  PaperclipIcon,
  PinIcon,
  PinOffIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { fileSizeText, IMAGE_TYPES } from "../../attachments.ts";
import type { Attachments } from "../../client/attachments.ts";
import { createPortal } from "react-dom";
import {
  contextBudget,
  offersBrief,
  optionKey,
  startPicking,
  stopPicking,
  useContextKinds,
  usePicking,
  watchPicks,
  type ContextDraft,
  type ContextKind,
  type ContextOption,
  type PickItem,
  type PickResult,
  type PickSession,
} from "../../client/context.ts";
import { Mention, useMentionKinds } from "../../client/mentions.ts";
import { CONTEXT_ITEMS_MAX, type ContextMode, type SentContextItem } from "../../context-block.ts";
import type { MentionScope } from "../../mentions.ts";
import { Button } from "../components/button.tsx";
import { Input } from "../components/input.tsx";
import { InputGroupButton } from "../components/input-group.tsx";
import { CommandGroup, CommandItem } from "../components/command.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/dropdown-menu.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip.tsx";
import { cn } from "../lib/utils.ts";

const MODES: { mode: ContextMode; label: string; hint: string }[] = [
  { mode: "changes", label: "Changes", hint: "What changed since this chat last got it" },
  { mode: "brief", label: "Brief", hint: "A short summary" },
  { mode: "full", label: "Full", hint: "Its whole text, up to a cap" },
  { mode: "link", label: "Link only", hint: "Its link, for an agent with dev-hub tools" },
];
/**
 * What a chip offers: a kind's own modes when it names them (lines of a file),
 * else Changes, Brief or Full for a pinned chip and Brief, Full or Link only for a picked one.
 */
export const modesFor = (kind: ContextKind | undefined, pinned: boolean | undefined) =>
  kind?.modes && !pinned
    ? kind.modes
    : MODES.filter((m) => (pinned ? m.mode !== "link" : m.mode !== "changes"));
const modeLabel = (kind: ContextKind | undefined, mode: ContextMode) =>
  (kind?.modes?.find((m) => m.mode === mode) ?? MODES.find((m) => m.mode === mode)!).label;

/** Tokens as people read them: 840, 1.2k, 18k. */
export function formatTokens(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  if (tokens < 10_000) return `${(tokens / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return `${Math.round(tokens / 1000)}k`;
}

const kindOf = (kinds: readonly ContextKind[], kind: string) => kinds.find((k) => k.kind === kind);

/** An item's label: its live mention chip when its kind has one, else its icon and title. */
function ItemLabel({
  option,
  icon: Icon,
}: {
  option: Pick<ContextOption, "kind" | "target" | "params" | "title">;
  icon?: LucideIcon | ContextKind["icon"];
}) {
  const mentions = useMentionKinds();
  if (mentions.some((k) => k.kind === option.kind)) {
    return <Mention kind={option.kind} target={option.target} params={option.params ?? {}} />;
  }
  const Glyph = Icon ?? PaperclipIcon;
  return (
    <span className="inline-flex min-w-0 items-center gap-1" title={option.title}>
      <Glyph className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="truncate">{option.title}</span>
    </span>
  );
}

// ---- Chips --------------------------------------------------------------------------

/** The picked items above a composer's text, with each one's mode and size, and the total. */
/** The frame of one attached item in a composer: a context chip, a file. */
const CHIP_FRAME =
  "inline-flex h-7 max-w-full min-w-0 items-center gap-0.5 rounded-md border border-border bg-background ps-1.5 text-xs";

/**
 * One attached file in a composer, beside the context chips and in their
 * frame: its icon, name and `detail` (a size), a muted `tag` saying how it
 * goes (e.g. "copy"), and Remove. `description` says what happens to it,
 * in a tooltip on the focusable label and to screen readers.
 */
export function AttachmentChip({
  icon: Icon,
  name,
  detail,
  tag,
  description,
  onRemove,
  disabled = false,
}: {
  icon: LucideIcon;
  name: string;
  detail?: string;
  tag?: string;
  description: string;
  onRemove: () => void;
  disabled?: boolean;
}) {
  return (
    <span className={CHIP_FRAME}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            aria-label={`${name}${detail ? `, ${detail}` : ""}${tag ? `, ${tag}` : ""}. ${description}`}
            className="flex min-w-0 items-center gap-1 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="max-w-56 min-w-0 truncate">{name}</span>
            {detail ? <span className="shrink-0 text-muted-foreground">{detail}</span> : null}
            {tag ? (
              <span className="shrink-0 rounded-sm bg-muted px-1 text-muted-foreground">{tag}</span>
            ) : null}
          </span>
        </TooltipTrigger>
        <TooltipContent className="max-w-64">{description}</TooltipContent>
      </Tooltip>
      <Button
        variant="ghost"
        size="icon-xs"
        className="size-6"
        disabled={disabled}
        aria-label={`Remove ${name}`}
        onClick={onRemove}
      >
        <XIcon />
      </Button>
    </span>
  );
}

/** Types a file chip shows a text icon for. */
const TEXTUAL = /^(text\/|application\/(json|xml|yaml|x-yaml|toml|javascript|typescript|x-sh))/;

/**
 * The images and files a composer's message carries (`useAttachments`): each
 * image as a thumbnail, each file as an `AttachmentChip` tagged "copy" whose
 * tooltip is `fileNote`, all with Remove. `onRemoved` puts focus back in the
 * text. Nothing when there are none.
 */
export function AttachedDrafts({
  attachments,
  fileNote,
  disabled = false,
  onRemoved,
}: {
  attachments: Attachments;
  fileNote: string;
  disabled?: boolean;
  onRemoved?: () => void;
}) {
  return (
    <>
      {attachments.images.map((d) => (
        <div key={d.key} className="relative">
          <img
            src={d.dataUrl}
            alt={d.name}
            title={d.name}
            className="size-14 rounded-md border border-border object-cover"
          />
          <InputGroupButton
            variant="secondary"
            size="icon-xs"
            aria-label={`Remove ${d.name}`}
            className="absolute -top-2 -right-2 rounded-full border border-border"
            disabled={disabled}
            onClick={() => {
              attachments.removeImage(d.key);
              onRemoved?.();
            }}
          >
            <XIcon />
          </InputGroupButton>
        </div>
      ))}
      {attachments.files.map((f) => (
        <AttachmentChip
          key={f.key}
          icon={TEXTUAL.test(f.type) ? FileTextIcon : FileIcon}
          name={f.name}
          detail={fileSizeText(f.size)}
          tag="copy"
          description={fileNote}
          disabled={disabled}
          onRemove={() => {
            attachments.removeFile(f.key);
            onRemoved?.();
          }}
        />
      ))}
    </>
  );
}

/**
 * The composer's paperclip (an image button where only images go): opens the
 * file picker and adds what is picked. Nothing where the chat takes neither.
 */
export function AttachButton({
  attachments,
  disabled = false,
}: {
  attachments: Attachments;
  disabled?: boolean;
}) {
  const picker = useRef<HTMLInputElement>(null);
  if (!attachments.attachable) return null;
  const files = attachments.allow.files;
  return (
    <>
      <Input
        ref={picker}
        type="file"
        accept={files ? undefined : IMAGE_TYPES.join(",")}
        multiple
        className="hidden"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          void attachments.add([...(e.target.files ?? [])]);
          e.target.value = "";
        }}
      />
      <Tooltip>
        <TooltipTrigger asChild>
          <InputGroupButton
            size="icon-xs"
            aria-label={files ? "Attach files" : "Add images"}
            disabled={disabled}
            onClick={() => picker.current?.click()}
          >
            {files ? <PaperclipIcon /> : <ImagePlusIcon />}
          </InputGroupButton>
        </TooltipTrigger>
        <TooltipContent>
          {files
            ? "Attach images or files (or paste or drop them)"
            : "Add images (or paste or drop them)"}
        </TooltipContent>
      </Tooltip>
    </>
  );
}

export function ContextChips({
  draft,
  window,
  disabled = false,
}: {
  draft: ContextDraft;
  /** The session's context window, for the budget; omit where there is none (a room). */
  window?: { usedTokens: number; maxTokens: number } | null;
  disabled?: boolean;
}) {
  const kinds = useContextKinds();
  const [failed, setFailed] = useState<string | null>(null);
  if (draft.chips.length === 0) return null;
  const { free } = contextBudget(draft.tokens, window);
  const act = (work: Promise<void>) => {
    setFailed(null);
    work.catch((error: unknown) =>
      setFailed(error instanceof Error ? error.message : String(error)),
    );
  };
  return (
    <div
      role="group"
      className="flex w-full flex-wrap items-center gap-1.5"
      aria-label="Attached context"
    >
      {draft.chips.map((chip) => {
        const key = optionKey(chip.option);
        const size = chip.sizes ? formatTokens(chip.sizes[chip.mode]) : "…";
        const kind = kindOf(kinds, chip.option.kind);
        const label = chip.skip
          ? "Skipped"
          : chip.found === false
            ? "Not found"
            : kind?.modes && chip.mode === (kind.defaultMode ?? "brief")
              ? // A kind's own default mode needs no tag: "Lines · 128" would read as 128 lines.
                `~${size} tok`
              : `${modeLabel(kind, chip.mode)} · ${size}`;
        return (
          <span
            key={key}
            className={cn(
              CHIP_FRAME,
              chip.found === false && "border-dashed text-muted-foreground",
              chip.skip && "border-dashed opacity-60",
            )}
          >
            {chip.pinned ? (
              <PinIcon
                className="size-3 shrink-0 text-muted-foreground"
                aria-label="Pinned to this chat"
              />
            ) : null}
            <span className="max-w-56 min-w-0 truncate">
              <ItemLabel option={chip.option} icon={kind?.icon} />
            </span>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={disabled}
                  className="h-6 px-1.5 text-xs text-muted-foreground"
                  aria-label={
                    chip.skip
                      ? `${chip.option.title} is skipped for this message`
                      : `How ${chip.option.title} goes: ${modeLabel(kind, chip.mode)}, about ${size} tokens`
                  }
                >
                  {label}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-64">
                <DropdownMenuLabel>
                  {chip.pinned ? "Pinned: goes with every message" : "What goes with the message"}
                </DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={chip.mode}
                  onValueChange={(v) => draft.setMode(key, v as ContextMode)}
                >
                  {modesFor(kind, chip.pinned).map((m) => (
                    <DropdownMenuRadioItem key={m.mode} value={m.mode}>
                      <span className="flex flex-col">
                        <span>
                          {m.label}
                          {chip.sizes ? (
                            <span className="text-muted-foreground">
                              {" "}
                              · {formatTokens(chip.sizes[m.mode])}
                            </span>
                          ) : null}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {chip.pinned && m.mode !== "changes" ? `${m.hint}, this message` : m.hint}
                        </span>
                      </span>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
                {chip.pinned ? (
                  <>
                    <DropdownMenuSeparator />
                    {chip.skip ? (
                      <DropdownMenuItem onSelect={() => draft.include(key)}>
                        <CheckIcon />
                        Include in this message
                      </DropdownMenuItem>
                    ) : (
                      <DropdownMenuItem onSelect={() => draft.remove(key)}>
                        <XIcon />
                        Skip this message
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem onSelect={() => act(draft.unpin(chip.option))}>
                      <PinOffIcon />
                      Unpin from this chat
                    </DropdownMenuItem>
                  </>
                ) : draft.canPin(chip.option) ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => act(draft.pin(chip.option))}>
                      <PinIcon />
                      Keep in this chat
                    </DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
            {chip.skip ? null : (
              <Button
                variant="ghost"
                size="icon-xs"
                className="size-6"
                disabled={disabled}
                aria-label={
                  chip.pinned
                    ? `Skip ${chip.option.title} for this message`
                    : `Remove ${chip.option.title}`
                }
                onClick={() => draft.remove(key)}
              >
                <XIcon />
              </Button>
            )}
          </span>
        );
      })}
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="text-xs text-muted-foreground tabular-nums" tabIndex={0}>
            ~{formatTokens(draft.tokens)}
            {free !== null ? ` of ${formatTokens(free)} free` : ""}
          </span>
        </TooltipTrigger>
        <TooltipContent>
          About {draft.tokens.toLocaleString()} tokens of context go with this message
          {free !== null ? `; ${free.toLocaleString()} are free in this session` : ""}.
        </TooltipContent>
      </Tooltip>
      {failed ? <span className="text-xs text-status-danger">{failed}</span> : null}
    </div>
  );
}

/**
 * Asks before a large send: the chips' tokens above a quarter of the free
 * context (20k when unknown). Renders nothing otherwise.
 */
export function ContextBudgetAsk({
  draft,
  window,
  onSend,
  onCancel,
}: {
  draft: ContextDraft;
  window?: { usedTokens: number; maxTokens: number } | null;
  onSend: () => void;
  onCancel: () => void;
}) {
  const { free } = contextBudget(draft.tokens, window);
  const hasFull = draft.chips.some((c) => c.mode === "full" && offersBrief(c.option));
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-2 rounded-md bg-status-warning-soft px-2 py-1.5 text-sm text-status-warning"
    >
      <span className="min-w-0 flex-1">
        This context adds about {formatTokens(draft.tokens)} tokens
        {free !== null
          ? `, ${Math.round((draft.tokens / Math.max(free, 1)) * 100)}% of the free context`
          : ""}
        .
      </span>
      {hasFull ? (
        <Button size="xs" variant="outline" onClick={() => draft.allBrief()}>
          Use Brief
        </Button>
      ) : null}
      <Button size="xs" variant="outline" onClick={onSend}>
        Send anyway
      </Button>
      <Button size="xs" variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}

// ---- Rows ---------------------------------------------------------------------------

function OptionRow({
  option,
  kinds,
  checked,
}: {
  option: ContextOption;
  kinds: readonly ContextKind[];
  checked: boolean;
}) {
  const Icon = kindOf(kinds, option.kind)?.icon ?? PaperclipIcon;
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <span
        aria-hidden
        className={cn(
          "flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-input",
          checked && "border-primary bg-primary text-primary-foreground",
        )}
      >
        {checked ? <CheckIcon className="size-3" /> : null}
      </span>
      <Icon className="text-muted-foreground" />
      <span className="min-w-0 truncate" title={option.title}>
        {option.title}
      </span>
      {option.detail ? (
        <span
          className="min-w-0 shrink truncate text-xs text-muted-foreground"
          title={option.detail}
        >
          {option.detail}
        </span>
      ) : null}
    </span>
  );
}

function FileRow({ path, dir }: { path: string; dir: boolean }) {
  const Icon = dir ? FolderIcon : FileIcon;
  return (
    <>
      <Icon className="text-muted-foreground" />
      <span className="min-w-0 truncate" title={path}>
        {path}
      </span>
    </>
  );
}

/** Rows grouped under their headings, in order. */
function grouped(
  items: readonly PickItem[],
): { group: string; rows: { item: PickItem; at: number }[] }[] {
  const out: { group: string; rows: { item: PickItem; at: number }[] }[] = [];
  items.forEach((item, at) => {
    const last = out.at(-1);
    if (last?.group === item.group) last.rows.push({ item, at });
    else out.push({ group: item.group, rows: [{ item, at }] });
  });
  return out;
}

/**
 * A composer's @ menu rows: items (a check shows what is picked already) and
 * files, grouped. Row `i` has the value `option-<i>`, as the composer's own
 * keyboard handling counts them.
 */
export function ContextResults({
  items,
  draft,
  onPick,
}: {
  items: readonly PickItem[];
  draft: ContextDraft;
  onPick: (item: PickItem) => void;
}) {
  const kinds = useContextKinds();
  return (
    <>
      {grouped(items).map(({ group, rows }) => (
        <CommandGroup key={`${group}-${rows[0]!.at}`} heading={group}>
          {rows.map(({ item, at }) => (
            <CommandItem
              key={at}
              value={`option-${at}`}
              onSelect={() => onPick(item)}
              onMouseDown={(e) => e.preventDefault()}
            >
              {item.type === "option" ? (
                <OptionRow option={item.option} kinds={kinds} checked={draft.has(item.option)} />
              ) : (
                <FileRow path={item.path} dir={item.dir} />
              )}
            </CommandItem>
          ))}
        </CommandGroup>
      ))}
    </>
  );
}

// ---- Pick mode ----------------------------------------------------------------------

export type ContextPick = {
  /** True while this composer picks. */
  picking: boolean;
  /** The Context button's click: on, or off again. */
  toggle: () => void;
  /** Ends it (a send does). */
  stop: () => void;
  /** The live region that announces it, and the tip on the item under the pointer: render once. */
  status: ReactNode;
};

const said = (title: string, result: PickResult, count: number) =>
  result === "full"
    ? `${CONTEXT_ITEMS_MAX} items is the most one message carries; remove one to add another.`
    : `${result === "added" ? "Added" : "Removed"} ${title}. ${count} picked.`;

/**
 * A composer's pick mode (docs/specs/context-picker.md 1): the Context button
 * switches it on, then a click (or Enter or Space) on any item dev-hub shows
 * adds it as a chip, or removes it; an item with text to insert (a file) puts it in the text.
 * Esc, the button again or `stop` ends it. Mark the composer's root with
 * `PICK_KEEP` so its own controls work meanwhile.
 */
export function useContextPick({
  draft,
  scope,
  onInsert,
}: {
  draft: ContextDraft;
  scope: MentionScope;
  /**
   * An item that carries text to insert (a file's `@path`) was picked: the text
   * goes into the message. Without it such items aren't pickable here; they go
   * only into a composer of their own project.
   */
  onInsert?: (text: string) => void;
}): ContextPick {
  const kinds = useContextKinds();
  const latest = useRef({ draft, scope, onInsert, kinds });
  latest.current = { draft, scope, onInsert, kinds };
  const [session] = useState<PickSession>(() => ({
    // The chat this composer is: a view's "Add to chat" goes here while it picks.
    get target() {
      const { chat, label, project } = latest.current.draft;
      return chat ? { chat, label: label || chat.id, ...(project ? { project } : {}) } : undefined;
    },
    accepts: (o) => {
      const { scope, onInsert, kinds } = latest.current;
      if (o.insert !== undefined) {
        return !!onInsert && !!scope.project && o.params?.project === scope.project;
      }
      return kinds.some((k) => k.kind === o.kind);
    },
    has: (o) => o.insert === undefined && latest.current.draft.has(o),
    toggle: (o) => {
      const { draft, onInsert } = latest.current;
      if (o.insert !== undefined) {
        onInsert?.(o.insert);
        return "added";
      }
      if (draft.has(o)) {
        draft.remove(optionKey(o));
        return "removed";
      }
      return draft.add(o) ? "added" : "full";
    },
  }));
  const picking = usePicking() === session;
  const [hovered, setHovered] = useState<ContextOption | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [announced, announce] = useState("");
  const watch = useRef<{ refresh: () => void } | null>(null);
  const count = useRef(draft.chips.length);
  count.current = draft.chips.length;

  useEffect(() => {
    if (!picking) return;
    announce(
      "Picking context: click an item, or Tab to it and press Enter, to attach it. Esc to finish.",
    );
    const watching = watchPicks(session, {
      kinds,
      onHover: setHovered,
      onHint: setReason,
      // The draft's count after this pick: one more or one less than before it.
      onPick: (o, result) =>
        announce(
          o.insert !== undefined
            ? `Added ${o.title} to the message.`
            : said(
                o.title,
                result,
                count.current + (result === "added" ? 1 : result === "removed" ? -1 : 0),
              ),
        ),
      onStop: () => stopPicking(session),
    });
    watch.current = watching;
    return () => {
      watch.current = null;
      watching.stop();
      setHovered(null);
      setReason(null);
      announce(`Finished picking context. ${count.current} picked.`);
    };
  }, [picking, session, kinds]);
  // A chip removed or added in the composer: the page's marks follow.
  useEffect(() => watch.current?.refresh(), [draft.chips]);
  // A composer that goes away stops its picking.
  useEffect(() => () => stopPicking(session), [session]);

  const status = (
    <>
      <span role="status" aria-live="polite" className="sr-only">
        {announced}
      </span>
      {picking && !hovered && reason
        ? createPortal(
            <div data-pick-tip aria-hidden>
              {reason}
            </div>,
            document.body,
          )
        : null}
      {picking && hovered
        ? createPortal(
            <div data-pick-tip aria-hidden>
              {hovered.insert === undefined && draft.has(hovered)
                ? `Remove ${hovered.title}`
                : hovered.detail
                  ? `${hovered.title} · ${hovered.detail}`
                  : hovered.title}
            </div>,
            document.body,
          )
        : null}
    </>
  );
  return {
    picking,
    toggle: () => (picking ? stopPicking(session) : startPicking(session)),
    stop: () => stopPicking(session),
    status,
  };
}

// ---- On a sent message --------------------------------------------------------------

/**
 * The items a sent message carried, as chips; Full and Link only say so.
 * "Show what went" opens the block itself: anyone can write one (an agent's
 * prompt too), so nothing the agent read stays hidden behind the chips.
 */
export function SentContext({
  items,
  block,
  className,
}: {
  items: readonly SentContextItem[];
  /** The block as the message carried it. */
  block: string;
  className?: string;
}) {
  const kinds = useContextKinds();
  const [shown, setShown] = useState(false);
  if (items.length === 0) return null;
  return (
    <div className={cn("flex max-w-full min-w-0 flex-col gap-1", className)}>
      <div
        className="flex flex-wrap items-center justify-[inherit] gap-1.5 text-sm"
        aria-label="Context sent"
      >
        <PaperclipIcon className="size-3.5 text-muted-foreground" aria-hidden />
        {items.map((item, i) => (
          <span key={i} className="inline-flex min-w-0 items-center gap-1">
            <ItemLabel
              option={{ ...item, title: item.title ?? item.target }}
              icon={kindOf(kinds, item.kind)?.icon}
            />
            {item.mode !== (kindOf(kinds, item.kind)?.defaultMode ?? "brief") ? (
              <span className="text-xs text-muted-foreground">
                {modeLabel(kindOf(kinds, item.kind), item.mode)}
              </span>
            ) : null}
          </span>
        ))}
        <Button
          variant="ghost"
          size="xs"
          className="h-6 px-1.5 text-xs text-muted-foreground"
          aria-expanded={shown}
          onClick={() => setShown((s) => !s)}
        >
          {shown ? "Hide what went" : "Show what went"}
        </Button>
      </div>
      {shown ? (
        <pre className="max-h-64 max-w-full overflow-auto rounded-md border border-border bg-muted/50 p-2 text-left text-xs whitespace-pre-wrap">
          {block}
        </pre>
      ) : null}
    </div>
  );
}
