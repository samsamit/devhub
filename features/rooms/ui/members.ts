// What each member of a room has done and does (docs/specs/room-one-chat.md
// 5.1): its turns and last post from the log, and what its session is doing
// now, from its live chat items. Pure.

import { upsert, type HubEvent, type ItemState } from "@dev-hub/core/client";
import type { Message, Room } from "../contract.ts";

export type MemberProgress = {
  name: string;
  /** Messages delivered to it in this room: each was a turn. */
  turns: number;
  /** Its latest post, if any. */
  lastPost: { seq: number; to: string; createdAt: string } | null;
};

/** Every member's progress, in the crew's order. */
export function progressOf(
  room: { members: readonly Pick<Room["members"][number], "name">[] },
  log: readonly Pick<Message, "seq" | "from" | "to" | "recipients" | "createdAt">[],
): MemberProgress[] {
  return room.members.map(({ name }) => {
    let turns = 0;
    let lastPost: MemberProgress["lastPost"] = null;
    for (const m of log) {
      if (m.recipients[name] === "delivered") turns++;
      if (m.from === name) lastPost = { seq: m.seq, to: m.to, createdAt: m.createdAt };
    }
    return { name, turns, lastPost };
  });
}

/** What a tool call does, in a few words: `Read policy.ts`, `Bash pnpm test`. */
export function toolLine(name: string, input: Record<string, unknown>): string {
  const text = (key: string) => (typeof input[key] === "string" ? (input[key] as string) : "");
  if (name === "mcp__devhub__rooms_post") return `Posting to ${text("to") || "the room"}`;
  const short = name.startsWith("mcp__") ? name.split("__").slice(2).join("_") : name;
  const path = text("file_path") || text("path") || text("notebook_path");
  const hint =
    (path && path.split("/").at(-1)) ||
    text("description") ||
    text("command") ||
    text("pattern") ||
    text("query") ||
    text("url") ||
    text("prompt");
  const line = hint ? `${short} ${hint.replace(/\s+/g, " ").trim()}` : short;
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/** A member session's latest line, by session id. */
export type Activity = { id: string; line: string; at: string };

type ChatItemEvent = {
  type: "sessions.item";
  sessionId: string;
  item: {
    kind: string;
    name?: string;
    input?: Record<string, unknown>;
    text?: string;
    at?: string;
  };
};

/**
 * The latest tool call or Claude Code summary of each session the room watches
 * (`watch` names them), from sessions.item events. Unchanged lines keep their identity.
 */
export function applyActivity(watch: (sessionId: string) => boolean) {
  return (state: ItemState<Activity>, event: HubEvent): ItemState<Activity> => {
    const e = event as ChatItemEvent;
    if (e.type !== "sessions.item" || !watch(e.sessionId)) return state;
    const { item } = e;
    const line =
      item.kind === "tool" && item.name
        ? toolLine(item.name, item.input ?? {})
        : item.kind === "summary" && item.text
          ? item.text
          : null;
    if (!line || state.items.get(e.sessionId)?.line === line) return state;
    return upsert(state, e.sessionId, {
      id: e.sessionId,
      line,
      at: item.at ?? new Date().toISOString(),
    });
  };
}

/** "just now", "3 min ago", "2 h ago", "4 d ago". */
export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86_400)} d ago`;
}
