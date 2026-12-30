// The room's composer (docs/specs/room-one-chat.md 5.3): a session's look and
// keys. A message goes to the lead unless the person picks one member (after @
// or on the recipient button) or everyone, for that one message. Context
// attaches as in a session (docs/specs/context-picker.md), and so do images
// and files (pasted, dropped or picked; T-123): each recipient gets the images
// inline and its own copy of each file. Above it, one line
// says why messages wait: the loop guard's pause, with Resume, or the usage
// limit.

import {
  atTrigger,
  callVerb,
  chatKey,
  contextBudget,
  errorText,
  openSettings,
  openView,
  PICK_KEEP,
  projectSettingsItem,
  SETTINGS_PROJECT_SETTINGS,
  useAttachments,
  useContextDraft,
  useContextSearch,
  useItem,
  useItemControl,
  useItemState,
  useKeptState,
  type ItemStore,
  type PickItem,
} from "@dev-hub/core/client";
import {
  AttachButton,
  AttachedDrafts,
  Button,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandList,
  ContextBudgetAsk,
  ContextChips,
  ContextResults,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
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
  useContextPick,
} from "@dev-hub/core/ui";
import {
  ArrowUpIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  ClockIcon,
  HandIcon,
  OctagonPauseIcon,
  PauseIcon,
  SquareDashedMousePointerIcon,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { ALL, LEAD, type Message, type Room } from "../contract.ts";
import { waitsForLimit } from "./apply.ts";
import { memberSessions, postToRoom, resumeRoom, useLimit } from "./data.ts";
import { dateTime, PersonAvatar } from "./MessageCard.tsx";
import { peopleOf } from "./people.ts";
import { useRoomRequests } from "./requests.tsx";
import { leadSessionOf } from "./signal.ts";

/**
 * Claude Code's /mcp, which a room answers itself as a session does (T-106,
 * the sessions feature's hub-commands.ts). The part id is sessions' MCP_PART.
 * A room's project is where its members work, a listed one: no user-wide fallback.
 */
const MCP_COMMAND = /^\s*\/mcp(?:\s+|$)/;
const MCP_PART = "sessions.mcp";

/** Whom a message can go to, the lead first; those who left can't be asked. */
const recipientsOf = (room: Room): string[] => {
  const names = room.members.filter((m) => !m.removedAt).map((m) => m.name);
  return names.includes(LEAD) ? [LEAD, ...names.filter((n) => n !== LEAD)] : names;
};

/** Members an @query names, by the start of their name or of any part of it. */
const named = (names: readonly string[], query: string): string[] => {
  const q = query.toLowerCase();
  return names.filter((n) => n.startsWith(q) || n.split("-").some((part) => part.startsWith(q)));
};

/** Whom a text that starts with "@name " names, and how much of it says so. */
const leading = (text: string, people: readonly string[]) => {
  const [said, name] = /^@(\S+)\s/.exec(text) ?? [];
  if (!said || !name) return null;
  const to = name.toLowerCase();
  if (people.includes(to)) return { to, length: said.length };
  return (to === "everyone" || to === "all") && people.length > 1
    ? { to: ALL, length: said.length }
    : null;
};

const searchProjectFiles = (projectId: string, query: string) =>
  callVerb<{ files: { path: string; kind: "file" | "dir" }[] }>("projects.files", {
    id: projectId,
    query,
    limit: 30,
  }).then((r) => r.files);

export function RoomComposer({ room }: { room: Room }) {
  const people = useMemo(() => recipientsOf(room), [room]);
  // A room from before T-67 may have no lead of its own: then it is everyone.
  const usual = people.includes(LEAD) ? LEAD : ALL;
  const who = useMemo(() => peopleOf(room), [room]);
  const chat = useMemo(() => ({ kind: "room" as const, id: room.id }), [room.id]);
  // The unsent post stays with the room while its view is gone (T-64).
  const [text, setText] = useKeptState(chatKey(chat), "text", "");
  // Whom it is for stays with it: null is the usual one.
  const [picked, setPicked] = useKeptState<string | null>(chatKey(chat), "to", null);
  const to = picked !== null && (picked === ALL || people.includes(picked)) ? picked : usual;
  const setTo = (name: string) => setPicked(name === usual ? null : name);
  // The lead's model and effort, where a session has its own; a member's is in the crew.
  const ModelControl = useItemControl("session");
  const leadSession = to === LEAD ? leadSessionOf(room) : null;
  const [modelError, setModelError] = useState<string>();
  const toLabel = to === ALL ? "everyone" : who(to).label;
  const [caret, setCaret] = useState(text.length);
  const [busy, setBusy] = useState(false);
  // Why a post failed stays with the text it gave back, also when the view was away (T-95).
  const [error, setError] = useKeptState<string | undefined>(chatKey(chat), "error", undefined);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLTextAreaElement>(null);
  const draft = useContextDraft({ chat, label: room.title, project: room.projectId });
  const attachments = useAttachments({
    keep: chatKey(chat),
    images: true,
    files: true,
  });
  const scope = useMemo(() => ({ project: room.projectId }), [room.projectId]);
  const files = useCallback(
    (query: string) => searchProjectFiles(room.projectId, query),
    [room.projectId],
  );

  // @ attaches context or writes a file's @path, as in a session's composer (context-picker.md 1).
  const trigger = atTrigger(text, caret);
  const menu = trigger && trigger.start !== dismissedAt && !busy ? trigger : null;
  const found = useContextSearch({
    query: menu?.query ?? "",
    scope,
    searchFiles: files,
    enabled: menu !== null,
  });
  // The room's members come first: @name asks one of them.
  const asked = menu?.query.toLowerCase() ?? "";
  const members = menu
    ? [
        ...named(
          people.filter((name) => name !== to),
          asked,
        ),
        // Everyone costs a turn each: only for who asks for it by its name.
        ...(asked !== "" &&
        ("everyone".startsWith(asked) || asked === "all") &&
        people.length > 1 &&
        to !== ALL
          ? [ALL]
          : []),
      ]
    : [];
  const everyoneCosts = `A turn for each of ${people.length}${people.includes(LEAD) ? ", the lead too" : ""}`;
  const count = menu ? members.length + found.items.length : 0;
  useEffect(() => setActive(0), [menu?.query]);

  const replaceTrigger = (insert: string) => {
    if (!menu) return;
    const before = text.slice(0, menu.start);
    let after = text.slice(menu.end);
    // No double space where an @query gave way to a chip or a file's @path.
    const spaced = insert === "" ? before === "" || /\s$/.test(before) : insert.endsWith(" ");
    if (spaced && after.startsWith(" ")) after = after.slice(1);
    const next = before + insert + after;
    setDismissedAt(null);
    setText(next);
    setCaret(menu.start + insert.length);
    requestAnimationFrame(() =>
      box.current?.setSelectionRange(menu.start + insert.length, menu.start + insert.length),
    );
  };
  const pickMember = (name: string) => {
    setTo(name);
    // Within a sentence the name is one of its words: it stays.
    const first = menu === null || text.slice(0, menu.start).trim() === "";
    replaceTrigger(first ? "" : `@${name === ALL ? "everyone" : name} `);
    box.current?.focus();
  };
  const pick = (item: PickItem) => {
    if (item.type === "option") {
      draft.add(item.option);
      replaceTrigger("");
    } else {
      const path = /\s/.test(item.path) ? `"${item.path}"` : item.path;
      replaceTrigger(item.dir ? `@${path}` : `@${path} `);
    }
    box.current?.focus();
  };
  const insertText = (picked: string) => {
    const before = text.slice(0, caret);
    const pad = before && !/\s$/.test(before) ? " " : "";
    setText(`${before}${pad}${picked} ${text.slice(caret)}`);
  };

  // The Context button's pick mode: click items anywhere to attach them (context-picker.md 1).
  const picker = useContextPick({ draft, scope, onInsert: insertText });

  const canSend =
    !busy && (text.trim() !== "" || attachments.count > 0 || draft.chips.some((c) => !c.pinned));
  // A room has no one context window: a send over 20k tokens of context asks first.
  const [asking, setAsking] = useState(false);
  const send = (confirmed = false) => {
    if (!canSend) return;
    // /mcp opens the room's project's MCP servers, as in a session (T-106).
    const command = MCP_COMMAND.exec(text);
    if (command) {
      openSettings(SETTINGS_PROJECT_SETTINGS, projectSettingsItem(room.projectId, MCP_PART));
      // What followed /mcp stays in the box, so nothing typed is lost.
      setText(text.slice(command[0].length));
      setCaret(0);
      setDismissedAt(null);
      return;
    }
    if (!confirmed && draft.chips.length > 0 && contextBudget(draft.tokens, null).large) {
      setAsking(true);
      return;
    }
    setAsking(false);
    picker.stop();
    setBusy(true);
    setError(undefined);
    const written = text;
    const sentTo = picked;
    const out = attachments.take();
    // The box is free for the next message at once; what wasn't sent comes back.
    setText("");
    setCaret(0);
    setPicked(null);
    setDismissedAt(null);
    const giveBack = () => {
      setText((now) => (now.trim() === "" ? written : `${written}\n\n${now}`));
      setPicked(sentTo);
      out.restore();
    };
    const fits = confirmed ? undefined : (tokens: number) => !contextBudget(tokens, null).large;
    draft
      // A post to one member leaves the room's record as it was: the lead still gets the changes.
      .take(written.trim(), fits, { record: to === LEAD || to === ALL })
      .then((taken) => {
        if (!taken) {
          giveBack();
          setBusy(false);
          setAsking(true);
          return;
        }
        return postToRoom(room, to, taken.text, out).then(
          () => setBusy(false),
          (err: unknown) => {
            taken.restore();
            throw err;
          },
        );
      })
      .catch((err: unknown) => {
        giveBack();
        setBusy(false);
        setError(errorText(err));
      });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (menu) {
      if (e.key === "Escape") {
        e.preventDefault();
        setDismissedAt(menu.start);
        return;
      }
      if (count > 0 && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        e.preventDefault();
        setActive((i) => (i + (e.key === "ArrowDown" ? 1 : count - 1)) % count);
        return;
      }
      if (count > 0 && (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey))) {
        e.preventDefault();
        const at = Math.min(active, count - 1);
        if (at < members.length) pickMember(members[at]!);
        else pick(found.items[at - members.length]!);
        return;
      }
    }
    if (e.key !== "Enter" || e.shiftKey) return;
    e.preventDefault();
    send();
  };
  const write = (value: string, at: number) => {
    // Esc turns the menu off for one @, not for the next one at its place.
    if (atTrigger(value, at)?.start !== dismissedAt) setDismissedAt(null);
    // "@critic " at the start, typed or pasted, asks that member, as a pick from the menu does.
    const lead = value.length > text.length ? leading(value, people) : null;
    if (lead) {
      const rest = value.slice(lead.length);
      const caretAt = Math.max(0, at - lead.length);
      setTo(lead.to);
      setText(rest);
      setCaret(caretAt);
      requestAnimationFrame(() => box.current?.setSelectionRange(caretAt, caretAt));
      return;
    }
    setText(value);
    setCaret(at);
    // The text it was about is gone.
    if (value.trim() === "") setError(undefined);
  };

  // The highlighted row: scrolled into view, and named to assistive tech.
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const [activeDomId, setActiveDomId] = useState<string>();
  useEffect(() => {
    const row = list.current?.querySelector("[data-slot=command-item][data-selected=true]");
    row?.scrollIntoView?.({ block: "nearest" });
    setActiveDomId(row?.id || undefined);
  });

  return (
    <div {...{ [PICK_KEEP]: "" }} className="@container/composer flex flex-col gap-2">
      {picker.status}
      <Popover open={menu !== null}>
        <PopoverAnchor asChild>
          <div
            {...attachments.dropTarget}
            className={cn("rounded-lg", attachments.dragging && "ring-3 ring-ring/50")}
          >
            <InputGroup>
              {(draft.chips.length > 0 || attachments.count > 0) && (
                <InputGroupAddon align="block-start" className="flex-wrap justify-start gap-2">
                  <ContextChips draft={draft} disabled={busy} />
                  <AttachedDrafts
                    attachments={attachments}
                    fileNote="Each member you write to gets its own copy of this file and its path, not the content. Changing the original later changes nothing."
                    onRemoved={() => box.current?.focus()}
                  />
                </InputGroupAddon>
              )}
              <InputGroupTextarea
                ref={box}
                data-pane-focus
                aria-label={`Message ${to === LEAD ? "the lead" : toLabel}`}
                role="combobox"
                aria-expanded={menu !== null}
                aria-controls={menu ? listId : undefined}
                aria-activedescendant={menu ? activeDomId : undefined}
                aria-autocomplete="list"
                placeholder={
                  to === LEAD ? "Message the lead… (@name asks one member)" : `Message ${toLabel}…`
                }
                className="max-h-60 min-h-16"
                value={text}
                onChange={(e) =>
                  write(e.target.value, e.target.selectionStart ?? e.target.value.length)
                }
                onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
                onKeyDown={onKeyDown}
                onPaste={attachments.onPaste}
              />
              <InputGroupAddon align="block-end" className="flex-wrap gap-1">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <InputGroupButton variant="outline" className="max-w-48" disabled={busy}>
                      <PersonAvatar person={who(to)} size="sm" />
                      <span className="truncate">To {toLabel}</span>
                      <ChevronDownIcon />
                    </InputGroupButton>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="start"
                    className="w-64"
                    onCloseAutoFocus={(e) => {
                      e.preventDefault();
                      box.current?.focus();
                    }}
                  >
                    <DropdownMenuRadioGroup value={to} onValueChange={setTo}>
                      {people.map((name) => (
                        <DropdownMenuRadioItem key={name} value={name}>
                          <PersonAvatar person={who(name)} size="sm" />
                          <span className="truncate">{who(name).label}</span>
                        </DropdownMenuRadioItem>
                      ))}
                      {people.length > 1 && (
                        <>
                          <DropdownMenuSeparator />
                          <DropdownMenuRadioItem value={ALL}>
                            <span className="flex flex-col">
                              <span>Everyone</span>
                              <span className="text-xs text-muted-foreground">{everyoneCosts}</span>
                            </span>
                          </DropdownMenuRadioItem>
                        </>
                      )}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
                <AttachButton attachments={attachments} />
                <Tooltip>
                  <TooltipTrigger asChild>
                    <InputGroupButton
                      variant={picker.picking ? "secondary" : "ghost"}
                      aria-label={
                        picker.picking ? "Picking context, Esc to finish" : "Pick context"
                      }
                      aria-pressed={picker.picking}
                      disabled={busy}
                      onClick={picker.toggle}
                    >
                      <SquareDashedMousePointerIcon />
                      <span className="hidden @md/composer:inline">
                        {picker.picking ? "Picking context… Esc to finish" : "Context"}
                      </span>
                    </InputGroupButton>
                  </TooltipTrigger>
                  <TooltipContent>
                    {picker.picking
                      ? "Click items anywhere to attach or remove them; Esc to finish"
                      : "Pick context: click tickets, sessions, rooms, pages or files to attach them (or type @)"}
                  </TooltipContent>
                </Tooltip>
                {ModelControl && leadSession && (
                  <ModelControl
                    key={leadSession}
                    id={leadSession}
                    whose="The lead"
                    onError={setModelError}
                  />
                )}
                <InputGroupButton
                  variant="default"
                  size="icon-xs"
                  className="ms-auto"
                  aria-label="Send"
                  disabled={!canSend}
                  onClick={() => send()}
                >
                  {busy ? <Spinner /> : <ArrowUpIcon />}
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
          </div>
        </PopoverAnchor>
        <PopoverContent
          side="top"
          align="start"
          collisionPadding={8}
          className="w-96 max-w-(--radix-popover-content-available-width) p-0"
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={(e) => {
            if (e.target instanceof Node && box.current?.contains(e.target)) return;
            if (menu) setDismissedAt(menu.start);
          }}
        >
          <Command
            shouldFilter={false}
            loop
            value={count > 0 ? optionValue(Math.min(active, count - 1), members) : ""}
          >
            <CommandList ref={list} id={listId} aria-label="Members, context and files">
              {members.length > 0 && (
                <CommandGroup heading="Ask in the room">
                  {members.map((name) => (
                    <CommandItem
                      key={name}
                      value={`member-${name}`}
                      onSelect={() => pickMember(name)}
                      onMouseDown={(e) => e.preventDefault()}
                    >
                      <PersonAvatar person={who(name)} size="sm" />
                      {name === ALL ? (
                        <>
                          <span className="shrink-0">Everyone</span>
                          <span className="min-w-0 truncate text-xs text-muted-foreground">
                            {everyoneCosts}
                          </span>
                        </>
                      ) : (
                        <span className="truncate">{who(name).label}</span>
                      )}
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}
              {found.items.length > 0 ? (
                <ContextResults items={found.items} draft={draft} onPick={pick} />
              ) : members.length === 0 ? (
                <CommandEmpty className="py-3 text-muted-foreground">
                  {found.error ?? (found.loading ? "Searching…" : "Nothing matches")}
                </CommandEmpty>
              ) : null}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {asking && (
        <ContextBudgetAsk
          draft={draft}
          onSend={() => send(true)}
          onCancel={() => setAsking(false)}
        />
      )}
      {/* Under the box, not in its toolbar: an empty box is dimmed, and the reason with it. */}
      {modelError && leadSession && (
        <p role="alert" className="text-sm text-status-danger">
          The lead's model and effort didn't change: {modelError}
        </p>
      )}
      {attachments.problems.length > 0 && (
        <p role="alert" className="text-sm text-status-danger">
          {attachments.problems.join(" ")}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-status-danger">
          Not sent: {error}
        </p>
      )}
    </div>
  );
}

/** A row's value in the @ menu: the members, then the context results as they number themselves. */
const optionValue = (at: number, members: readonly string[]) =>
  at < members.length ? `member-${members[at]}` : `option-${at - members.length}`;

/** Why messages wait, in one line over the composer; nothing while they go out. */
export function RoomNotice({ room, store }: { room: Room; store: ItemStore<Message> }) {
  const limit = useLimit();
  return (
    <>
      <LeadFailed room={room} />
      {room.status === "paused" ? (
        <PausedNotice room={room} stopped={Boolean(room.stoppedAt)} />
      ) : (
        // Only while Claude's limit holds: a message waits for an instant on every post.
        limit && <LimitNotice room={room} store={store} resetsAt={limit.resetsAt} />
      )}
    </>
  );
}

/**
 * The room needs the person, and its requests aren't on screen: in Show
 * everything they wait in the chat; a session whose request didn't load here
 * is answered in its own view.
 */
export function AsksNotice({ room, onChat }: { room: Room; onChat: (() => void) | null }) {
  const asks = useRoomRequests(room);
  const member = useWaiting(room);
  // A session waits a moment before its request arrives: that is no news.
  const missing = useHeld(member !== undefined && asks.length === 0);
  if (asks.length > 0 && onChat) {
    return (
      <NoticeLine
        text={
          asks.length === 1
            ? "A request waits for you in the chat"
            : `${asks.length} requests wait for you in the chat`
        }
        action="Back to the chat"
        onAction={onChat}
      />
    );
  }
  const id = member?.sessionId;
  if (!missing || !id) return null;
  return (
    <NoticeLine
      text={`${member.name} needs you: answer in its session`}
      action="Open its session"
      onAction={() => openView({ kind: "session", params: { id } }, "right")}
    />
  );
}

function NoticeLine(props: { text: string; action: string; onAction: () => void }) {
  return (
    <div role="status" className="flex min-w-0 items-center gap-2 text-sm">
      <HandIcon aria-hidden className="size-4 shrink-0 text-status-waiting" />
      <span className="min-w-0 flex-1">{props.text}</span>
      <Button size="xs" variant="outline" onClick={props.onAction}>
        {props.action}
      </Button>
    </div>
  );
}

/** The first member whose session waits for the person. */
function useWaiting(room: Room) {
  const { items } = useItemState(memberSessions);
  return room.members.find(
    (m) => !m.removedAt && m.sessionId && items.get(m.sessionId)?.status === "waiting",
  );
}

/** `on`, once it has held for a second and a half. */
function useHeld(on: boolean): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => setHeld(true), 1500);
    return () => {
      clearTimeout(timer);
      setHeld(false);
    };
  }, [on]);
  return held;
}

