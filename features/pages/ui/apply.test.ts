// The pages store's apply: saves upsert newest first, removals remove, and an
// unchanged or older page keeps the state as it was.

import { fromItems } from "@dev-hub/core/client";
import { describe, expect, it } from "vite-plus/test";
import type { Page } from "../contract.ts";
import { applyPagesEvent, itemOf, putPage, type PageItem } from "./apply.ts";

const page = (id: string, revision: number, updatedAt: string, html = `<p>${id}</p>`): Page => ({
  id,
  projectId: "p1",
  title: id,
  html,
  revision,
  ticket: null,
  chats: [],
  files: [],
  createdBy: null,
  updatedBy: null,
  createdAt: "2026-12-03T09:00:00.000Z",
  updatedAt,
});
const empty = fromItems<PageItem>([], (p) => p.id);
const saved = (p: Page) => ({ type: "pages.saved", page: p });

describe("applyPagesEvent", () => {
  it("adds saved pages newest first and moves a changed one to the front", () => {
    let s = applyPagesEvent(empty, saved(page("a", 1, "2026-12-03T09:00:01Z")));
    s = applyPagesEvent(s, saved(page("b", 1, "2026-12-03T09:00:02Z")));
    expect(s.ids).toEqual(["b", "a"]);
    s = applyPagesEvent(s, saved(page("a", 2, "2026-12-03T09:00:03Z", "<p>new</p>")));
    expect(s.ids).toEqual(["a", "b"]);
    expect(s.items.get("a")?.html).toBe("<p>new</p>");
  });

  it("keeps the other pages' objects, and the state for an event about none of them", () => {
    const s = applyPagesEvent(empty, saved(page("a", 1, "2026-12-03T09:00:01Z")));
    const t = applyPagesEvent(s, saved(page("b", 1, "2026-12-03T09:00:02Z")));
    expect(t.items.get("a")).toBe(s.items.get("a"));
    expect(applyPagesEvent(t, { type: "sessions.upserted" })).toBe(t);
  });

  it("ignores an older revision and the same one again", () => {
    const s = applyPagesEvent(empty, saved(page("a", 2, "2026-12-03T09:00:02Z", "<p>2</p>")));
    expect(applyPagesEvent(s, saved(page("a", 1, "2026-12-03T09:00:01Z")))).toBe(s);
    expect(applyPagesEvent(s, saved(page("a", 2, "2026-12-03T09:00:02Z", "<p>2</p>")))).toBe(s);
  });

  it("keeps the HTML when a list brings the same revision without it", () => {
    const s = applyPagesEvent(empty, saved(page("a", 1, "2026-12-03T09:00:01Z")));
    const listed = { ...itemOf(page("a", 1, "2026-12-03T09:00:01Z")), html: null };
    expect(putPage(s, listed)).toBe(s);
  });

  it("removes a removed page", () => {
    const s = applyPagesEvent(empty, saved(page("a", 1, "2026-12-03T09:00:01Z")));
    const t = applyPagesEvent(s, { type: "pages.removed", projectId: "p1", id: "a" });
    expect(t.ids).toEqual([]);
    expect(t.items.has("a")).toBe(false);
  });
});
