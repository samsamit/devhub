// Which chat the person's "Add to chat" goes to, held in browser memory
// (docs/specs/context-picker.md 4). Core never names a feature: a chat is a
// kind and an id, the label is its name as the composer was given it.
//
// - Composers register while mounted (`useContextDraft` does it), with the
//   pane their view is in.
// - A mention chip opening a view records the chat it was in (`openMention`),
//   so a file view opened from a chat adds back to that chat even when the
//   chat was replaced in the right pane.
// - The target, in order: the composer picking now, the chat whose chip
//   opened the view, the chat shown in the center pane; else none.

import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { ContextChat } from "../context-block.ts";
import type { PaneId, ViewRef } from "./feature-ui.ts";
import { chatKey, onChatGone } from "./chat-drafts.ts";
import { layoutStore } from "./layout.ts";

/** A chat, its name for people and, when it has one, its project (an id). */
export type ChatTarget = { chat: ContextChat; label: string; project?: string };

// ---- The pane a view is in ------------------------------------------------------------

const PaneContext = createContext<PaneId | null>(null);

/** The shell wraps each pane's view in this, so a composer or chip knows its pane. */
export function PaneProvider({ pane, children }: { pane: PaneId; children: ReactNode }) {
  return createElement(PaneContext.Provider, { value: pane }, children);
}

/** The pane the component is shown in; null outside the shell. */
export const usePaneId = (): PaneId | null => useContext(PaneContext);

// ---- Mounted composers -------------------------------------------------------------------

export type ComposerEntry = ChatTarget & { pane: PaneId | null };

let composers: readonly ComposerEntry[] = [];
/** The pane another pane covers (a phone shows the right pane over the center), and how to uncover it. */
let covered: { pane: PaneId; uncover: () => void } | null = null;

/** For the shell: which pane is covered now, and how to show it; null when none is. */
export function setCoveredPane(pane: PaneId | null, uncover: () => void = () => {}): void {
  if (pane === (covered?.pane ?? null)) {
    if (covered && pane) covered.uncover = uncover;
    return;
  }
  covered = pane ? { pane, uncover } : null;
  changed();
}
const openers = new Map<string, Opener>();
let version = 0;
const listeners = new Set<() => void>();
const changed = () => {
  version++;
  for (const l of listeners) l();
};

/** For `useSyncExternalStore`: changes whenever a composer or an opener does. */
export const subscribeChatTargets = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const chatTargetsVersion = () => version;

/** A composer on screen; call the result when it goes. */
export function registerComposer(entry: ComposerEntry): () => void {
  const mine = { ...entry };
  composers = [...composers, mine];
  changed();
  return () => {
    composers = composers.filter((c) => c !== mine);
    changed();
  };
}

/** Registers the calling composer's chat while it is mounted. */
export function useRegisterComposer(
  chat: ContextChat | undefined,
  label: string | undefined,
  project?: string,
) {
  const pane = usePaneId();
  const key = chatKey(chat);
  const kind = chat?.kind;
  const id = chat?.id;
  useEffect(() => {
    if (!kind || !id) return;
    return registerComposer({ chat: { kind, id }, label: label || id, pane, project });
  }, [kind, id, label, pane, key, project]);
}

// ---- Where a view was opened from -----------------------------------------------------------

/** The chat a chip was in when it opened a view, and that chat's own view when known. */
export type Opener = ChatTarget & { view: ViewRef | null };

/** Views remembered; the oldest go first. */
const OPENERS_MAX = 50;

const viewId = (ref: ViewRef) =>
  JSON.stringify([ref.kind, Object.entries(ref.params).sort(([a], [b]) => a.localeCompare(b))]);

/** Records that `ref` was opened from a chat's chip. */
export function recordOpenedFrom(ref: ViewRef, from: Opener): void {
  const id = viewId(ref);
  openers.delete(id);
  openers.set(id, from);
  for (const old of openers.keys()) {
    if (openers.size <= OPENERS_MAX) break;
    openers.delete(old);
  }
  changed();
}

export const openedFrom = (ref: ViewRef): Opener | undefined => openers.get(viewId(ref));

/** A view opened some other way than from a chat's chip has no chat to go back to. */
export function forgetOpenedFrom(ref: ViewRef): void {
  if (openers.delete(viewId(ref))) changed();
}

// A chat that is gone (its draft cleared) is no one's opener.
onChatGone((chat) => {
  for (const [id, o] of openers) if (chatKey(o.chat) === chatKey(chat)) openers.delete(id);
  changed();
});

/** For tests: forgets every composer and opener. */
export function forgetChatTargets(): void {
  covered = null;
  composers = [];
  openers.clear();
  changed();
}

// ---- Resolving ----------------------------------------------------------------------------------

export type ResolvedTarget = ChatTarget & {
  via: "picking" | "opener" | "center";
  /** Whether the chat's composer is on screen now: if not, an add is kept for when it is back. */
  mounted: boolean;
  /** The chat's own view when it is known, for Back to chat. */
  view: ViewRef | null;
  /** The pane its composer is in, when mounted. */
  pane: PaneId | null;
};

/** A composer of the chat is on screen: mounted, and not under another pane. */
const isMounted = (chat: ContextChat) =>
  composers.some((c) => chatKey(c.chat) === chatKey(chat) && c.pane !== covered?.pane);

const paneOf = (chat: ContextChat): PaneId | null =>
  composers.findLast((c) => chatKey(c.chat) === chatKey(chat))?.pane ?? null;

/** The chat's own view, from the pane its composer is in. */
const viewIn = (chat: ContextChat): ViewRef | null => {
  const pane = paneOf(chat);
  return pane ? layoutStore.getState().views[pane] : null;
};

/** Shows the pane a composer is under, when the shell can; false when it isn't covered. */
export function uncoverPane(pane: PaneId | null): boolean {
  if (!covered || pane !== covered.pane) return false;
  covered.uncover();
  return true;
}

/** Whether the chat's composer is on screen; read again when composers come and go. */
export function useChatShown(chat: ContextChat | null | undefined): boolean {
  useSyncExternalStore(subscribeChatTargets, chatTargetsVersion, chatTargetsVersion);
  return chat ? isMounted(chat) : false;
}

/**
 * The chat an add from the view `ref` goes to, or null when there is none:
 * the composer picking (`picking.target`), the chat whose chip opened `ref`,
 * the chat shown in the center pane.
 */
export function resolveTarget(
  ref: ViewRef,
  picking: { target?: ChatTarget } | null,
): ResolvedTarget | null {
  if (picking?.target) {
    const chat = picking.target.chat;
    return {
      ...picking.target,
      via: "picking",
      mounted: isMounted(chat),
      view: viewIn(chat),
      pane: paneOf(chat),
    };
  }
  const opener = openedFrom(ref);
  if (opener) {
    return {
      chat: opener.chat,
      label: opener.label,
      ...(opener.project ? { project: opener.project } : {}),
      via: "opener",
      mounted: isMounted(opener.chat),
      view: viewIn(opener.chat) ?? opener.view,
      pane: paneOf(opener.chat),
    };
  }
  const center = composers.findLast((c) => c.pane === "center");
  return center
    ? {
        chat: center.chat,
        label: center.label,
        ...(center.project ? { project: center.project } : {}),
        via: "center",
        mounted: isMounted(center.chat),
        view: viewIn(center.chat),
        pane: center.pane,
      }
    : null;
}
