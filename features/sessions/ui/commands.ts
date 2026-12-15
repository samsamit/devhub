// The sessions feature's keyboard commands and palette items. Commands about
// "the session" act on the session shown in the active pane.

import {
  focusPane,
  openView,
  revealSidebar,
  useItemState,
  type CommandContext,
  type FeatureCommand,
  type PaletteItem,
  type PaletteSource,
} from "@dev-hub/core/client";
import { MessageSquareIcon } from "lucide-react";
import { useMemo } from "react";
import {
  interruptSession,
  projectNamesStore,
  requestJumpIn,
  sessionsStore,
  stopSession,
  useSessionsList,
} from "./data.ts";
import { pickerRequest } from "./ModelPicker.tsx";
import { openNeedsYou, QUEUE_SHORTCUT } from "./NeedsYou.tsx";
import { SEARCH_SHORTCUT } from "./SearchRow.tsx";
import {
  confirming,
  openSession,
  renaming,
  revealSession,
  run,
  sessionRowShows,
} from "./section-state.ts";
import { nodeId } from "./sidebar.ts";
import { canStopSession, isWorking } from "./status.tsx";

/** ⌘⇧O / Ctrl+Shift+O: free in Chrome, Safari and Firefox pages (⌘N and ⌘T belong to the browser). */
export const NEW_SESSION_SHORTCUT = "mod+shift+o";

const group = "Sessions";

/** The session the active pane shows, if any. */
function current(ctx: CommandContext) {
  if (ctx.view?.kind !== "session") return undefined;
  return sessionsStore.getState().items.get(ctx.view.params.id ?? "");
}

const ownQuery = (s: { kind: string; claudeSessionId: string | null }) =>
  s.kind === "session" || s.claudeSessionId !== null;

export function newSession() {
  openView({ kind: "sessions.new", params: {} }, "center");
  focusPane("center");
}

export const sessionCommands: FeatureCommand[] = [
  {
    id: "sessions.new",
    title: "New session",
    group,
    order: 10,
    keywords: ["start", "create", "chat", "claude"],
    shortcut: NEW_SESSION_SHORTCUT,
    // First in the sidebar's New menu.
    create: { label: "Session", icon: MessageSquareIcon, order: 0 },
    run: newSession,
  },
  {
    id: "sessions.queue",
    title: "Go to what needs you",
    group,
    order: 10,
    keywords: ["queue", "decisions", "waiting", "permissions", "questions", "inbox", "review"],
    shortcut: QUEUE_SHORTCUT,
    run: openNeedsYou,
  },
  {
    id: "sessions.search",
    title: "Search sessions",
    group,
    order: 10,
    keywords: ["find", "filter", "transcripts"],
    shortcut: SEARCH_SHORTCUT,
    run: () => {
      revealSidebar();
      requestAnimationFrame(() =>
        requestAnimationFrame(() =>
          document.querySelector<HTMLInputElement>("[data-sessions-search]")?.focus(),
        ),
      );
    },
  },
  {
    id: "sessions.rename",
    title: "Rename session",
    group,
    order: 10,
    keywords: ["title"],
    shortcut: "s r",
    // Rename is the row's: a session out of the tree with its ticket has none.
    when: (ctx) => {
      const session = current(ctx);
      return session !== undefined && sessionRowShows(session.id);
    },
    run: (ctx) => {
      const session = current(ctx);
      if (!session) return;
      revealSidebar();
      revealSession(session.id);
      renaming.set(nodeId("session", session.id));
    },
  },
  {
    id: "sessions.delete",
    title: "Delete session…",
    group,
    order: 10,
    keywords: ["remove"],
    shortcut: "s d",
    when: (ctx) => current(ctx) !== undefined,
    run: (ctx) => {
      const session = current(ctx);
      if (!session) return;
      revealSidebar();
      revealSession(session.id);
      // After the row is shown: the confirmation opens next to it.
      requestAnimationFrame(() => confirming.set({ kind: "session", id: session.id }));
    },
  },
  {
    id: "sessions.stop",
    title: "Stop session",
    group,
    order: 10,
    keywords: ["kill", "end"],
    shortcut: "s x",
    when: (ctx) => {
      const s = current(ctx);
      return s !== undefined && canStopSession(s);
    },
    run: (ctx) => {
      const s = current(ctx);
      if (s) run(stopSession(s.id));
    },
  },
  {
    id: "sessions.interrupt",
    title: "Interrupt Claude",
    group,
    order: 10,
    keywords: ["pause", "cancel", "escape"],
    shortcut: "s i",
    when: (ctx) => {
      const s = current(ctx);
      return s !== undefined && isWorking(s.status) && ownQuery(s);
    },
    run: (ctx) => {
      const s = current(ctx);
      if (s) run(interruptSession(s.id));
    },
  },
  {
    id: "sessions.jumpIn",
    title: "Jump in to subagent",
    group,
    order: 10,
    keywords: ["continue", "subsession", "write"],
    shortcut: "s j",
    when: (ctx) => current(ctx)?.kind === "subagent",
    run: (ctx) => {
      const s = current(ctx);
      if (!s) return;
      requestJumpIn(s.id);
      openSession(s.id, ctx.pane);
      focusPane(ctx.pane);
    },
  },
  {
    id: "sessions.model",
    title: "Choose model",
    group,
    order: 10,
    keywords: ["opus", "sonnet", "haiku"],
    shortcut: "s m",
    when: (ctx) =>
      ctx.view?.kind === "sessions.new" || (current(ctx) !== undefined && ownQuery(current(ctx)!)),
    run: (ctx) => pickerRequest.set({ pane: ctx.pane, which: "model" }),
  },
  {
    id: "sessions.effort",
    title: "Choose effort",
    group,
    order: 10,
    keywords: ["thinking", "reasoning"],
    shortcut: "s e",
    when: (ctx) =>
      ctx.view?.kind === "sessions.new" || (current(ctx) !== undefined && ownQuery(current(ctx)!)),
    run: (ctx) => pickerRequest.set({ pane: ctx.pane, which: "effort" }),
  },
];

/** Every session, latest activity first, for the palette. */
function useSessionItems(): PaletteItem[] {
  useSessionsList();
  const sessions = useItemState(sessionsStore);
  const projects = useItemState(projectNamesStore);
  return useMemo(
    () =>
      [...sessions.items.values()]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map((s) => {
          const { id } = s;
          const project = projects.items.get(s.projectId)?.name;
          const detail = [s.kind === "subagent" ? (s.agentType ?? "subagent") : null, project]
            .filter(Boolean)
            .join(" · ");
          return {
            id,
            title: s.title,
            detail: detail || undefined,
            open: (pane: "center" | "right") => openSession(id, pane),
          };
        }),
    [sessions, projects],
  );
}

export const sessionsPalette: PaletteSource = {
  id: "sessions",
  group: "Sessions",
  useItems: useSessionItems,
};
