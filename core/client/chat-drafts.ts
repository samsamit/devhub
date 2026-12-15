// What a chat's composer has not sent yet, kept in browser memory per chat
// (kind + id) so it survives the chat's view being replaced (T-64: a chip's
// click opens in the right pane over the chat there; Back brings the chat
// back with its draft). Memory only: images can be large and a reload loses
// it. A composer keeps each part of its draft with `useKeptState`; core never
// names a feature, so a feature passes its chat and a slot name.

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { ContextChat } from "../context-block.ts";

const kept = new Map<string, unknown>();
/** Chats whose drafts are kept; the least recently written goes first (images can be large). */
export const CHATS_KEPT = 20;
const recent = new Set<string>();
const listeners = new Map<string, Set<() => void>>();

/** The key a chat's draft parts are kept under; undefined for no chat. */
export const chatKey = (chat: ContextChat | undefined): string | undefined =>
  chat ? `${chat.kind}:${chat.id}` : undefined;

const slotId = (key: string, slot: string) => `${key}\u0000${slot}`;

const notify = (id: string) => listeners.get(id)?.forEach((l) => l());

const chatOf = (id: string) => id.slice(0, id.indexOf("\u0000"));

function write(id: string, value: unknown) {
  kept.set(id, value);
  const chat = chatOf(id);
  recent.delete(chat);
  recent.add(chat);
  for (const old of recent) {
    if (recent.size <= CHATS_KEPT) break;
    recent.delete(old);
    clearKey(old);
  }
  notify(id);
}

function clearKey(key: string) {
  for (const id of kept.keys()) {
    if (id.startsWith(`${key}\u0000`)) {
      kept.delete(id);
      notify(id);
    }
  }
}

const goneListeners = new Set<(chat: ContextChat) => void>();

/** Called when a chat is gone (`clearChatDraft`), so what else is kept for it can go too. */
export function onChatGone(listener: (chat: ContextChat) => void): () => void {
  goneListeners.add(listener);
  return () => void goneListeners.delete(listener);
}

/** Forgets every part of a chat's draft (for a chat that is gone). */
export function clearChatDraft(chat: ContextChat): void {
  for (const listener of goneListeners) listener(chat);
  const key = chatKey(chat)!;
  recent.delete(key);
  clearKey(key);
}

/**
 * `useState` whose value is kept for `key` under `slot` while the component is
 * unmounted: mounted again for the same key it starts from what it held. With
 * no key it is plain state. Set it back to its empty value to clear it (a send).
 */
export function useKeptState<T>(
  key: string | undefined,
  slot: string,
  initial: T,
): [T, Dispatch<SetStateAction<T>>] {
  // The chat is fixed for the component's life: a view is keyed by what it
  // shows (`viewKey`), so another chat is another mount.
  const [id] = useState(() => (key === undefined ? undefined : slotId(key, slot)));
  const initialRef = useRef(initial);
  const current = (): T =>
    id !== undefined && kept.has(id) ? (kept.get(id) as T) : initialRef.current;
  const [value, setValue] = useState<T>(current);
  const latest = useRef(value);

  // An updater runs on what the chat holds now: an old instance's late send
  // (after an unmount and a remount) can't overwrite the new composer's draft.
  const set: Dispatch<SetStateAction<T>> = useCallback(
    (action) => {
      const base = id !== undefined && kept.has(id) ? (kept.get(id) as T) : latest.current;
      const next = typeof action === "function" ? (action as (prev: T) => T)(base) : action;
      latest.current = next;
      setValue(next);
      if (id !== undefined) write(id, next);
    },
    [id],
  );

  // A write from outside (addToChatDraft, clearChatDraft) reaches a mounted composer too.
  useEffect(() => {
    if (id === undefined) return;
    const on = () => {
      const now = current();
      if (now !== latest.current) {
        latest.current = now;
        setValue(now);
      }
    };
    let set = listeners.get(id);
    if (!set) listeners.set(id, (set = new Set()));
    set.add(on);
    return () => {
      set.delete(on);
      if (set.size === 0) listeners.delete(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  return [value, set];
}

/** What is kept for `key` under `slot`, or undefined. */
export const readKept = <T>(key: string, slot: string): T | undefined =>
  kept.get(slotId(key, slot)) as T | undefined;

/** Keeps `value` for `key` under `slot`, reaching a mounted composer too. */
export const writeKept = (key: string, slot: string, value: unknown): void =>
  write(slotId(key, slot), value);

/** For tests: forgets every kept draft. */
export function resetChatDrafts(): void {
  kept.clear();
  recent.clear();
}
