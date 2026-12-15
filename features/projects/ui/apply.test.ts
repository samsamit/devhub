import { emptyState, fromItems } from "@dev-hub/core/client";
import { expect, it } from "vite-plus/test";
import type { Project } from "../project.ts";
import { applyProjectsEvent } from "./apply.ts";
import { projectNodes } from "./tree.ts";

const project = (id: string): Project => ({
  id,
  name: id,
  path: `/work/${id}`,
  addedAt: "2026-11-18T10:00:00.000Z",
  hidden: false,
});
const a = project("a");
const b = project("b");

it("appends an added project and keeps the others' identity", () => {
  const s0 = fromItems([a], (p) => p.id);
  const s1 = applyProjectsEvent(s0, { type: "projects.added", project: b });
  expect(s1.ids).toEqual(["a", "b"]);
  expect(s1.items.get("a")).toBe(a);
});

it("keeps one row when the same project arrives twice (the add form's result, then the event)", () => {
  const s1 = applyProjectsEvent(
    fromItems([a], (p) => p.id),
    { type: "projects.added", project: { ...a } },
  );
  expect(s1.ids).toEqual(["a"]);
});

it("removes a project, and ignores an unknown id or another feature's event", () => {
  const s0 = fromItems([a, b], (p) => p.id);
  expect(applyProjectsEvent(s0, { type: "projects.removed", id: "a" }).ids).toEqual(["b"]);
  expect(applyProjectsEvent(s0, { type: "projects.removed", id: "zz" })).toBe(s0);
  expect(applyProjectsEvent(s0, { type: "sessions.started" })).toBe(s0);
  expect(applyProjectsEvent(emptyState, { type: "projects.removed", id: "a" })).toBe(emptyState);
});

it("keeps a hidden project with its flag, for the list's hidden ones; the tree leaves it out", () => {
  const s0 = fromItems([a], (p) => p.id);
  const added = applyProjectsEvent(s0, {
    type: "projects.added",
    project: { ...b, hidden: true },
  });
  expect(added.items.get(b.id)?.hidden).toBe(true);
  const hidden = applyProjectsEvent(added, {
    type: "projects.updated",
    project: { ...a, hidden: true },
  });
  expect(hidden.ids).toEqual(["a", "b"]);
  const ready = { state: "ready" } as const;
  expect(projectNodes(hidden, ready).nodes).toEqual([]);
  const shown = applyProjectsEvent(hidden, { type: "projects.updated", project: a });
  expect(projectNodes(shown, ready).nodes.map((n) => n.id)).toEqual(["a"]);
});