/** The one the person talks to has stopped: its session says why. */
function LeadFailed({ room }: { room: Room }) {
  const id = leadSessionOf(room);
  const lead = useItem(memberSessions, id ?? "");
  if (!id || lead?.status !== "error") return null;
  return (
    <div role="status" className="flex min-w-0 items-center gap-2 text-sm">
      <CircleAlertIcon aria-hidden className="size-4 shrink-0 text-status-danger" />
      <span className="min-w-0 flex-1">The lead's session failed</span>
      <Button
        size="xs"
        variant="outline"
        onClick={() => openView({ kind: "session", params: { id } }, "right")}
      >
        Open its session
      </Button>
    </div>
  );
}

/** A paused room's line: the loop guard's count, or the person's own stop (T-118). */
function PausedNotice({ room, stopped }: { room: Room; stopped: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const resume = () => {
    setBusy(true);
    setError(undefined);
    resumeRoom(room).then(
      () => setBusy(false),
      (err: unknown) => {
        setBusy(false);
        setError(errorText(err));
      },
    );
  };
  return (
    <div role="status" className="flex min-w-0 items-center gap-2 text-sm">
      {stopped ? (
        <OctagonPauseIcon aria-hidden className="size-4 shrink-0 text-status-waiting" />
      ) : (
        <PauseIcon aria-hidden className="size-4 shrink-0 text-status-warning" />
      )}
      <span
        className="min-w-0 flex-1"
        title={
          stopped
            ? "Every turn was interrupted. Your message reaches the members you address before anything posted since; Resume goes on without one."
            : "New messages wait. Resume, or write to the room, and they go out in order."
        }
      >
        {stopped
          ? "Stopped. Waiting messages were dropped; yours goes out first."
          : `Paused after ${room.sincePerson} messages without you. New ones wait.`}
        {error && <span className="block text-status-danger">{error}</span>}
      </span>
      <Button size="xs" variant="outline" disabled={busy} onClick={resume}>
        {busy && <Spinner />}
        Resume
      </Button>
    </div>
  );
}

function LimitNotice(props: { room: Room; store: ItemStore<Message>; resetsAt: string }) {
  // Every change: a delivery that stops waiting ends the line.
  const { ids, items } = useItemState(props.store);
  const messages = ids.flatMap((id) => items.get(id) ?? []);
  if (!waitsForLimit(props.room, messages)) return null;
  return (
    <p role="status" className="flex items-center gap-2 text-sm">
      <ClockIcon aria-hidden className="size-4 shrink-0 text-status-warning" />
      Claude's usage limit: messages go out at {dateTime(props.resetsAt)}
    </p>
  );
}
