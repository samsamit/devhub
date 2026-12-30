// The message box under a transcript, as in Claude Code: Enter sends,
// Shift+Enter adds a line, / opens the project's commands and skills (past
// the message's start, its skills alone), @ its files, and images (and, where
// the chat takes them, any other file, sent to Claude as a copy's path) can be
// pasted, dropped or picked. While Claude works a status row offers Interrupt
// (also Esc) and Stop, and messages can still be sent: Claude reads them once
// its running tool calls finish.

import {
  contextBudget,
  errorText,
  PICK_KEEP,
  chatKey,
  useContextDraft,
  useKeptState,
  useContextSearch,
  type ContextChat,
  type MentionScope,
  type PickItem,
} from "@dev-hub/core/client";
import {
  AttachmentChip,
  Button,
  Command,
  ContextBudgetAsk,
  ContextChips,
  ContextResults,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandList,
  Input,
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
  Popover,
  PopoverAnchor,
  PopoverContent,
  Spinner,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  cn,
  useContextPick,
} from "@dev-hub/core/ui";
import {
  ArrowUpIcon,
  FileIcon,
  FileTextIcon,
  ImagePlusIcon,
  PaperclipIcon,
  SquareDashedMousePointerIcon,
  InfoIcon,
  PowerIcon,
  SlashIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import {
  activeTrigger,
  applyCompletion,
  base64Of,
  completionText,
  fileSizeText,
  sortAttachments,
  filterCommands,
  type CommandOption,
  type FileOption,
} from "../composer.ts";
import { IMAGE_TYPES } from "../../chat.ts";
import { caretPoint } from "./caret.ts";

/** An image as it goes out with a message. */
export type ComposerImage = { name: string; mediaType: string; data: string };

/** Any other file as it goes out: its name and bytes; dev-hub keeps a copy and Claude gets its path. */
export type ComposerFile = { name: string; data: string };

type Draft = ComposerImage & { key: string; dataUrl: string };
const noDrafts: Draft[] = [];
type FileDraft = ComposerFile & { key: string; size: number; type: string };
const noFiles: FileDraft[] = [];
/** Types a chip shows a text icon for. */
const TEXTUAL = /^(text\/|application\/(json|xml|yaml|x-yaml|toml|javascript|typescript|x-sh))/;

export type ComposerProps = {
  /** A rejected promise puts the text, images and files back. */
  /** `files` comes only where the chat takes them (`files`). */
  onSend: (
    text: string,
    images: ComposerImage[],
    files?: ComposerFile[],
  ) => Promise<unknown> | void;
  /** True while a send is in flight: input and Send are disabled. */
  sending?: boolean;
  /** True while Claude works on a turn: shows the status row. */
  working?: boolean;
  /** Replaces the default "Claude is working…" text. */
  status?: ReactNode;
  /** Ends the current turn and keeps the session (Esc). */
  onInterrupt?: () => void;
  /**
   * Ends the session's `claude` process: in the status row while Claude works,
   * else in the bottom bar (an idle session whose process is still up).
   */
  onStop?: () => void;
  /** E.g. a read-only subagent transcript. */
  disabled?: boolean;
  placeholder?: string;
  /** The project's commands and skills, for the / menu; omit to turn it off. */
  loadCommands?: () => Promise<CommandOption[]>;
  /**
   * Runs a message that starts with one of dev-hub's own commands (e.g. /mcp) in
   * place of sending it, and returns the text to leave in the box (what followed
   * the command); null sends the message as usual. Images and context stay.
   */
  runCommand?: (text: string) => string | null;
  /** The project's files matching a query, for the @ menu; omit to turn it off. */
  searchFiles?: (query: string) => Promise<FileOption[]>;
  /** Whether images can go along (default true). */
  images?: boolean;
  /** Whether any other file can go along, as a copy whose path Claude gets (default false). */
  files?: boolean;
  /** Shift+Tab in the message box, e.g. cycling the permission mode as in Claude Code. */
  onShiftTab?: () => void;
  /** Controls in the bottom bar, e.g. the model and effort picker. */
  toolbar?: ReactNode;
  /** Shown right beside Send, e.g. the context meter. */
  beforeSend?: ReactNode;
  /** Where the chat is (its project), for the context picker and its suggestions. */
  scope?: MentionScope;
  /** The session's context window, for the attached context's budget. */
  contextWindow?: { usedTokens: number; maxTokens: number } | null;
  /** The chat this composer sends to, for the items pinned to it (page-context.md 3). */
  chat?: ContextChat;
  /** The chat's name, for a file view's "Add to <chat>" (context-picker.md 4). */
  chatName?: string;
  /** Whether the person can attach context (default true): the Context button and @. */
  context?: boolean;
  /** The textarea's label for assistive tech. */
  label?: string;
  /** Focus the message box when it mounts, e.g. in a new, empty chat. */
  autoFocus?: boolean;
  className?: string;
};

type Options =
  | { kind: "command"; loading: boolean; error?: string; items: CommandOption[] }
  | { kind: "mention"; loading: boolean; error?: string; items: PickItem[] };

let draftKeys = 0;

function readDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(reader.error ?? new Error("couldn't read the image"));
    reader.readAsDataURL(file);
  });
}

