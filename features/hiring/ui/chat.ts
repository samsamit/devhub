// The person's chat with the recruiter (T-54, docs/specs/hiring-discuss.md):
// the recruiter's one session, opened as a chat in a pane, with what it is
// about pinned to its composer as context (core's pinned chips, ADR 0008): the
// candidate it was opened from, named with the revision the person sees, or
// all candidates. The pins live in this browser; the server's provider
// (`../context.ts`) writes what goes, and notes the revision each chat got.

import {
  matchOptions,
  observable,
  openView,
  type ContextChat,
  type ContextKind,
  type ContextOption,
  type PaneId,
} from "@dev-hub/core/client";
import { UserPlusIcon } from "lucide-react";
import type { Candidate } from "../contract.ts";
import { candidateStore, knowRecruiter, startLoading, startRecruiter } from "./data.ts";

/** The target that stands for every waiting candidate and open brief (the server's too). */
export const ALL_CANDIDATES = "all";

type Pin = { target: string; project?: string };
type Pins = Record<string, readonly Pin[]>;

const KEY = "dev-hub.hiring.chatPins";
const chatKey = (chat: ContextChat) => `${chat.kind}:${chat.id}`;

export function storedPins(): Pins {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== "object") return {};
    // Only well-formed lists of pins: anything else stored under a chat is dropped.
    const pins: Record<string, Pin[]> = {};
    for (const [chat, list] of Object.entries(parsed)) {
      if (!Array.isArray(list)) continue;
      const kept = list.filter(
        (p): p is Pin =>
          !!p &&
          typeof (p as Pin).target === "string" &&
          ((p as Pin).project === undefined || typeof (p as Pin).project === "string"),
      );
      if (kept.length > 0) pins[chat] = kept;
    }
    return pins;
  } catch {
    return {};
  }
}

/** The pins, by chat: what each chat's composer sends along. */
export const chatPins = observable<Pins>(storedPins());

function setPins(chat: ContextChat, pins: readonly Pin[]): void {
  const next = { ...chatPins.get() };
  if (pins.length === 0) delete next[chatKey(chat)];
  else next[chatKey(chat)] = pins;
  chatPins.set(next);
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Kept for this page's life only.
  }
}

export const candidateOption = (c: Candidate): ContextOption => ({
  kind: "candidate",
  target: c.id,
  params: { project: c.projectId },
  title: `Candidate ${c.name} · revision ${c.revision}`,
  detail: c.status,
});

const allOption: ContextOption = {
  kind: "candidate",
  target: ALL_CANDIDATES,
  title: "All candidates",
  detail: "waiting candidates and open briefs",
};

const optionOf = (pin: Pin): ContextOption => {
  if (pin.target === ALL_CANDIDATES) return allOption;
  const c = candidateStore.getState().items.get(pin.target);
  return c
    ? candidateOption(c)
    : {
        kind: "candidate",
        target: pin.target,
        ...(pin.project ? { params: { project: pin.project } } : {}),
        title: "Candidate",
      };
};

const noOptions: readonly ContextOption[] = [];
const cache = new Map<string, { sig: string; options: readonly ContextOption[] }>();

/** The options pinned to a chat; the same array while neither the pins nor their titles moved. */
export function pinnedTo(chat: ContextChat): readonly ContextOption[] {
  const key = chatKey(chat);
  const pins = chatPins.get()[key] ?? [];
  const options = pins.map(optionOf);
  const sig = options.map((o) => `${o.target}:${o.title}:${o.detail ?? ""}`).join("|");
  const had = cache.get(key);
  if (had?.sig === sig) return had.options;
  const next = options.length === 0 ? noOptions : options;
  cache.set(key, { sig, options: next });
  return next;
}

const pinOf = (o: ContextOption): Pin => ({
  target: o.target,
  ...(o.params?.project ? { project: o.params.project } : {}),
});

export const candidatesContext: ContextKind = {
  kind: "candidate",
  label: "Candidates",
  icon: UserPlusIcon,
  order: 60,
  search: (query) => {
    const all = [...candidateStore.getState().items.values()]
      .filter((c) => c.status === "waiting")
      .map(candidateOption);
    return matchOptions([allOption, ...all], query);
  },
  pinned: {
    subscribe: (listener) => {
      // Listening keeps the candidates (the chips' titles) and the recruiter known.
      const stop = startLoading();
      knowRecruiter();
      const offPins = chatPins.subscribe(listener);
      const offCandidates = candidateStore.subscribe(listener);
      return () => {
        offPins();
        offCandidates();
        stop();
      };
    },
    get: pinnedTo,
    pin: async (option, chat) => {
      const pins = chatPins.get()[chatKey(chat)] ?? [];
      if (pins.some((p) => p.target === option.target)) return;
      setPins(chat, [...pins, pinOf(option)]);
    },
    unpin: async (option, chat) => {
      setPins(
        chat,
        (chatPins.get()[chatKey(chat)] ?? []).filter((p) => p.target !== option.target),
      );
    },
  },
};

/** Pins what the recruiter's chat is about: one candidate, or all of them. */
export function focusRecruiterChat(
  sessionId: string,
  about: Pick<Candidate, "id" | "projectId"> | null,
): void {
  setPins({ kind: "session", id: sessionId }, [
    about ? { target: about.id, project: about.projectId } : { target: ALL_CANDIDATES },
  ]);
}

/**
 * "Chat with recruiter": starts the recruiter when it isn't there (the
 * person's verb; nothing when it runs), pins what the chat is about and opens
 * its session in the right pane, or the center when asked from the right.
 */
export async function chatWithRecruiter(
  about: Pick<Candidate, "id" | "projectId"> | null,
  from: PaneId = "center",
): Promise<string> {
  const sessionId = await startRecruiter();
  focusRecruiterChat(sessionId, about);
  openView({ kind: "session", params: { id: sessionId } }, from === "right" ? "center" : "right");
  return sessionId;
}
