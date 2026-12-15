// hub.context at the verb seam (docs/specs/context-picker.md 4, 5).

import { describe, expect, it } from "vite-plus/test";
import {
  BRIEF_MAX,
  createEventBus,
  createRegistry,
  createVerbContext,
  defineFeature,
  openDatabase,
  splitContext,
  type ContextProvider,
} from "../index.ts";

type Out = {
  text: string;
  items: { kind: string; target: string; mode: string; title: string | null; tokens: number }[];
};

const notes: ContextProvider = {
  kind: "note",
  read: async ({ target, params }, mode) =>
    target === "gone"
      ? null
      : target === "boom"
        ? Promise.reject(new Error("db exploded at /secret/path"))
        : target === "huge"
          ? { title: "Huge", text: "x".repeat(BRIEF_MAX * 3) }
          : {
              title: `Note ${target}`,
              text: `${mode} of ${target}${params.project ? ` in ${params.project}` : ""}`,
            },
};

function hub() {
  const db = openDatabase(":memory:");
  const feature = defineFeature({
    name: "notes",
    description: "Notes, for these tests.",
    verbs: [],
    context: [notes],
  });
  const ctx = createVerbContext({ registry: createRegistry([feature]), db, bus: createEventBus() });
  const run = async (items: unknown[], more: Record<string, unknown> = {}) =>
    (await ctx.call!("hub.context", { items, ...more })) as Out;
  return { ctx, run };
}

describe("hub.context", () => {
  it("passes the chat and whether it is sending to providers, and writes the changes mode", async () => {
    const seen: unknown[] = [];
    const db = openDatabase(":memory:");
    const feature = defineFeature({
      name: "notes",
      description: "Notes, for these tests.",
      verbs: [],
      context: [
        {
          kind: "note",
          read: async (ref, mode) => {
            seen.push({ chat: ref.chat, sending: ref.sending, mode });
            return { title: "N", text: `${mode} text` };
          },
        },
      ],
    });
    const ctx = createVerbContext({
      registry: createRegistry([feature]),
      db,
      bus: createEventBus(),
    });
    const out = (await ctx.call!("hub.context", {
      items: [{ kind: "note", target: "a", mode: "changes" }],
      chat: { kind: "session", id: "s-1" },
      sending: true,
    })) as Out;
    await ctx.call!("hub.context", { items: [{ kind: "note", target: "a", mode: "brief" }] });
    expect(seen).toEqual([
      { chat: { kind: "session", id: "s-1" }, sending: true, mode: "changes" },
      { chat: undefined, sending: false, mode: "brief" },
    ]);
    expect(out.text).toContain('mode="changes"');
    expect(out.text).toContain("changes text");
    expect(splitContext(`hi\n\n${out.text}`).items[0]!.mode).toBe("changes");
  });

  it("reads each item through its feature's provider and writes the block", async () => {
    const h = hub();
    const out = await h.run([
      { kind: "note", target: "a", params: { project: "p1" }, mode: "brief" },
      { kind: "note", target: "b", mode: "full" },
      { kind: "note", target: "c", mode: "link" },
    ]);
    expect(out.items.map((i) => [i.target, i.mode, i.title])).toEqual([
      ["a", "brief", "Note a"],
      ["b", "full", "Note b"],
      ["c", "link", "Note c"],
    ]);
    expect(out.items[0]!.tokens).toBeGreaterThan(0);
    expect(out.text).toContain("brief of a in p1");
    expect(out.text).toContain("full of b");
    expect(out.text).not.toContain("of c");
    expect(splitContext(`hi\n\n${out.text}`).items.map((i) => i.target)).toEqual(["a", "b", "c"]);
  });

  it("sends an unknown kind, a missing item or a failing provider as not found", async () => {
    const h = hub();
    const out = await h.run([
      { kind: "nope", target: "x", mode: "brief" },
      { kind: "note", target: "gone", mode: "brief" },
      { kind: "note", target: "boom", mode: "brief" },
    ]);
    expect(out.items.every((i) => i.title === null)).toBe(true);
    expect(out.text.match(/found="false"/g)).toHaveLength(3);
    expect(out.text).not.toContain("/secret/path");
  });

  it("caps an item at its mode's size, and counts what goes", async () => {
    const h = hub();
    const out = await h.run([{ kind: "note", target: "huge", mode: "brief" }]);
    expect(out.text.length).toBeLessThan(BRIEF_MAX + 600);
    expect(out.items[0]!.tokens).toBeLessThan((BRIEF_MAX + 600) / 4);
  });

  it("takes at most 10 items", async () => {
    const h = hub();
    const items = Array.from({ length: 11 }, (_, i) => ({
      kind: "note",
      target: `n${i}`,
      mode: "link",
    }));
    await expect(h.run(items)).rejects.toThrow();
  });

  it("is the person's alone: an agent can't read items through it", async () => {
    const h = hub();
    const agent = h.ctx.as!("agent");
    await expect(
      agent.call!("hub.context", { items: [{ kind: "note", target: "a", mode: "brief" }] }),
    ).rejects.toThrow(/user's to call/);
  });
});
