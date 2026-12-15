// Live mentions in the browser (docs/specs/mentions.md): the kinds the running
// features register (`FeatureUi.mentions`) plus the shell's own, published by
// the shell on every registration as badges are; `Markdown` reads them to turn
// a chat's mentions into chips, and `Mention` renders one anywhere else (a
// ticket's hover card shows its waiting session's request with it, so
// features never import each other). Core never names a feature.

import {
  createContext,
  createElement,
  Fragment,
  useContext,
  useMemo,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from "react";
import { formatMention, type MentionFinder, type MentionScope } from "../mentions.ts";
import { MentionLinkContext } from "./mention-link.ts";
import { pickableMention, useContextKinds } from "./context.ts";
import type { PaneId, ViewRef } from "./feature-ui.ts";
import { layoutStore, openView } from "./layout.ts";
import { forgetOpenedFrom, recordOpenedFrom, type ChatTarget } from "./chat-targets.ts";
import type { ContextChat } from "../context-block.ts";

/** What a kind's chip is given. */
export type MentionProps = {
  /** What it names, e.g. "T-12", "/tmp/shots", "src/a.ts:42". */
  target: string;
  /** The link's params, e.g. `{ project: "billing-api" }`. */
  params: Record<string, string>;
  /**
   * The text the chat shows for it (a link's text, or the matched text); the
   * chip shows it, or its own label when null.
   */
  label: ReactNode | null;
  /**
   * A link the agent wrote (exact) or text recognised best-effort. A chip for
   * a best-effort match it doesn't know renders `label` as plain text.
   */
  exact: boolean;
  /** Where the chat is: its project, when it has one. */
  scope: MentionScope;
};

/**
 * A kind of mention a feature knows: `find` recognises it in plain text
 * (optional; the `devhub:<kind>/` link always works) and `Chip` renders it,
 * with its hover card and its click.
 */
export type MentionKind = {
  /** The link form's kind, e.g. "ticket"; unique across features. */
  kind: string;
  find?: MentionFinder;
  Chip: ComponentType<MentionProps>;
};

const none: readonly MentionKind[] = [];
let kinds: readonly MentionKind[] = none;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

const same = (a: readonly MentionKind[], b: readonly MentionKind[]) =>
  a.length === b.length && a.every((k, i) => k === b[i]);

/** For the shell: the running features' mention kinds and its own; the first to name a kind wins. */
export function setMentions(next: readonly MentionKind[]): void {
  const unique = next.filter((k, i) => next.findIndex((o) => o.kind === k.kind) === i);
  if (same(kinds, unique)) return;
  kinds = unique;
  for (const listener of listeners) listener();
}

/** The registered mention kinds, in order; the same array while they are unchanged. */
export function useMentionKinds(): readonly MentionKind[] {
  return useSyncExternalStore(subscribe, () => kinds);
}

/** Where the chat around a mention is; a chat view provides it (`MentionScopeProvider`). */
const ScopeContext = createContext<MentionScope>({});

const ChatContext = createContext<ChatTarget | null>(null);

/**
 * Tells the mentions inside which project the chat is in and, when it is a
 * chat, which one (`chat`, named `chatName` for people): a chip opened from
 * here brings a view back to its chat (docs/specs/context-picker.md 4).
 */
export function MentionScopeProvider({
  project,
  chat,
  chatName,
  children,
}: {
  project?: string;
  chat?: ContextChat;
  chatName?: string;
  children: ReactNode;
}) {
  const scope = useMemo(() => (project ? { project } : {}), [project]);
  const kind = chat?.kind;
  const id = chat?.id;
  const target = useMemo(
    () =>
      kind && id
        ? { chat: { kind, id }, label: chatName || id, ...(project ? { project } : {}) }
        : null,
    [kind, id, chatName, project],
  );
  return createElement(
    ScopeContext.Provider,
    { value: scope },
    createElement(ChatContext.Provider, { value: target }, children),
  );
}

export const useMentionScope = (): MentionScope => useContext(ScopeContext);

/** The chat around a mention, when its view said which (`MentionScopeProvider`). */
export const useMentionChat = (): ChatTarget | null => useContext(ChatContext);

/**
 * One mention outside Markdown: the chip of the kind's running feature, or
 * `label` (nothing when null) when none runs.
 */
export function Mention({
  kind,
  target,
  params = {},
  label = null,
  exact = true,
}: {
  kind: string;
  target: string;
  params?: Record<string, string>;
  label?: ReactNode;
  exact?: boolean;
}) {
  const all = useMentionKinds();
  const scope = useMentionScope();
  const contextKinds = useContextKinds();
  const found = all.find((k) => k.kind === kind);
  if (!found) return createElement(Fragment, null, label);
  const chip = createElement(
    MentionLinkContext.Provider,
    { value: formatMention(kind, target, params) },
    createElement(found.Chip, { target, params, label, exact, scope }),
  );
  // A chip of a kind that can go along as context is pickable in pick mode
  // (docs/specs/context-picker.md 1); its kind names the item when it is picked.
  if (!contextKinds.some((k) => k.kind === kind)) return chip;
  return createElement("span", pickableMention(kind, target, params, scope), chip);
}

/**
 * Opens what a chip names in the right pane, whatever pane the chat is in (a
 * chat in the right pane is replaced there; its history brings it back);
 * Alt-click opens it in the center instead (T-64).
 */
export function openMention(
  ref: ViewRef,
  event?: { altKey?: boolean },
  from?: { chat: ChatTarget | null; pane: PaneId | null },
) {
  // The chat the chip was in, and that chat's own view, so what opens can add back to it.
  if (from?.chat) {
    const view = from.pane ? layoutStore.getState().views[from.pane] : null;
    recordOpenedFrom(ref, { ...from.chat, view });
  } else {
    forgetOpenedFrom(ref);
  }
  openView(ref, event?.altKey ? "center" : "right");
}
