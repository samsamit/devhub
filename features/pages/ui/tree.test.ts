// Pages in the sidebar's tree: each project's pages in its folder, the latest
// change first, and a linked page claimed under its ticket.

import { fromItems } from "@dev-hub/core/client";
import { describe, expect, it } from "vite-plus/test";
import type { PageItem } from "./apply.ts";
import { FOLDER, PAGE, pageNodes, placementOf } from "./tree.ts";

const item = (id: string, projectId: string, ticket: string | null = null): PageItem => ({
  id,
  projectId,
  title: id,
  html: null,
  revision: 1,
  size: 1,
  ticket: ticket ? { id: ticket, key: "T-1" } : null,
  chats: [],
  files: [],
  createdBy: null,
  updatedBy: null,
  createdAt: "2026-12-03T09:00:00Z",
  updatedAt: "2026-12-03T09:00:00Z",
});

describe("pageNodes", () => {
  it("puts pages in their project's folder, in order, and claims linked ones for their ticket", () => {
    const state = fromItems([item("b", "p1", "t1"), item("a", "p1"), item("c", "p2")], (p) => p.id);
    const { nodes, claims } = pageNodes(state);
    expect(nodes.filter((n) => n.kind === PAGE).map((n) => [n.id, n.parent?.id])).toEqual([
      ["b", "p1"],
      ["a", "p1"],
      ["c", "p2"],
    ]);
    expect(nodes.filter((n) => n.kind === FOLDER).map((n) => n.parent)).toEqual([
      { kind: "project", id: "p1" },
      { kind: "project", id: "p2" },
    ]);
    expect(claims).toEqual([
      { child: { kind: PAGE, id: "b" }, parent: { kind: "ticket", id: "t1" } },
    ]);
  });

  it("has no folder for a project without pages", () => {
    expect(pageNodes(fromItems<PageItem>([], (p) => p.id)).nodes).toEqual([]);
  });

  it("moves only when a page's place, project or ticket changes", () => {
    const one = fromItems([item("a", "p1")], (p) => p.id);
    const saved = fromItems([{ ...item("a", "p1"), revision: 2, title: "renamed" }], (p) => p.id);
    expect(placementOf(saved)).toBe(placementOf(one));
    expect(placementOf(fromItems([item("a", "p1", "t1")], (p) => p.id))).not.toBe(placementOf(one));
  });
});
