// The chats a page is linked to, on the page view's line (page-context.md 2):
// each one opens it and × unlinks it; "Link to a chat…" lists the project's
// sessions and rooms. Sessions and rooms are read through their own verbs (D8).

import { callVerb, errorText, Mention, openView } from "@dev-hub/core/client";
import {
  Button,
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@dev-hub/core/ui";
import { MessagesSquareIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { Chat } from "../contract.ts";
import type { PageItem } from "./apply.ts";

type ChatRow = Chat & { title: string; detail?: string };

/** The project's chats a page can be linked to: its top sessions and its rooms that aren't closed. */
async function loadChats(projectId: string): Promise<ChatRow[]> {
  const [sessions, rooms] = await Promise.all([
    callVerb<{
      sessions: {
        id: string;
        title: string;
        parentId?: string | null;
        status: string;
        archivedAt?: string | null;
      }[];
    }>("sessions.list", { projectId })
      .then((r) => r.sessions)
      .catch(() => []),
    callVerb<{ rooms: { id: string; title: string; status: string }[] }>("rooms.list", {
      projectId,
    })
      .then((r) => r.rooms)
      .catch(() => []),
  ]);
  return [
    ...rooms
      .filter((r) => r.status !== "closed")
      .map((r): ChatRow => ({ kind: "room", id: r.id, title: r.title, detail: r.status })),
    ...sessions
      .filter((s) => !s.parentId && !s.archivedAt)
      .toReversed()
      .map((s): ChatRow => ({ kind: "session", id: s.id, title: s.title, detail: s.status })),
  ];
}

export const linkChat = (page: Pick<PageItem, "projectId" | "id">, chat: Chat, linked: boolean) =>
  callVerb("pages.linkChat", { projectId: page.projectId, id: page.id, chat, linked });

/** A room's title, read once through rooms.list. */
function useRoomTitles(projectId: string, wanted: boolean): ReadonlyMap<string, string> {
  const [titles, setTitles] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    callVerb<{ rooms: { id: string; title: string }[] }>("rooms.list", { projectId })
      .then(({ rooms }) => live && setTitles(new Map(rooms.map((r) => [r.id, r.title]))))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [projectId, wanted]);
  return titles;
}

export function PageChats({
  page,
  onError,
}: {
  page: PageItem;
  onError: (message: string | null) => void;
}) {
  const rooms = useRoomTitles(
    page.projectId,
    page.chats.some((c) => c.kind === "room"),
  );
  if (page.chats.length === 0) return null;
  const unlink = (chat: Chat) => {
    onError(null);
    linkChat(page, chat, false).catch((e) => onError(errorText(e)));
  };
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1" aria-label="Linked chats">
      <span>In</span>
      {page.chats.map((chat) => (
        <span key={`${chat.kind}:${chat.id}`} className="inline-flex min-w-0 items-center">
          {chat.kind === "session" ? (
            <Mention kind="session" target={chat.id} />
          ) : (
            <Button
              variant="link"
              size="xs"
              className="h-auto px-0 text-xs text-muted-foreground"
              onClick={() => openView({ kind: "room", params: { id: chat.id } }, "right")}
            >
              <MessagesSquareIcon className="size-3" />
              {rooms.get(chat.id) ?? "Room"}
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon-xs"
            className="size-5 text-muted-foreground"
            aria-label={`Unlink from ${chat.kind === "room" ? (rooms.get(chat.id) ?? "the room") : "the session"}`}
            title="Unlink: it no longer goes with messages there"
            onClick={() => unlink(chat)}
          >
            <XIcon className="size-3" />
          </Button>
        </span>
      ))}
    </span>
  );
}

/** "Link to a chat…": the project's sessions and rooms; picking one links the page there. */
export function LinkChatDialog({
  page,
  open,
  onOpenChange,
  onError,
}: {
  page: PageItem;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onError: (message: string | null) => void;
}) {
  const [chats, setChats] = useState<ChatRow[] | null>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setChats(null);
    void loadChats(page.projectId).then((rows) => {
      if (live) setChats(rows);
    });
    return () => {
      live = false;
    };
  }, [open, page.projectId]);
  const linked = new Set(page.chats.map((c) => `${c.kind}:${c.id}`));
  const rows = (chats ?? []).filter((c) => !linked.has(`${c.kind}:${c.id}`));
  const pick = (chat: ChatRow) => {
    onOpenChange(false);
    onError(null);
    linkChat(page, { kind: chat.kind, id: chat.id }, true).catch((e) => onError(errorText(e)));
  };
  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Link to a chat"
      description="The page goes with every message you send in the chat you pick."
    >
      <Command>
        <CommandInput placeholder="Search sessions and rooms…" />
        <CommandList>
          <CommandEmpty>
            {chats === null ? "Loading…" : "No other sessions or rooms here."}
          </CommandEmpty>
          {(["room", "session"] as const).map((kind) => {
            const group = rows.filter((r) => r.kind === kind);
            return group.length === 0 ? null : (
              <CommandGroup key={kind} heading={kind === "room" ? "Rooms" : "Sessions"}>
                {group.map((r) => (
                  <CommandItem key={r.id} value={`${r.title} ${r.id}`} onSelect={() => pick(r)}>
                    <span className="min-w-0 truncate">{r.title}</span>
                    {r.detail ? (
                      <span className="ms-auto text-xs text-muted-foreground">{r.detail}</span>
                    ) : null}
                  </CommandItem>
                ))}
              </CommandGroup>
            );
          })}
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
