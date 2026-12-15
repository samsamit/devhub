// `hub.context` (docs/specs/context-picker.md, ADR 0007): reads the items the
// person attached to a message, each through the provider its feature
// registers (`Feature.context`), and writes the block that goes with the
// message. The person's alone: what it reads goes into a message as their pick.

import { z } from "zod";
import {
  CONTEXT_ITEMS_MAX,
  CONTEXT_MODES,
  contextBlock,
  estimateTokens,
  type ContextChat,
  type ContextMode,
  type ContextPiece,
} from "./context-block.ts";
import type { Feature } from "./feature.ts";
import { defineVerb, type VerbContext } from "./verbs.ts";

export type { ContextChat };

/**
 * What a provider reads: the item's target and params, as its mention link
 * names them; the chat it goes to, when the composer has one; and whether the
 * block goes with a message now (`sending`), so a provider may note what that
 * chat got (a pinned page's revision). Sizing a chip is never `sending`.
 */
export type ContextRef = {
  target: string;
  params: Record<string, string>;
  chat?: ContextChat;
  sending?: boolean;
};

/**
 * A feature's reader for one kind of item it owns (`ticket`, `session`): its
 * title and text for a chat, or null when there is no such item. Text only
 * from the item itself: never environment values, keys, account or provider
 * details. Core caps it, escapes it and wraps it as data.
 */
export type ContextProvider = {
  /** The mention kind, e.g. "ticket"; unique across features. */
  kind: string;
  read: (
    ref: ContextRef,
    mode: Exclude<ContextMode, "link">,
    ctx: VerbContext,
  ) => Promise<{ title: string; text: string } | null>;
};

const Item = z.object({
  kind: z.string().min(1).describe("The item's kind, e.g. ticket, session, room, page."),
  target: z.string().min(1).describe("What its mention link names, e.g. T-12 or a session id."),
  params: z
    .record(z.string(), z.string())
    .default({})
    .describe("Its link's params, e.g. { project }."),
  mode: z
    .enum(CONTEXT_MODES)
    .describe("brief (a short summary), full (its whole text, capped) or link (its link only)."),
});

/** `hub.context`, reading through the running features' providers. */
export function contextVerb(running: () => readonly Feature[]) {
  const providerOf = (kind: string) =>
    running()
      .flatMap((f) => f.context ?? [])
      .find((p) => p.kind === kind);

  async function piece(
    item: z.infer<typeof Item>,
    where: { chat?: ContextChat; sending: boolean },
    ctx: VerbContext,
  ): Promise<ContextPiece> {
    const provider = providerOf(item.kind);
    let read: { title: string; text: string } | null = null;
    try {
      read = provider
        ? await provider.read(
            { target: item.target, params: item.params, ...where },
            item.mode === "link" ? "brief" : item.mode,
            ctx,
          )
        : null;
    } catch (error) {
      // Sent as not found; the reason stays in the server's log, never in a message.
      console.error(`context provider "${item.kind}" failed`, error);
    }
    return {
      ...item,
      title: read?.title ?? null,
      text: read ? (item.mode === "link" ? null : read.text) : null,
    };
  }

  return defineVerb({
    name: "hub.context",
    scope: "beyond",
    risk: "read",
    agents: false,
    description:
      "Reads the items the user attaches to a chat message (tickets, sessions, rooms, pages) " +
      "through their features, and returns the block that goes after the message: each item's " +
      "brief, full text or link, tagged as data. Only the user may call it, not an agent.",
    input: z.object({
      items: z.array(Item).max(CONTEXT_ITEMS_MAX).describe("The items, in the order they go."),
      chat: z
        .object({ kind: z.enum(["session", "room"]), id: z.string().min(1) })
        .optional()
        .describe("The session or room the message goes to, for pinned items' changes."),
      sending: z
        .boolean()
        .default(false)
        .describe("True when the block goes with a message now; false to size chips."),
    }),
    output: z.object({
      text: z.string().describe("The block to append to the message; empty without items."),
      items: z
        .array(
          Item.extend({
            title: z.string().nullable().describe("Its title; null when it wasn't found."),
            tokens: z.number().describe("Roughly how many tokens it adds."),
          }),
        )
        .describe("Each item as it goes."),
    }),
    run: async ({ items, chat, sending }, ctx) => {
      const where = { ...(chat ? { chat } : {}), sending };
      const pieces = await Promise.all(items.map((item) => piece(item, where, ctx)));
      return {
        text: contextBlock(pieces),
        items: pieces.map(({ text: _text, ...p }, i) => ({
          ...p,
          tokens: estimateTokens(contextBlock([pieces[i]!])),
        })),
      };
    },
  });
}