export function Composer({
  onSend,
  sending = false,
  working = false,
  status,
  onInterrupt,
  onStop,
  disabled = false,
  placeholder = "Message Claude…",
  loadCommands,
  runCommand,
  searchFiles,
  images: imagesAllowed = true,
  files: filesAllowed = false,
  onShiftTab,
  toolbar,
  beforeSend,
  scope,
  contextWindow,
  chat,
  chatName,
  context: contextOn = true,
  label = "Message",
  autoFocus = false,
  className,
}: ComposerProps) {
  // Unsent text and images stay with the chat while its view is gone (T-64).
  const keep = chatKey(chat);
  const [text, setText] = useKeptState(keep, "text", "");
  const [caret, setCaret] = useState(text.length);
  const [drafts, setDrafts] = useKeptState<Draft[]>(keep, "images", noDrafts);
  const [fileDrafts, setFileDrafts] = useKeptState<FileDraft[]>(keep, "files", noFiles);
  const attachable = imagesAllowed || filesAllowed;
  const [problems, setProblems] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const [options, setOptions] = useState<Options | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const pendingCaret = useRef<number | null>(null);
  const listId = useId();
  const draft = useContextDraft({
    chat: contextOn ? chat : undefined,
    label: chatName,
    project: scope?.project,
  });
  const [asking, setAsking] = useState(false);
  // While hub.context reads the chips for a send: no second send meanwhile.
  const [taking, setTaking] = useState(false);
  const where = useMemo(() => scope ?? {}, [scope]);

  const blocked = disabled || sending;
  const canSend =
    !blocked &&
    !taking &&
    (text.trim() !== "" ||
      drafts.length > 0 ||
      fileDrafts.length > 0 ||
      draft.chips.some((c) => !c.pinned));

  const trigger = useMemo(() => activeTrigger(text, caret), [text, caret]);
  const menuKind =
    trigger &&
    !blocked &&
    trigger.start !== dismissedAt &&
    (trigger.kind === "command" ? loadCommands : contextOn || searchFiles)
      ? trigger.kind
      : null;
  const query = menuKind ? trigger!.query : "";
  // A command runs only at the message's start; past it, /name is text that names a skill.
  const skillsOnly = menuKind === "command" && !trigger!.atStart;

  // The / menu: the project's commands, loaded each time it opens.
  const [commands, setCommands] = useState<{ items: CommandOption[]; error?: string } | null>(null);
  useEffect(() => {
    if (menuKind !== "command" || !loadCommands) return;
    let live = true;
    loadCommands().then(
      (items) => live && setCommands({ items }),
      (error: unknown) =>
        live &&
        setCommands((had) => ({
          items: had?.items ?? [],
          error: error instanceof Error ? error.message : String(error),
        })),
    );
    return () => {
      live = false;
    };
  }, [menuKind, loadCommands]);

  // The @ menu: what dev-hub knows and the project's files, matching what is typed.
  const picks = useContextSearch({
    query,
    scope: where,
    searchFiles,
    enabled: menuKind === "mention",
  });
  const pickItems = useMemo(
    () => (contextOn ? picks.items : picks.items.filter((i) => i.type === "file")),
    [picks.items, contextOn],
  );
  useEffect(() => {
    if (menuKind !== "mention") return;
    setOptions({ kind: "mention", loading: picks.loading, error: picks.error, items: pickItems });
  }, [menuKind, picks.loading, picks.error, pickItems]);

  useEffect(() => {
    if (menuKind !== "command") return;
    setOptions({
      kind: "command",
      loading: commands === null,
      error: commands?.error,
      items: filterCommands(commands?.items ?? [], query, { skillsOnly }),
    });
  }, [menuKind, query, commands, skillsOnly]);

  useEffect(() => setActive(0), [menuKind, query]);

  const shown = menuKind && options?.kind === menuKind ? options : null;
  const count = shown?.items.length ?? 0;
  const open = shown !== null;

  // The menu opens at the / or @ being completed: a point inside the frame, at that character.
  const frame = useRef<HTMLDivElement>(null);
  const [anchorAt, setAnchorAt] = useState({ left: 0, top: 0 });
  const anchorIndex = open ? trigger!.start : null;
  useLayoutEffect(() => {
    const el = box.current;
    const outer = frame.current;
    if (anchorIndex === null || !el || !outer) return;
    const point = caretPoint(el, anchorIndex);
    const at = el.getBoundingClientRect();
    const from = outer.getBoundingClientRect();
    // Kept within the box when the line has scrolled out of it.
    const top = Math.min(Math.max(point.top, 0), el.clientHeight);
    const left = Math.min(Math.max(point.left, 0), el.clientWidth);
    setAnchorAt({ left: at.left - from.left + left, top: at.top - from.top + top });
  }, [anchorIndex, text]);

  useLayoutEffect(() => {
    const el = box.current;
    if (el && pendingCaret.current !== null) {
      el.setSelectionRange(pendingCaret.current, pendingCaret.current);
      pendingCaret.current = null;
    }
  });

  // The highlighted row: scrolled into view, and named to assistive tech.
  const [activeDomId, setActiveDomId] = useState<string>();
  useEffect(() => {
    const row = list.current?.querySelector("[data-slot=command-item][data-selected=true]");
    row?.scrollIntoView?.({ block: "nearest" });
    setActiveDomId(row?.id || undefined);
  });

  const track = (event: SyntheticEvent<HTMLTextAreaElement>) =>
    setCaret(event.currentTarget.selectionStart ?? 0);

  const choose = (choice: CommandOption | PickItem) => {
    if (!trigger) return;
    // An item becomes a chip and its @query goes; a file is Claude Code's own @path.
    if ("type" in choice && choice.type === "option") draft.add(choice.option);
    const file: FileOption | null =
      "type" in choice && choice.type === "file"
        ? { path: choice.path, kind: choice.dir ? "dir" : "file" }
        : null;
    const insert =
      "type" in choice
        ? file
          ? completionText(trigger, file)
          : ""
        : completionText(trigger, choice);
    let next = applyCompletion(text, trigger, insert);
    // A chip takes the @query's place: no double space where it was.
    const before = text.slice(0, trigger.start);
    const after = text.slice(trigger.end);
    if (insert === "" && /\s$/.test(before) && after.startsWith(" ")) {
      next = { text: before + after.slice(1), caret: before.length };
    }
    setText(next.text);
    setCaret(next.caret);
    pendingCaret.current = next.caret;
    box.current?.focus();
  };

  const addFiles = async (list: File[]) => {
    if (!attachable || list.length === 0) return;
    const sorted = sortAttachments(
      {
        images: drafts.length,
        files: fileDrafts.length,
        fileBytes: fileDrafts.reduce((sum, f) => sum + f.size, 0),
      },
      list,
      { images: imagesAllowed, files: filesAllowed },
    );
    setProblems(sorted.problems);
    const read = async <T,>(file: File, make: (dataUrl: string) => T): Promise<T | null> => {
      try {
        return make(await readDataUrl(file));
      } catch {
        setProblems((had) => [...had, `Couldn't read ${file.name || "that file"}.`]);
        return null;
      }
    };
    const [images, others] = await Promise.all([
      Promise.all(
        sorted.images.map((file) =>
          read(file, (dataUrl): Draft => {
            const ext = file.type.split("/")[1] ?? "png";
            return {
              key: `draft-${++draftKeys}`,
              name: file.name || `pasted-${draftKeys}.${ext}`,
              mediaType: file.type,
              data: base64Of(dataUrl),
              dataUrl,
            };
          }),
        ),
      ),
      Promise.all(
        sorted.files.map((file) =>
          read(file, (dataUrl): FileDraft => ({
            key: `draft-${++draftKeys}`,
            name: file.name || `pasted-${draftKeys}`,
            size: file.size,
            type: file.type,
            data: base64Of(dataUrl),
          })),
        ),
      ),
    ]);
    const okImages = images.filter((d): d is Draft => d !== null);
    const okFiles = others.filter((d): d is FileDraft => d !== null);
    if (okImages.length > 0) setDrafts((had) => [...had, ...okImages]);
    if (okFiles.length > 0) setFileDrafts((had) => [...had, ...okFiles]);
  };

  /** Text an item picked in the context picker carries (a file's @path), at the caret. */
  const insertText = (picked: string) => {
    const before = text.slice(0, caret);
    const pad = before && !/\s$/.test(before) ? " " : "";
    const insert = `${pad}${picked} `;
    const next = before + insert + text.slice(caret);
    setText(next);
    setCaret(before.length + insert.length);
    pendingCaret.current = before.length + insert.length;
    box.current?.focus();
  };

  // The Context button's pick mode: click items anywhere to attach them (context-picker.md 1).
  const pick = useContextPick({
    draft,
    scope: where,
    onInsert: searchFiles ? insertText : undefined,
  });

  const send = (confirmed = false) => {
    if (!canSend) return;
    const left = runCommand?.(text) ?? null;
    if (left !== null) {
      setText(left);
      setCaret(0);
      pendingCaret.current = 0;
      setDismissedAt(null);
      return;
    }
    // A large attachment asks first (context-picker.md 2).
    if (!confirmed && draft.chips.length > 0 && contextBudget(draft.tokens, contextWindow).large) {
      setAsking(true);
      return;
    }
    setAsking(false);
    // A send ends pick mode (context-picker.md 1).
    pick.stop();
    const sent = text.trim();
    const sentDrafts = drafts;
    const sentFiles = fileDrafts;
    setText("");
    setCaret(0);
    setDrafts([]);
    setFileDrafts([]);
    setProblems([]);
    setDismissedAt(null);
    // The caller shows the error; text, images and context come back so nothing is lost.
    const restore = () => {
      setText((now) => (now.trim() ? `${sent}\n\n${now}` : sent));
      setDrafts((now) => [...sentDrafts, ...now]);
      setFileDrafts((now) => [...sentFiles, ...now]);
    };
    const out = sentDrafts.map(({ name, mediaType, data }) => ({ name, mediaType, data }));
    const outFiles = sentFiles.map(({ name, data }) => ({ name, data }));
    const go = (message: string, putBack: () => void) => {
      try {
        Promise.resolve(filesAllowed ? onSend(message, out, outFiles) : onSend(message, out)).catch(
          () => {
            restore();
            putBack();
          },
        );
      } catch {
        restore();
        putBack();
      }
    };
    if (draft.chips.length === 0) {
      go(sent, () => {});
      return;
    }
    setTaking(true);
    const fits = confirmed
      ? undefined
      : (tokens: number) => !contextBudget(tokens, contextWindow).large;
    draft.take(sent, fits).then(
      (taken) => {
        setTaking(false);
        if (!taken) {
          restore();
          setAsking(true);
          return;
        }
        go(taken.text, taken.restore);
      },
      (error: unknown) => {
        setTaking(false);
        restore();
        setProblems([`Couldn't read the attached context: ${errorText(error)}`]);
      },
    );
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (open) {
      if (event.key === "Escape") {
        event.preventDefault();
        setDismissedAt(trigger!.start);
        return;
      }
      if (count > 0 && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        event.preventDefault();
        setActive((i) => (i + (event.key === "ArrowDown" ? 1 : count - 1)) % count);
        return;
      }
      if (count > 0 && (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey))) {
        event.preventDefault();
        const choice = shown!.items[Math.min(active, count - 1)];
        if (choice) choose(choice);
        return;
      }
    }
    if (event.key === "Tab" && event.shiftKey && onShiftTab) {
      event.preventDefault();
      onShiftTab();
      return;
    }
    if (event.key === "Escape" && working && onInterrupt) {
      event.preventDefault();
      onInterrupt();
      return;
    }
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    send();
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...event.clipboardData.files].filter(
      (f) => filesAllowed || f.type.startsWith("image/"),
    );
    if (!attachable || files.length === 0) return;
    event.preventDefault();
    void addFiles(files);
  };

  const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");
  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!attachable || blocked || !hasFiles(event)) return;
    event.preventDefault();
    setDragging(true);
  };
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    setDragging(false);
    if (!attachable || blocked || !hasFiles(event)) return;
    event.preventDefault();
    void addFiles([...event.dataTransfer.files]);
  };

  const hints = [
    "Enter sends",
    "Shift+Enter adds a new line",
    ...(loadCommands ? ["/ for commands and skills"] : []),
    ...(contextOn ? ["@ attaches context or a file"] : searchFiles ? ["@ for files"] : []),
    ...(filesAllowed
      ? ["Paste or drop files: images go inline, other files as a copy Claude reads by path"]
      : imagesAllowed
        ? ["Paste or drop images"]
        : []),
    ...(onShiftTab ? ["Shift+Tab changes the permission mode"] : []),
    ...(working && onInterrupt ? ["Esc interrupts Claude"] : []),
  ];

  const activeValue = open && count > 0 ? `option-${Math.min(active, count - 1)}` : "";

  return (
    <div
      {...{ [PICK_KEEP]: "" }}
      className={cn("@container/composer flex flex-col gap-2", className)}
    >
      {pick.status}
      {working ? (
        <div
          className="flex min-h-7 flex-wrap items-center gap-2 text-sm text-muted-foreground"
          role="status"
        >
          <Spinner />
          <span className="min-w-0 flex-1 truncate">{status ?? "Claude is working…"}</span>
          {onInterrupt ? (
            <Button variant="outline" size="sm" onClick={onInterrupt}>
              <SquareIcon data-icon="inline-start" />
              Interrupt
              <kbd className="text-xs text-muted-foreground">Esc</kbd>
            </Button>
          ) : null}
          {onStop ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label="Stop session" onClick={onStop}>
                  <PowerIcon />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Stop session (ends its claude process)</TooltipContent>
            </Tooltip>
          ) : null}
        </div>
      ) : null}
      <Popover open={open}>
        <div
          ref={frame}
          onDragOver={onDragOver}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={cn("relative rounded-lg", dragging && "ring-3 ring-ring/50")}
        >
          <PopoverAnchor asChild>
            <span
              aria-hidden
              className="pointer-events-none absolute size-0"
              style={{ left: anchorAt.left, top: anchorAt.top }}
            />
          </PopoverAnchor>
          <InputGroup>
            {drafts.length > 0 || fileDrafts.length > 0 || draft.chips.length > 0 ? (
              <InputGroupAddon align="block-start" className="flex-wrap justify-start gap-2">
                <ContextChips draft={draft} window={contextWindow} disabled={blocked} />
                {drafts.map((d) => (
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
                      disabled={blocked}
                      onClick={() => {
                        setDrafts((had) => had.filter((x) => x.key !== d.key));
                        box.current?.focus();
                      }}
                    >
                      <XIcon />
                    </InputGroupButton>
                  </div>
                ))}
                {fileDrafts.map((f) => (
                  <AttachmentChip
                    key={f.key}
                    icon={TEXTUAL.test(f.type) ? FileTextIcon : FileIcon}
                    name={f.name}
                    detail={fileSizeText(f.size)}
                    tag="copy"
                    description="dev-hub keeps a copy of this file and sends Claude its path, not the content. Changing the original later changes nothing."
                    disabled={blocked}
                    onRemove={() => {
                      setFileDrafts((had) => had.filter((x) => x.key !== f.key));
                      box.current?.focus();
                    }}
                  />
                ))}
              </InputGroupAddon>
            ) : null}
            <InputGroupTextarea
              ref={box}
              data-pane-focus
              aria-label={label}
              autoFocus={autoFocus}
              role="combobox"
              aria-expanded={open}
              aria-controls={open ? listId : undefined}
              aria-activedescendant={open ? activeDomId : undefined}
              aria-autocomplete="list"
              placeholder={placeholder}
              value={text}
              disabled={blocked}
              onChange={(e) => {
                setText(e.target.value);
                setCaret(e.target.selectionStart ?? e.target.value.length);
              }}
              onSelect={track}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
              className="max-h-60 min-h-16"
            />
            <InputGroupAddon align="block-end" className="flex-wrap gap-1">
              {attachable ? (
                <>
                  <Input
                    ref={picker}
                    type="file"
                    accept={filesAllowed ? undefined : IMAGE_TYPES.join(",")}
                    multiple
                    className="hidden"
                    tabIndex={-1}
                    aria-hidden
                    onChange={(e) => {
                      void addFiles([...(e.target.files ?? [])]);
                      e.target.value = "";
                    }}
                  />
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <InputGroupButton
                        size="icon-xs"
                        aria-label={filesAllowed ? "Attach files" : "Add images"}
                        disabled={blocked}
                        onClick={() => picker.current?.click()}
                      >
                        {filesAllowed ? <PaperclipIcon /> : <ImagePlusIcon />}
                      </InputGroupButton>
                    </TooltipTrigger>
                    <TooltipContent>
                      {filesAllowed
                        ? "Attach images or files (or paste or drop them)"
                        : "Add images (or paste or drop them)"}
                    </TooltipContent>
                  </Tooltip>
                </>
              ) : null}
              {contextOn ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <InputGroupButton
                      size="xs"
                      variant={pick.picking ? "secondary" : "ghost"}
                      aria-label={pick.picking ? "Picking context, Esc to finish" : "Pick context"}
                      aria-pressed={pick.picking}
                      disabled={blocked}
                      onClick={pick.toggle}
                    >
                      <SquareDashedMousePointerIcon />
                      <span className="hidden @md/composer:inline">
                        {pick.picking ? "Picking context… Esc to finish" : "Context"}
                      </span>
                    </InputGroupButton>
                  </TooltipTrigger>
                  <TooltipContent>
                    {pick.picking
                      ? "Click items anywhere to attach or remove them; Esc to finish"
                      : "Pick context: click tickets, sessions, rooms, pages or files to attach them (or type @)"}
                  </TooltipContent>
                </Tooltip>
              ) : null}
              {toolbar}
              {onStop && !working ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <InputGroupButton size="icon-xs" aria-label="Stop session" onClick={onStop}>
                      <PowerIcon />
                    </InputGroupButton>
                  </TooltipTrigger>
                  <TooltipContent>
                    Stop session (ends its claude process; a message resumes it)
                  </TooltipContent>
                </Tooltip>
              ) : null}
              <Tooltip>
                <TooltipTrigger asChild>
                  <InputGroupButton size="icon-xs" aria-label="Keys in the message box">
                    <InfoIcon />
                  </InputGroupButton>
                </TooltipTrigger>
                <TooltipContent className="flex flex-col items-start">
                  {hints.map((hint) => (
                    <span key={hint}>{hint}</span>
                  ))}
                </TooltipContent>
              </Tooltip>
              <span className="ms-auto flex items-center gap-1">
                {beforeSend}
                <InputGroupButton
                  variant="default"
                  size="icon-xs"
                  aria-label="Send"
                  disabled={!canSend}
                  onClick={() => send()}
                >
                  {sending ? <Spinner /> : <ArrowUpIcon />}
                </InputGroupButton>
              </span>
            </InputGroupAddon>
          </InputGroup>
        </div>
        <PopoverContent
          side="top"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className="w-96 max-w-(--radix-popover-content-available-width) p-0"
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={(e) => {
            if (e.target instanceof Node && box.current?.contains(e.target)) return;
            if (trigger) setDismissedAt(trigger.start);
          }}
          onEscapeKeyDown={() => trigger && setDismissedAt(trigger.start)}
        >
          {shown ? (
            <Command
              shouldFilter={false}
              loop
              value={activeValue}
              onValueChange={(v) => {
                const i = Number(v.replace("option-", ""));
                if (Number.isInteger(i)) setActive(i);
              }}
            >
              <CommandList ref={list} id={listId} aria-label={menuLabel(shown.kind, skillsOnly)}>
                {shown.items.length === 0 ? (
                  <CommandEmpty className="py-3 text-muted-foreground">
                    {shown.error ??
                      (shown.loading
                        ? shown.kind === "command"
                          ? "Asking Claude Code for commands…"
                          : "Searching…"
                        : shown.kind === "mention"
                          ? "Nothing matches"
                          : skillsOnly
                            ? "No matching skill. Commands run only at the start of a message."
                            : "No matching command or skill")}
                  </CommandEmpty>
                ) : shown.kind === "mention" ? (
                  <ContextResults items={shown.items} draft={draft} onPick={choose} />
                ) : (
                  <CommandGroup heading={menuLabel(shown.kind, skillsOnly)}>
                    {shown.items.map((c, i) => (
                      <CommandItem
                        key={c.name}
                        value={`option-${i}`}
                        onSelect={() => choose(c)}
                        onMouseDown={(e) => e.preventDefault()}
                      >
                        <SlashIcon className="text-muted-foreground" />
                        <span className="shrink-0 font-medium">{c.name}</span>
                        {c.argumentHint ? (
                          <span className="shrink-0 text-xs text-muted-foreground">
                            {c.argumentHint}
                          </span>
                        ) : null}
                        <span
                          className="min-w-0 truncate text-xs text-muted-foreground"
                          title={c.description}
                        >
                          {c.description}
                        </span>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                )}
              </CommandList>
            </Command>
          ) : null}
        </PopoverContent>
      </Popover>
      {asking ? (
        <ContextBudgetAsk
          draft={draft}
          window={contextWindow}
          onSend={() => send(true)}
          onCancel={() => setAsking(false)}
        />
      ) : null}
      {problems.length > 0 ? (
        <p role="alert" className="text-sm text-destructive">
          {problems.join(" ")}
        </p>
      ) : null}
    </div>
  );
}

const menuLabel = (kind: "command" | "mention", skillsOnly: boolean) =>
  kind === "mention" ? "Context and files" : skillsOnly ? "Skills" : "Commands and skills";
