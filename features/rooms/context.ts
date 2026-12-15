// The room's context provider (docs/specs/context-picker.md 4): a room the
// person attaches to a message, read by core's hub.context.

import type { ContextProvider } from "@dev-hub/core";
import type { Message } from "./contract.ts";
import { createRoomsStore } from "./store.ts";

const RECENT = 10;
const FULL = 500;

const oneLine = (text: string) => text.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ").trim();
const line = (m: Message) =>
  `### ${m.from === "user" ? "The person" : oneLine(m.from)} → ${m.to === "user" ? "the person" : oneLine(m.to)}\n${m.text.trim()}`;

export const roomContext: ContextProvider = {
  kind: "room",
  read: async ({ target, params }, mode, ctx) => {
    const store = createRoomsStore(ctx.db);
    const room = store.get(target);
    if (!room || (params.project && params.project !== room.projectId)) return null;
    const messages =
      mode === "full" ? store.messages(room.id, 0, FULL) : store.recent(room.id, RECENT);
    const members = room.members
      .map((m) => `${oneLine(m.name)} (${oneLine(m.role)})${m.removedAt ? " (left)" : ""}`)
      .join(", ");
    const earlier = mode === "brief" && messages.length === RECENT ? " (its last 10)" : "";
    const text = [
      `Room ${JSON.stringify(oneLine(room.title))} (status: ${room.status})`,
      `Members: ${members || "none"}`,
      `## Goal\n${room.goal.trim()}`,
      messages.length > 0 ? `## Messages${earlier}\n\n${messages.map(line).join("\n\n")}` : "",
    ].filter(Boolean);
    return { title: room.title, text: text.join("\n\n") };
  },
};
