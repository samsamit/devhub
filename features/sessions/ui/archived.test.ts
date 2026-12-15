import { describe, expect, it } from "vite-plus/test";
import type { SessionSummary } from "../chat.ts";
import { archivedIds } from "./archived.ts";

const s = (id: string, over: Partial<SessionSummary> = {}) =>
  ({
    id,
    projectId: "p1",
    parentId: null,
    updatedAt: `2026-01-0${id}T00:00:00Z`,
    archivedAt: "2026-02-01T00:00:00Z",
    ...over,
  }) as SessionSummary;
const live = (...items: SessionSummary[]) => new Map(items.map((x) => [x.id, x]));

describe("archivedIds", () => {
  it("starts from the loaded list, newest first", () => {
    expect(archivedIds([s("1"), s("2")], live(), "p1", false)).toEqual(["2", "1"]);
  });
  it("follows the store: an archive joins, an unarchive leaves, other projects and subsessions don't count", () => {
    const store = live(
      s("3"),
      s("1", { archivedAt: null }),
      s("4", { projectId: "p2" }),
      s("5", { parentId: "3" }),
      s("2"),
    );
    expect(archivedIds([s("1"), s("2")], store, "p1", true)).toEqual(["3", "2"]);
  });
  it("drops a session the loaded store no longer has: it was deleted", () => {
    expect(archivedIds([s("1"), s("2")], live(s("1")), "p1", true)).toEqual(["1"]);
    expect(archivedIds([s("1"), s("2")], live(s("1")), "p1", false)).toEqual(["2", "1"]);
  });
});
