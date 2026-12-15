// Attached context in the browser (docs/specs/context-picker.md): the kinds
// the running features offer (`FeatureUi.context`), published by the shell as
// mention kinds are; Recent; a composer's draft of chips, whose sizes and block
// come from core's `hub.context`, with the items a kind keeps pinned to the
// composer's chat (page-context.md 3, ADR 0008); and pick mode, where the
// person clicks the items they want wherever they're shown. Core never names a
// feature. The button, chips and budget are `core/ui/custom/ContextPicker.tsx`.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ComponentType } from "react";
import {
  CONTEXT_ITEMS_MAX,
  joinContext,
  type ContextChat,
  type ContextMode,
  type SentContextItem,
} from "../context-block.ts";
import type { MentionScope } from "../mentions.ts";
import { callVerb } from "./call-verb.ts";
import { chatKey, readKept, useKeptState, writeKept } from "./chat-drafts.ts";
import { useRegisterComposer, type ChatTarget } from "./chat-targets.ts";
import { parseTreeKey, TREE_ITEM, TREE_NODE } from "./tree.ts";

/** One item the picker offers: what its mention link names, and how it shows. */
export type ContextOption = {
  kind: string;
  target: string;
  /** The link's params; a project's item names its project (`{ project: <id> }`). */
  params?: Record<string, string>;
  title: string;
  /** Muted beside the title and matched too, e.g. the project or a status. */
  detail?: string;
  /**
   * Text that goes into the composer's message instead of a chip, e.g. a file's
   * `@path`. Only a composer of the option's project takes it (`params.project`).
   */
  insert?: string;
};

/** One way an item can go, as a kind words it. */
export type ContextModeSpec = { mode: ContextMode; label: string; hint: string };

/**
 * A kind of item a feature offers to the picker. `search` finds its items
 * (from the feature's own client store, or a verb); `fromTree` names the item a
 * node of the sidebar tree stands for (nodes of kind `treeKind`, default `kind`).
 */
export type ContextKind = {
  /** The mention kind, e.g. "ticket"; its feature's server registers the provider. */
  kind: string;
  /** The picker's group heading, e.g. "Tickets". */
  label: string;
  icon: ComponentType<{ className?: string }>;
  /** Lower comes first among the groups. */
  order?: number;
  search: (
    query: string,
    scope: MentionScope,
  ) => readonly ContextOption[] | Promise<readonly ContextOption[]>;
  /**
   * The only modes the kind's chips offer, with its own words for them (lines
   * of a file: "Lines" and "Link only"); the usual ones when absent.
   */
  modes?: readonly ContextModeSpec[];
  /** The mode a new chip of this kind starts in (default brief). */
  defaultMode?: ContextMode;
  /** False keeps the kind's items out of Recent (a piece of something, made on the spot). */
  recent?: boolean;
  treeKind?: string;
  fromTree?: (id: string) => ContextOption | null;
  /** The item a mention chip of this kind names, for pick mode; null when it isn't known. */
  fromMention?: (
    target: string,
    params: Record<string, string>,
    scope: MentionScope,
  ) => ContextOption | null;
  /**
   * Why a chip of this kind isn't an item (when `fromMention` gives null): a short tip pick
   * mode shows under the pointer, e.g. "Open it to choose lines".
   */
  whyNot?: (target: string, params: Record<string, string>, scope: MentionScope) => string | null;
  /**
   * The kind's items linked to a chat (ADR 0008): they show as pinned chips in
   * that chat's composer and go with every message. `get` gives the same array
   * while nothing changed; `pin` and `unpin` link and unlink one.
   */
  pinned?: {
    subscribe: (listener: () => void) => () => void;
    get: (chat: ContextChat) => readonly ContextOption[];
    pin: (option: ContextOption, chat: ContextChat) => Promise<void>;
    unpin: (option: ContextOption, chat: ContextChat) => Promise<void>;
  };
};

// ---- The kinds the running features offer ---------------------------------------

const noKinds: readonly ContextKind[] = [];
let kinds: readonly ContextKind[] = noKinds;
const kindListeners = new Set<() => void>();
const subscribeKinds = (listener: () => void) => {
  kindListeners.add(listener);
  return () => void kindListeners.delete(listener);
};

/** For the shell: the running features' context kinds; the first to name a kind wins. */
export function setContextKinds(next: readonly ContextKind[]): void {
  const unique = next
    .filter((k, i) => next.findIndex((o) => o.kind === k.kind) === i)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  if (unique.length === kinds.length && unique.every((k, i) => k === kinds[i])) return;
  kinds = unique;
  for (const listener of kindListeners) listener();
}

/** The registered context kinds, in order; the same array while they are unchanged. */
export function useContextKinds(): readonly ContextKind[] {
  return useSyncExternalStore(subscribeKinds, () => kinds);
}

// ---- Matching -------------------------------------------------------------------

/**
 * Options matching `query`, best first: a title or target starting with it,
 * then one holding it, then a detail holding it. Every option for no query.
 */
