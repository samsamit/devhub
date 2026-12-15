// The browser's context layer (docs/specs/context-picker.md 1, 2): matching,
// Recent, the draft's chips, the budget and the @ trigger.

import { describe, expect, it } from "vite-plus/test";
import {
  addChip,
  atTrigger,
  chipTokens,
  contextBudget,
  createRecentStore,
  matchOptions,
  optionKey,
  removeChip,
  setChipMode,
  totalTokens,
  type ContextChip,
  type ContextOption,
} from "./context.ts";

const opt = (target: string, title: string, extra: Partial<ContextOption> = {}): ContextOption => ({
  kind: "ticket",
  target,
  params: { project: "p1" },
  title,
  ...extra,
});

describe("matchOptions", () => {
  const options = [
    opt("T-1", "Export invoices"),
    opt("T-2", "Invoice PDF layout"),
    opt("T-3", "Login flake", { detail: "invoice-related" }),
    opt("T-12", "Other"),
  ];
  it("ranks a title or key prefix first, then a match inside, then the detail", () => {
    expect(matchOptions(options, "invoice").map((o) => o.target)).toEqual(["T-2", "T-1", "T-3"]);
    expect(matchOptions(options, "t-1").map((o) => o.target)).toEqual(["T-1", "T-12"]);
  });
  it("gives every option for no query, up to the limit", () => {
    expect(matchOptions(options, "", 2)).toHaveLength(2);
  });
});

describe("Recent", () => {
  const storage = () => {
    const data = new Map<string, string>();
    return {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    };
  };
  it("keeps the last 8 picked, latest first, each once, across page loads", () => {
    const s = storage();
    const recent = createRecentStore(s);
    for (let i = 1; i <= 10; i++) recent.remember(opt(`T-${i}`, `Ticket ${i}`));
    recent.remember(opt("T-5", "Ticket 5 renamed"));
    expect(recent.get().map((o) => o.target)).toEqual([
      "T-5",
      "T-10",
      "T-9",
      "T-8",
      "T-7",
      "T-6",
      "T-4",
      "T-3",
    ]);
    expect(createRecentStore(s).get()[0]).toMatchObject({
      target: "T-5",
      title: "Ticket 5 renamed",
    });
  });
  it("ignores what it can't read", () => {
    const s = storage();
    s.setItem(
      "dev-hub.context.recent",
      '[{"kind":1},"x",{"kind":"page","target":"a","title":"A"}]',
    );
    expect(createRecentStore(s).get()).toEqual([
      { kind: "page", target: "a", params: {}, title: "A" },
    ]);
  });
});

describe("the draft's chips", () => {
  const a = opt("T-1", "One");
  const b = opt("T-2", "Two");
  it("adds each item once, in order, Brief by default, at most 10", () => {
    let chips: readonly ContextChip[] = [];
    chips = addChip(chips, a);
    chips = addChip(chips, b);
    chips = addChip(chips, a);
    expect(chips.map((c) => [c.option.target, c.mode])).toEqual([
      ["T-1", "brief"],
      ["T-2", "brief"],
    ]);
    for (let i = 3; i <= 12; i++) chips = addChip(chips, opt(`T-${i}`, `${i}`));
    expect(chips).toHaveLength(10);
  });
  it("tells items of two projects with the same key apart", () => {
    expect(optionKey(a)).not.toBe(optionKey({ ...a, params: { project: "p2" } }));
  });
  it("removes and switches mode by key", () => {
    let chips = addChip(addChip([], a), b);
    chips = setChipMode(chips, optionKey(b), "full");
    expect(chips[1]!.mode).toBe("full");
    chips = removeChip(chips, optionKey(a));
    expect(chips.map((c) => c.option.target)).toEqual(["T-2"]);
  });
  it("counts the tokens of each chip's mode once its sizes are known", () => {
    const sized: ContextChip = {
      option: a,
      mode: "full",
      sizes: { brief: 300, full: 9000, link: 30, changes: 300 },
    };
    expect(chipTokens(sized)).toBe(9000);
    expect(chipTokens({ ...sized, mode: "link" })).toBe(30);
    expect(chipTokens({ option: a, mode: "brief" })).toBe(0);
    expect(totalTokens([sized, { ...sized, mode: "brief" }])).toBe(9300);
  });
});

describe("contextBudget", () => {
  it("reads against the free context when the window is known", () => {
    expect(contextBudget(10_000, { usedTokens: 40_000, maxTokens: 200_000 })).toEqual({
      free: 160_000,
      large: false,
    });
    expect(contextBudget(41_000, { usedTokens: 40_000, maxTokens: 200_000 }).large).toBe(true);
  });
  it("asks above 20k tokens when it isn't", () => {
    expect(contextBudget(19_000, null)).toEqual({ free: null, large: false });
    expect(contextBudget(21_000, null).large).toBe(true);
  });
});

describe("atTrigger", () => {
  it("is an @ at the start of a word, up to the caret", () => {
    expect(atTrigger("@", 1)).toEqual({ query: "", start: 0, end: 1 });
    expect(atTrigger("see @T-1 now", 8)).toEqual({ query: "T-1", start: 4, end: 8 });
    expect(atTrigger("line\n@pa", 8)).toEqual({ query: "pa", start: 5, end: 8 });
  });
  it("is none inside a word, after a space or for a quoted path", () => {
    expect(atTrigger("me@x.com", 8)).toBeNull();
    expect(atTrigger("@T-1 x", 6)).toBeNull();
    expect(atTrigger('@"my file', 9)).toBeNull();
  });
});
