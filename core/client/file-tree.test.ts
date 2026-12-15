// The file tree's remembered width and collapse (T-75): what a saved value reads as, and that
// both survive a reload.

import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createFileTreeStore } from "./file-tree.ts";

const saved = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => saved.get(k) ?? null,
  setItem: (k: string, v: string) => void saved.set(k, v),
});

/** The state as a page load reads it. */
const load = () => createFileTreeStore("tree");

beforeEach(() => saved.clear());

describe("the file tree's state", () => {
  it.each([
    ["nothing saved", null, { width: 224, collapsed: false }],
    ["a saved state", '{"width":300.4,"collapsed":true}', { width: 300, collapsed: true }],
    ["a width under the minimum", '{"width":20}', { width: 160, collapsed: false }],
    ["a width over the maximum", '{"width":9000}', { width: 480, collapsed: false }],
    ["values of another kind", '{"width":"wide","collapsed":1}', { width: 224, collapsed: false }],
    ["text that isn't JSON", "{oops", { width: 224, collapsed: false }],
  ])("reads %s", (_, text, state) => {
    if (text !== null) saved.set("tree", text);
    expect(load().get()).toEqual(state);
  });

  it("keeps the width while collapsed, and both over a reload", () => {
    const tree = load();
    tree.change({ width: 320 });
    tree.change({ collapsed: true });
    expect(load().get()).toEqual({ width: 320, collapsed: true });
  });
});