export function matchOptions(
  options: readonly ContextOption[],
  query: string,
  limit = 8,
): ContextOption[] {
  const q = query.trim().toLowerCase();
  if (!q) return options.slice(0, limit);
  const ranked: { option: ContextOption; rank: number; at: number }[] = [];
  options.forEach((option, at) => {
    const title = option.title.toLowerCase();
    const target = option.target.toLowerCase();
    const rank =
      title.startsWith(q) || target.startsWith(q)
        ? 0
        : title.includes(q) || target.includes(q)
          ? 1
          : option.detail?.toLowerCase().includes(q)
            ? 2
            : -1;
    if (rank >= 0) ranked.push({ option, rank, at });
  });
  ranked.sort((a, b) => a.rank - b.rank || a.at - b.at);
  return ranked.slice(0, limit).map((r) => r.option);
}

/** An option's identity: kind, target and project (two projects can share a key). */
export const optionKey = (o: Pick<ContextOption, "kind" | "target" | "params">): string =>
  `${o.kind}:${o.target}:${o.params?.project ?? ""}`;

// ---- Recent ---------------------------------------------------------------------

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;
const RECENT_KEY = "dev-hub.context.recent";
const RECENT_MAX = 8;

function browserStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function readRecent(storage: Storage | null): ContextOption[] {
  try {
    const raw: unknown = JSON.parse(storage?.getItem(RECENT_KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((o: Record<string, unknown>) => {
      if (!o || typeof o !== "object") return [];
      const { kind, target, title, params, detail } = o;
      if (typeof kind !== "string" || typeof target !== "string" || typeof title !== "string") {
        return [];
      }
      const p =
        params && typeof params === "object"
          ? Object.fromEntries(
              Object.entries(params).filter((e): e is [string, string] => typeof e[1] === "string"),
            )
          : {};
      return [
        { kind, target, params: p, title, ...(typeof detail === "string" ? { detail } : {}) },
      ];
    });
  } catch {
    return [];
  }
}

/** The last items picked in this browser, latest first; `storage` defaults to localStorage. */
export function createRecentStore(storage: Storage | null = browserStorage()) {
  let state = readRecent(storage);
  const listeners = new Set<() => void>();
  return {
    get: (): readonly ContextOption[] => state,
    remember(option: ContextOption) {
      const key = optionKey(option);
      state = [option, ...state.filter((o) => optionKey(o) !== key)].slice(0, RECENT_MAX);
      try {
        storage?.setItem(RECENT_KEY, JSON.stringify(state));
      } catch {
        // Not saved; it still holds for this page.
      }
      for (const l of listeners) l();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export const recentContext = createRecentStore();

export const useRecentContext = (): readonly ContextOption[] =>
  useSyncExternalStore(recentContext.subscribe, recentContext.get);

// ---- A composer's draft ---------------------------------------------------------

/** One picked item in a composer: its mode and, once `hub.context` answered, its sizes in tokens. */
export type ContextChip = {
  option: ContextOption;
  mode: ContextMode;
  sizes?: Record<ContextMode, number>;
  /** False when the server couldn't read it. */
  found?: boolean;
  /** Linked to the composer's chat: there without picking, back after every send. */
  pinned?: boolean;
  /** A pinned chip left out of the next message. */
  skip?: boolean;
};

export function addChip(
  chips: readonly ContextChip[],
  option: ContextOption,
  mode: ContextMode = "brief",
): ContextChip[] {
  const key = optionKey(option);
  if (chips.some((c) => optionKey(c.option) === key) || chips.length >= CONTEXT_ITEMS_MAX) {
    return [...chips];
  }
  return [...chips, { option, mode }];
}

const kindNamed = (kind: string) => kinds.find((k) => k.kind === kind);

/** Whether the item's kind lets a chip go as Brief (a kind with its own modes may not). */
export const offersBrief = (option: Pick<ContextOption, "kind">): boolean => {
  const modes = kindNamed(option.kind)?.modes;
  return !modes || modes.some((m) => m.mode === "brief");
};

export const removeChip = (chips: readonly ContextChip[], key: string): ContextChip[] =>
  chips.filter((c) => optionKey(c.option) !== key);

export const setChipMode = (
  chips: readonly ContextChip[],
  key: string,
  mode: ContextMode,
): ContextChip[] => chips.map((c) => (optionKey(c.option) === key ? { ...c, mode } : c));

/** A chip's tokens in its mode; 0 until its sizes are known, or while it is skipped. */
export const chipTokens = (chip: ContextChip): number =>
  chip.skip ? 0 : (chip.sizes?.[chip.mode] ?? 0);

export const totalTokens = (chips: readonly ContextChip[]): number =>
  chips.reduce((sum, c) => sum + chipTokens(c), 0);

/** Above this share of the free context, a send asks first; 20k tokens when the window is unknown. */
const LARGE_SHARE = 0.25;
const LARGE_UNKNOWN = 20_000;

export function contextBudget(
  tokens: number,
  window: { usedTokens: number; maxTokens: number } | null | undefined,
): { free: number | null; large: boolean } {
  if (!window) return { free: null, large: tokens > LARGE_UNKNOWN };
  const free = Math.max(0, window.maxTokens - window.usedTokens);
  return { free, large: tokens > free * LARGE_SHARE };
}

type ContextOut = {
  text: string;
  items: {
    kind: string;
    target: string;
    mode: ContextMode;
    title: string | null;
    tokens: number;
  }[];
};

const refOf = (o: ContextOption, mode: ContextMode) => ({
  kind: o.kind,
  target: o.target,
  params: o.params ?? {},
  mode,
});

const MEASURED = ["brief", "full", "link", "changes"] as const;
const noOptions: readonly ContextOption[] = [];

/**
 * The items the running kinds keep pinned to `chat`, in the kinds' order; the
 * same array while none changed. None without a chat.
 */
export function usePinnedContext(chat: ContextChat | undefined): readonly ContextOption[] {
  const kinds = useContextKinds();
  const sources = useMemo(() => kinds.filter((k) => k.pinned), [kinds]);
  const cache = useRef<{
    parts: readonly (readonly ContextOption[])[];
    all: readonly ContextOption[];
  }>({ parts: [], all: noOptions });
  const chatKey = chat ? `${chat.kind}:${chat.id}` : "";
  const subscribe = useCallback(
    (listener: () => void) => {
      const offs = sources.map((k) => k.pinned!.subscribe(listener));
      return () => offs.forEach((off) => off());
    },
    [sources],
  );
  const get = useCallback(() => {
    if (!chatKey) return noOptions;
    const [kind, ...rest] = chatKey.split(":");
    const where = { kind: kind as ContextChat["kind"], id: rest.join(":") };
    const parts = sources.map((k) => k.pinned!.get(where));
    const had = cache.current;
    if (had.parts.length === parts.length && had.parts.every((p, i) => p === parts[i])) {
      return had.all;
    }
    const all = parts.flat();
    cache.current = { parts, all: all.length === 0 ? noOptions : all };
    return cache.current.all;
  }, [sources, chatKey]);
  return useSyncExternalStore(subscribe, get, get);
}

export type ContextDraft = {
  /** The pinned chips first, then the picked ones. */
  chips: readonly ContextChip[];
  /** Whether the item goes with the next message. */
  has: (option: ContextOption) => boolean;
  /** Adds a chip (and remembers it in Recent); false when 10 are already there. */
  add: (option: ContextOption) => boolean;
  /** Removes a picked chip; a pinned one is skipped for the next message. */
  remove: (key: string) => void;
  toggle: (option: ContextOption) => void;
  setMode: (key: string, mode: ContextMode) => void;
  /** Every Full chip back to Brief. */
  allBrief: () => void;
  tokens: number;
  /** The composer's chat, when it has one: pinned chips are its. */
  chat?: ContextChat;
  /** The chat's name for people, as the composer was given it. */
  label?: string;
  /** The chat's project (an id), when it has one. */
  project?: string;
  /** Puts a skipped pinned chip back into the next message. */
  include: (key: string) => void;
  /** Whether a chip can be pinned to this chat (its kind pins, and there is a chat). */
  canPin: (option: ContextOption) => boolean;
  /** Links the item to this chat, so it stays; and unlinks it. */
  pin: (option: ContextOption) => Promise<void>;
  unpin: (option: ContextOption) => Promise<void>;
  /**
   * Takes the chips out for a send: the message with their block, and the
   * chips to put back. With `fits`, null (chips kept) when it refuses the
   * block's tokens: a large send asks first. Pinned chips stay, back to
   * Changes and included.
   */
  take: (
    text: string,
    fits?: (tokens: number) => boolean,
    options?: TakeOptions,
  ) => Promise<{ text: string; restore: () => void } | null>;
};

export type TakeOptions = {
  /**
   * Whether the chat's providers note what it got (default true). False for a
   * message that reaches only part of a chat (a room post to one member), so the
   * rest still get the changes next time.
   */
  record?: boolean;
};

type PinState = { mode?: ContextMode; skip?: boolean };

const noChips: readonly ContextChip[] = [];
const CONTEXT_SLOT = "context";

/**
 * Adds a picked chip to a chat's kept draft, whether or not its composer is
 * mounted (it is there when the chat is back); false when the chat already
 * holds it or is full.
 */
export function addToChatDraft(chat: ContextChat, option: ContextOption): boolean {
  return addToChat(chat, option) === "added";
}

/** The chips a chat's kept draft holds now (picked ones, not pinned), for a view to read. */
export const readKeptChips = (chat: ContextChat): readonly ContextChip[] =>
  readKept<readonly ContextChip[]>(chatKey(chat)!, CONTEXT_SLOT) ?? noChips;

/** What an add did: put it in, found it there already, or found the message full. */
export type AddResult = "added" | "has" | "full";

/** As `addToChatDraft`, saying why when nothing was added; the chip starts in its kind's own mode. */
export function addToChat(chat: ContextChat, option: ContextOption): AddResult {
  const key = chatKey(chat)!;
  const had = readKept<readonly ContextChip[]>(key, CONTEXT_SLOT) ?? noChips;
  // The chat's pinned items go with every message and count toward the 10.
  const pinned = new Set(kinds.flatMap((k) => k.pinned?.get(chat) ?? []).map((o) => optionKey(o)));
  const optionId = optionKey(option);
  if (pinned.has(optionId) || had.some((c) => optionKey(c.option) === optionId)) return "has";
  const going = pinned.size + had.filter((c) => !pinned.has(optionKey(c.option))).length;
  if (going >= CONTEXT_ITEMS_MAX) return "full";
  const next = addChip(had, option, kindNamed(option.kind)?.defaultMode);
  writeKept(key, CONTEXT_SLOT, next);
  return "added";
}

/** The chips that go with the next message. */
const goingCount = (chips: readonly ContextChip[]) => chips.filter((c) => !c.skip).length;

/** A composer's picked items, the items pinned to its chat, their sizes, and the message they make. */
export function useContextDraft({
  chat,
  label,
  project,
}: { chat?: ContextChat; label?: string; project?: string } = {}): ContextDraft {
  const kinds = useContextKinds();
  // While mounted, this chat is on screen: a view's "Add to chat" can name it.
  useRegisterComposer(chat, label, project);
  const [picked, setPicked] = useKeptState<readonly ContextChip[]>(
    chatKey(chat),
    CONTEXT_SLOT,
    noChips,
  );
  const current = useRef(picked);
  current.current = picked;
  const pinnedOptions = usePinnedContext(chat);
  const [pins, setPins] = useState<ReadonlyMap<string, PinState>>(new Map());
  const [pinSizes, setPinSizes] = useState<
    ReadonlyMap<string, { sizes: Record<ContextMode, number>; found: boolean }>
  >(new Map());
  const [sent, setSent] = useState(0);
  const chatKind = chat?.kind;
  const chatId = chat?.id;
  const where = useMemo(
    () => (chatKind && chatId ? { kind: chatKind, id: chatId } : undefined),
    [chatKind, chatId],
  );

  const chips = useMemo(() => {
    const pinnedKeys = new Set(pinnedOptions.map(optionKey));
    const pinned = pinnedOptions.map((option, at): ContextChip => {
      const key = optionKey(option);
      const state = pins.get(key);
      const size = pinSizes.get(key);
      return {
        option,
        mode: state?.mode ?? "changes",
        pinned: true,
        // Past the cap a pin can't go: it shows as skipped.
        ...(state?.skip || at >= CONTEXT_ITEMS_MAX ? { skip: true } : {}),
        ...(size ? { sizes: size.sizes, found: size.found } : {}),
      };
    });
    return [...pinned, ...picked.filter((c) => !pinnedKeys.has(optionKey(c.option)))];
  }, [pinnedOptions, pins, pinSizes, picked]);
  const latest = useRef(chips);
  latest.current = chips;

  // Chips whose sizes are being asked for now.
  const asking = useRef(new Set<string>());
  const measure = useCallback((option: ContextOption) => {
    const key = optionKey(option);
    asking.current.add(key);
    callVerb<ContextOut>("hub.context", {
      items: (["brief", "full", "link"] as const).map((m) => refOf(option, m)),
    }).then(
      ({ items }) => {
        asking.current.delete(key);
        const sizes = {
          brief: items[0]!.tokens,
          full: items[1]!.tokens,
          link: items[2]!.tokens,
          changes: items[0]!.tokens,
        };
        const found = items[0]!.title !== null;
        const title = items[0]!.title;
        setPicked((had) =>
          had.map((c) =>
            optionKey(c.option) !== key
              ? c
              : {
                  ...c,
                  sizes,
                  found,
                  // A mention chip names only its target: the server says what it is called.
                  option:
                    title && c.option.title === c.option.target ? { ...c.option, title } : c.option,
                },
          ),
        );
      },
      () => {
        // No sizes; the send still asks the server.
        asking.current.delete(key);
      },
    );
  }, []);

  // A chip added while the composer was away (a file view's lines) is sized once it is back.
  useEffect(() => {
    for (const c of picked) {
      if (
        c.sizes === undefined &&
        c.found === undefined &&
        !asking.current.has(optionKey(c.option))
      ) {
        measure(c.option);
      }
    }
  }, [picked, measure]);

  // Pinned chips are sized for this chat, again when they change and after each send.
  useEffect(() => {
    if (!where || pinnedOptions.length === 0) return;
    let live = true;
    for (const option of pinnedOptions) {
      const key = optionKey(option);
      callVerb<ContextOut>("hub.context", {
        items: MEASURED.map((m) => refOf(option, m)),
        chat: where,
      }).then(
        ({ items }) => {
          if (!live) return;
          const sizes = Object.fromEntries(MEASURED.map((m, i) => [m, items[i]!.tokens])) as Record<
            ContextMode,
            number
          >;
          setPinSizes((had) => new Map(had).set(key, { sizes, found: items[0]!.title !== null }));
        },
        () => undefined,
      );
    }
    return () => {
      live = false;
    };
  }, [pinnedOptions, where, sent]);

  const add = useCallback(
    (option: ContextOption) => {
      const key = optionKey(option);
      const pinnedChip = latest.current.find((c) => c.pinned && optionKey(c.option) === key);
      const going = goingCount(latest.current);
      if (pinnedChip) {
        if (!pinnedChip.skip) return true;
        if (going >= CONTEXT_ITEMS_MAX) return false;
        setPins((had) => new Map(had).set(key, { ...had.get(key), skip: false }));
        return true;
      }
      const had = current.current;
      if (going >= CONTEXT_ITEMS_MAX) {
        return had.some((c) => optionKey(c.option) === key);
      }
      const kind = kindNamed(option.kind);
      const next = addChip(had, option, kind?.defaultMode);
      if (next.length === had.length) return had.some((c) => optionKey(c.option) === key);
      current.current = next;
      setPicked(next);
      if (kind?.recent !== false) recentContext.remember(option);
      measure(option);
      return true;
    },
    [measure],
  );

  return useMemo(() => {
    const isPinned = (key: string) => chips.some((c) => c.pinned && optionKey(c.option) === key);
    const setPin = (key: string, change: PinState) =>
      setPins((had) => new Map(had).set(key, { ...had.get(key), ...change }));
    const remove = (key: string) =>
      isPinned(key) ? setPin(key, { skip: true }) : setPicked((had) => removeChip(had, key));
    const has = (option: ContextOption) =>
      chips.some((c) => optionKey(c.option) === optionKey(option) && !c.skip);
    const kindOf = (option: ContextOption) => kinds.find((k) => k.kind === option.kind);
    return {
      chips,
      chat: where,
      label,
      project,
      has,
      add,
      remove,
      toggle: (option) => (has(option) ? remove(optionKey(option)) : void add(option)),
      setMode: (key, mode) =>
        isPinned(key) ? setPin(key, { mode }) : setPicked((had) => setChipMode(had, key, mode)),
      allBrief: () => {
        // Only a chip whose kind offers Brief: lines of a file have Lines and Link only.
        setPicked((had) =>
          had.map((c) =>
            c.mode === "full" && offersBrief(c.option) ? { ...c, mode: "brief" } : c,
          ),
        );
        setPins(
          (had) =>
            new Map([...had].map(([k, v]) => [k, v.mode === "full" ? { ...v, mode: "brief" } : v])),
        );
      },
      tokens: totalTokens(chips),
      include: (key) => {
        if (goingCount(chips) < CONTEXT_ITEMS_MAX) setPin(key, { skip: false });
      },
      canPin: (option) => Boolean(where && kindOf(option)?.pinned),
      pin: async (option) => {
        const pinned = kindOf(option)?.pinned;
        if (!where || !pinned) return;
        await pinned.pin(option, where);
        setPicked((had) => removeChip(had, optionKey(option)));
      },
      unpin: async (option) => {
        const pinned = kindOf(option)?.pinned;
        if (!where || !pinned) return;
        await pinned.unpin(option, where);
      },
      take: async (text, fits, { record = true } = {}) => {
        const taken = current.current;
        const pinnedGoing = latest.current.filter((c) => c.pinned && !c.skip);
        const pinnedKeys = new Set(pinnedGoing.map((c) => optionKey(c.option)));
        const going = [
          ...pinnedGoing,
          ...taken.filter((c) => !pinnedKeys.has(optionKey(c.option))),
        ].slice(0, CONTEXT_ITEMS_MAX);
        if (going.length === 0) {
          // Only skipped pins: they come back for the next message.
          const hadPins = pins;
          if (hadPins.size > 0) setPins(new Map());
          return { text, restore: () => setPins(hadPins) };
        }
        const read = (sending: boolean) =>
          callVerb<ContextOut>("hub.context", {
            items: going.map((c) => refOf(c.option, c.mode)),
            ...(where ? { chat: where } : {}),
            sending,
          });
        const recording = record && where !== undefined;
        let out = await read(recording && !fits);
        // The server's own count decides, so a chip whose size wasn't known yet still asks.
        if (fits) {
          if (!fits(out.items.reduce((sum, i) => sum + i.tokens, 0))) return null;
          // Only a block that goes is noted as the chat's: read it again, sending.
          if (recording) out = await read(true);
        }
        // Only what went: a chip picked meanwhile, or past the cap, stays.
        const went = new Set(going.filter((c) => !c.pinned).map((c) => optionKey(c.option)));
        const left = current.current.filter((c) => !went.has(optionKey(c.option)));
        current.current = left;
        setPicked(left);
        const hadPins = pins;
        // Pinned chips stay, back to Changes and in the next message.
        setPins(new Map());
        setSent((n) => n + 1);
        return {
          text: joinContext(text, out.text),
          restore: () => {
            setPins(hadPins);
            setPicked((now) =>
              taken
                .filter((c) => went.has(optionKey(c.option)))
                .reduce(
                  (acc, c) =>
                    acc.some((x) => optionKey(x.option) === optionKey(c.option))
                      ? acc
                      : [...acc, c],
                  now as ContextChip[],
                ),
            );
          },
        };
      },
    };
  }, [chips, add, kinds, where, label, project, pins]);
}

/** A sent item as a picker option, for its chip. */
export const sentOption = (item: SentContextItem): ContextOption => ({
  kind: item.kind,
  target: item.target,
  params: item.params,
  title: item.title ?? item.target,
});

// ---- The @ trigger --------------------------------------------------------------

const SPACE = /\s/;

/**
 * An @ at the start of a word (the message's start, or after a space, tab or
 * new line, as T-25's /) with what is typed after it up to the caret; null
 * elsewhere, and for a quoted path (`@"my file`).
 */
export function atTrigger(
  text: string,
  caret: number,
): { query: string; start: number; end: number } | null {
  let start = caret;
  while (start > 0 && !SPACE.test(text[start - 1]!)) start--;
  if (text[start] !== "@") return null;
  const query = text.slice(start + 1, caret);
  if (query.startsWith('"')) return null;
  return { query, start, end: caret };
}

// ---- Searching every kind ---------------------------------------------------------

/** A row the picker offers: an item, or a file (its `@path` goes into the text). */
export type PickItem =
  | { type: "option"; group: string; option: ContextOption }
  | { type: "file"; group: string; path: string; dir: boolean };

export type PickSearch = { loading: boolean; error?: string; items: PickItem[] };

/** Rows per kind (and files): fewer while nothing is typed, when Recent leads. */
const PER_KIND = { empty: 3, query: 5 };
const FILES = { empty: 5, query: 8 };

/**
 * What the picker shows for `query`: Recent while nothing is typed, then each
 * kind's matches (`search`), then the files `searchFiles` finds. Asked again
 * once typing pauses; a kind that fails shows nothing, a file search that
 * fails says why.
 */
export function useContextSearch({
  query,
  scope,
  searchFiles,
  enabled = true,
}: {
  query: string;
  scope: MentionScope;
  searchFiles?: (query: string) => Promise<readonly { path: string; kind: "file" | "dir" }[]>;
  enabled?: boolean;
}): PickSearch {
  const all = useContextKinds();
  const recent = useRecentContext();
  const [found, setFound] = useState<PickSearch>({ loading: true, items: [] });
  const project = scope.project;
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    setFound((had) => ({ ...had, loading: true }));
    const empty = query.trim() === "";
    const timer = setTimeout(async () => {
      const where = project ? { project } : {};
      const groups = await Promise.all(
        all.map(async (kind) => {
          try {
            const options = await kind.search(query, where);
            return options
              .slice(0, empty ? PER_KIND.empty : PER_KIND.query)
              .map((option): PickItem => ({ type: "option", group: kind.label, option }));
          } catch {
            return [];
          }
        }),
      );
      let files: PickItem[] = [];
      let error: string | undefined;
      if (searchFiles) {
        try {
          files = (await searchFiles(query))
            .slice(0, empty ? FILES.empty : FILES.query)
            .map((f) => ({ type: "file", group: "Files", path: f.path, dir: f.kind === "dir" }));
        } catch (e) {
          error = e instanceof Error ? e.message : String(e);
        }
      }
      if (live) setFound({ loading: false, error, items: [...groups.flat(), ...files] });
    }, 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [enabled, query, project, all, searchFiles]);
  return useMemo(() => {
    if (query.trim() !== "") return found;
    const known = new Set(all.map((k) => k.kind));
    const lead = recent
      .filter((o) => known.has(o.kind))
      .map((option): PickItem => ({ type: "option", group: "Recent", option }));
    return { ...found, items: [...lead, ...found.items] };
  }, [found, recent, all, query]);
}

// ---- Pick mode ------------------------------------------------------------------
//
// The Context button switches a composer into pick mode (one composer at a
// time): every item dev-hub knows, wherever it is shown, is outlined under the
// pointer and a click (or Enter or Space) adds it to that composer, or removes
// it when it is there already, instead of opening it. Every other click outside
// the composer is ignored. Esc, the button again or a send ends it. As guild's
// picker (web/lib/pick.tsx), it works on the DOM: an item is pickable by the
// `data-context` attribute `pickable(option)` gives, or by being a sidebar tree
// row (`TREE_ITEM`) its kind's `fromTree` names.

/** The attribute that makes an element pickable; its value is the option as JSON. */
export const PICK_ATTR = "data-context";
/** On a mention chip: the link it names, which its kind's `fromMention` turns into an item when it is picked. */
export const PICK_MENTION = "data-context-mention";
/** On an element that could be picked but can't be now: the reason pick mode tips. */
export const PICK_HINT = "data-context-hint";

/** Spread on an element that stands for an item with none to pick yet: `{...pickHint("Choose lines first")}`. */
export const pickHint = (reason: string): Record<typeof PICK_HINT, string> => ({
  [PICK_HINT]: reason,
});

/** On a composer's root: clicks inside it work as usual while it picks. */
export const PICK_KEEP = "data-pick-keep";

/** Spread on the element that stands for an item: `<Card {...pickable(option)}>`. */
export function pickable(option: ContextOption): Record<typeof PICK_ATTR, string> {
  const { kind, target, params, title, insert, detail } = option;
  return {
    [PICK_ATTR]: JSON.stringify({
      kind,
      target,
      params: params ?? {},
      title,
      ...(insert !== undefined ? { insert } : {}),
      ...(detail !== undefined ? { detail } : {}),
    }),
  };
}

/** Core's `Mention` spreads this: the item is looked up only when pick mode asks, so it is never stale. */
export function pickableMention(
  kind: string,
  target: string,
  params: Record<string, string>,
  scope: MentionScope,
): Record<typeof PICK_MENTION, string> {
  return { [PICK_MENTION]: JSON.stringify({ kind, target, params, project: scope.project }) };
}

function mentionOption(raw: string | null, kinds: readonly ContextKind[]): ContextOption | null {
  const link = parsePickable(raw);
  const kind = link && kinds.find((k) => k.kind === link.kind);
  if (!link || !kind) return null;
  const { project } = JSON.parse(raw!) as { project?: unknown };
  const scope = typeof project === "string" ? { project } : {};
  const params = link.params ?? {};
  return kind.fromMention
    ? kind.fromMention(link.target, params, scope)
    : { kind: link.kind, target: link.target, params, title: link.target };
}

function parsePickable(raw: string | null): ContextOption | null {
  try {
    const o: unknown = JSON.parse(raw ?? "");
    if (!o || typeof o !== "object") return null;
    const { kind, target, title, params, insert, detail } = o as Record<string, unknown>;
    if (typeof kind !== "string" || typeof target !== "string") return null;
    const p =
      params && typeof params === "object"
        ? Object.fromEntries(
            Object.entries(params).filter((e): e is [string, string] => typeof e[1] === "string"),
          )
        : {};
    return {
      kind,
      target,
      params: p,
      title: typeof title === "string" ? title : target,
      ...(typeof insert === "string" ? { insert } : {}),
      ...(typeof detail === "string" ? { detail } : {}),
    };
  } catch {
    return null;
  }
}

/** Why the nearest marked element isn't an item, when it says (a hint, or its kind's `whyNot`). */
function pickReason(from: EventTarget | null, kinds: readonly ContextKind[]): string | null {
  for (let el = from instanceof Element ? from : null; el; el = el.parentElement) {
    if (el.hasAttribute(PICK_ATTR) || el.hasAttribute(TREE_ITEM)) return null;
    if (el.hasAttribute(PICK_HINT)) return el.getAttribute(PICK_HINT);
    if (el.hasAttribute(PICK_MENTION)) {
      try {
        const raw = JSON.parse(el.getAttribute(PICK_MENTION) ?? "") as {
          kind?: string;
          target?: string;
          params?: Record<string, string>;
          project?: string;
        };
        const kind = kinds.find((k) => k.kind === raw.kind);
        const scope = typeof raw.project === "string" ? { project: raw.project } : {};
        return kind?.whyNot?.(raw.target ?? "", raw.params ?? {}, scope) ?? null;
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * The item an element stands for, from it or its nearest marked ancestor: a
 * `data-context` element, or a sidebar row through its node and its kind's
 * `fromTree`. Null when the nearest marked element isn't an item.
 */
export function pickTarget(
  from: EventTarget | null,
  kinds: readonly ContextKind[],
): { el: HTMLElement; option: ContextOption } | null {
  for (let el = from instanceof Element ? from : null; el; el = el.parentElement) {
    if (el.hasAttribute(PICK_ATTR)) {
      const option = parsePickable(el.getAttribute(PICK_ATTR));
      return option ? { el: el as HTMLElement, option } : null;
    }
    if (el.hasAttribute(PICK_MENTION)) {
      const option = mentionOption(el.getAttribute(PICK_MENTION), kinds);
      return option ? { el: el as HTMLElement, option } : null;
    }
    if (el.hasAttribute(TREE_ITEM)) {
      const node = el.closest(`[${TREE_NODE}]`)?.getAttribute(TREE_NODE);
      const ref = node ? parseTreeKey(node) : null;
      const kind = ref && kinds.find((k) => (k.treeKind ?? k.kind) === ref.kind);
      const option = ref && kind?.fromTree?.(ref.id);
      return option ? { el: el as HTMLElement, option } : null;
    }
  }
  return null;
}

/** What a pick did: added, removed (it was there), or refused (the message is full). */
export type PickResult = "added" | "removed" | "full";

/** A composer picking: what it takes, what it holds, and the toggle. */
export type PickSession = {
  /** The chat this composer belongs to: a view's "Add to chat" goes there while it picks. */
  target?: ChatTarget;
  accepts: (option: ContextOption) => boolean;
  has: (option: ContextOption) => boolean;
  toggle: (option: ContextOption) => PickResult;
};

let picking: PickSession | null = null;
const pickListeners = new Set<() => void>();
const subscribePicking = (listener: () => void) => {
  pickListeners.add(listener);
  return () => void pickListeners.delete(listener);
};
const setPicking = (next: PickSession | null) => {
  if (next === picking) return;
  picking = next;
  for (const l of pickListeners) l();
};

/** Starts pick mode for one composer; another one picking stops. */
export const startPicking = (session: PickSession): void => setPicking(session);

/** Ends pick mode; with a session, only when that one is picking. */
export function stopPicking(session?: PickSession): void {
  if (!session || picking === session) setPicking(null);
}

export const currentPicking = (): PickSession | null => picking;

/** The composer picking now, or null. */
export const usePicking = (): PickSession | null =>
  useSyncExternalStore(subscribePicking, currentPicking, currentPicking);

const SWALLOWED = [
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "click",
  "dblclick",
  "auxclick",
  "contextmenu",
  "dragstart",
  "submit",
] as const;
const HOVERS = ["pointerover", "pointerout", "pointermove", "mouseover", "mouseout", "mousemove"];
/** Where clicks go on as usual: the composers, and menus or lists opened from one. core/ui/theme.css's pick-mode cursor rule lists the same; change both together. */
const KEEP = `[${PICK_KEEP}], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]`;
const MARKED = `[${PICK_ATTR}], [${PICK_MENTION}], [${TREE_ITEM}]`;
const FOCUSABLE = "a[href], button, input, select, textarea, [tabindex]";
const NATIVE = "a[href], button, input, select, textarea, summary";
const TYPING = "input, textarea, select, [contenteditable]";

/**
 * Pick mode on the page for `session`: outlines the item under the pointer or
 * focus (`data-context-hover`), marks every pickable item
 * (`data-context-pickable`, and a tab stop where it has none) and every picked
 * one (`data-context-picked`), and turns a click, Enter or Space on one into
 * `session.toggle`. Returns `refresh` (mark again, after the picks changed)
 * and `stop`, which puts the page back.
 */
export function watchPicks(
  session: PickSession,
  {
    kinds,
    onHover,
    onHint,
    onPick,
    onStop,
    doc = document,
  }: {
    kinds: readonly ContextKind[];
    onHover?: (option: ContextOption | null) => void;
    /** The reason under the pointer or focus that nothing can be picked there; null when there is none. */
    onHint?: (reason: string | null) => void;
    onPick?: (option: ContextOption, result: PickResult) => void;
    onStop: () => void;
    doc?: Document;
  },
): { refresh: () => void; stop: () => void } {
  const win = doc.defaultView!;
  const root = doc.documentElement;
  root.setAttribute("data-picking", "");
  const kept = (t: EventTarget | null) => t instanceof Element && t.closest(KEEP) !== null;
  const target = (t: EventTarget | null) => {
    if (kept(t)) return null;
    const found = pickTarget(t, kinds);
    return found && session.accepts(found.option) ? found : null;
  };

  const marked = new Set<HTMLElement>();
  const refresh = () => {
    const now = new Set<HTMLElement>();
    for (const el of doc.querySelectorAll<HTMLElement>(MARKED)) {
      const found = pickTarget(el, kinds);
      if (found?.el !== el || !session.accepts(found.option) || kept(el)) continue;
      now.add(el);
      el.setAttribute("data-context-pickable", "");
      if (!el.matches(FOCUSABLE)) {
        el.setAttribute("tabindex", "0");
        el.setAttribute("data-context-tabindex", "");
      }
      el.toggleAttribute("data-context-picked", session.has(found.option));
      // An item that is no control of its own is one while it picks: a button, named by its title.
      if (!el.hasAttribute("role") && !el.matches(NATIVE)) {
        el.setAttribute("role", "button");
        el.setAttribute("data-context-role", "");
        if (!el.hasAttribute("aria-label")) {
          el.setAttribute("aria-label", found.option.title);
          el.setAttribute("data-context-label", "");
        }
      }
    }
    for (const el of marked) if (!now.has(el)) unmark(el);
    marked.clear();
    for (const el of now) marked.add(el);
  };
  const unmark = (el: HTMLElement) => {
    el.removeAttribute("data-context-pickable");
    el.removeAttribute("data-context-picked");
    if (el.hasAttribute("data-context-role")) {
      el.removeAttribute("role");
      el.removeAttribute("data-context-role");
    }
    if (el.hasAttribute("data-context-label")) {
      el.removeAttribute("aria-label");
      el.removeAttribute("data-context-label");
    }
    if (el.hasAttribute("data-context-tabindex")) {
      el.removeAttribute("tabindex");
      el.removeAttribute("data-context-tabindex");
    }
  };

  let hovered: HTMLElement | null = null;
  const hover = (found: { el: HTMLElement; option: ContextOption } | null) => {
    if (found?.el === hovered) return;
    hovered?.removeAttribute("data-context-hover");
    hovered = found?.el ?? null;
    hovered?.setAttribute("data-context-hover", "");
    onHover?.(found?.option ?? null);
  };
  let hinted: string | null = null;
  const hint = (reason: string | null) => {
    if (reason === hinted) return;
    hinted = reason;
    onHint?.(reason);
  };
  const pick = (option: ContextOption) => {
    const result = session.toggle(option);
    onPick?.(option, result);
    refresh();
  };

  // Hover cards and tooltips stay shut while picking: only the outline answers the pointer.
  const over = (e: Event) => {
    if (e.type !== "focusin" && !kept(e.target)) e.stopPropagation();
    if (e.type === "pointerover" || e.type === "focusin") {
      const found = target(e.target);
      hover(found);
      hint(found || kept(e.target) ? null : pickReason(e.target, kinds));
    }
  };
  const swallow = (e: Event) => {
    if (kept(e.target)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type !== "click") return;
    const found = target(e.target);
    if (found) pick(found.option);
  };
  const key = (e: KeyboardEvent) => {
    const t = e.target instanceof Element ? e.target : null;
    if (e.key === "Escape") {
      // A menu or list open in the composer closes first.
      if (t?.closest('[role="menu"], [role="listbox"], [aria-expanded="true"]')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onStop();
      return;
    }
    // Outside the composer the keys that work a control (and open a menu) pick or do nothing.
    const menuKey = e.key === "ArrowDown" && t?.closest("[aria-haspopup]");
    if (e.key !== "Enter" && e.key !== " " && !menuKey) return;
    if (!t || kept(t) || t.closest(TYPING)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (menuKey) return;
    const found = pickTarget(t, kinds);
    if (found && session.accepts(found.option)) pick(found.option);
  };

  let frame = 0;
  const observer = new win.MutationObserver(() => {
    if (frame) return;
    frame = win.requestAnimationFrame(() => {
      frame = 0;
      refresh();
    });
  });
  observer.observe(doc.body, { childList: true, subtree: true });
  for (const type of HOVERS) win.addEventListener(type, over, true);
  win.addEventListener("focusin", over, true);
  for (const type of SWALLOWED) win.addEventListener(type, swallow, true);
  win.addEventListener("keydown", key, true);
  refresh();

  return {
    refresh,
    stop: () => {
      observer.disconnect();
      if (frame) win.cancelAnimationFrame(frame);
      for (const type of HOVERS) win.removeEventListener(type, over, true);
      win.removeEventListener("focusin", over, true);
      for (const type of SWALLOWED) win.removeEventListener(type, swallow, true);
      win.removeEventListener("keydown", key, true);
      root.removeAttribute("data-picking");
      hover(null);
      hint(null);
      for (const el of marked) unmark(el);
      marked.clear();
    },
  };
}
