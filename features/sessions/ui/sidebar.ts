// Sessions' part of the sidebar tree, the pure logic: what a drag-and-drop
// does, how groups step within their project, and how search matches are
// marked. The rows (SessionsTree.tsx) stay thin around these. Expansion is
// core's (`useTreeExpanded`), keyed like the tree's nodes.

import { parseTreeKey, shownParentOf, treeKey } from "@dev-hub/core/client";

/** Sessions' node kinds in the tree; `project` is the projects' root. */
export const GROUP = "sessions.group";
export const ELSEWHERE = "sessions.elsewhere";

type Kind = "session" | typeof GROUP | "project";

/** A draggable, a drop target or a tree node: `session:<id>`, `sessions.group:<id>`, `project:<id>`. */
export const nodeId = (kind: Kind, id: string): string => treeKey({ kind, id });

export function parseNodeId(value: unknown): { kind: Kind; id: string } | null {
  if (typeof value !== "string") return null;
  const ref = parseTreeKey(value);
  if (!ref || (ref.kind !== "session" && ref.kind !== GROUP && ref.kind !== "project")) {
    return null;
  }
  return { kind: ref.kind, id: ref.id };
}

// --- Drag and drop -----------------------------------------------------------

export type DropAction =
  | { verb: "moveToGroup"; id: string; groupId: string | null }
  | { verb: "reorderGroups"; ids: string[] };

type Placed = { projectId: string; parentId: string | null; groupId: string | null };
type Groups = { ids: readonly string[]; items: ReadonlyMap<string, { projectId: string }> };

/**
 * What dropping `active` on `over` does, or null when nothing. Groups belong
 * to one project, so a session moves only among its own project's groups:
 * - a top-level session on a group of its project moves it into that group;
 * - a top-level session on another top-level session of its project moves it
 *   to that session's group, or out of its group when that one has none;
 * - a group on another group of its project takes that group's place.
 * A session another feature placed (under a ticket or a room: `placedOwn`
 * says no) neither moves this way nor takes drops, as the move wouldn't show.
 */
export function dropAction(
  active: unknown,
  over: unknown,
  sessions: ReadonlyMap<string, Placed>,
  groups: Groups,
  placedOwn: (sessionId: string) => boolean = () => true,
): DropAction | null {
  const a = parseNodeId(active);
  const o = parseNodeId(over);
  if (!a || !o || active === over) return null;
  if (a.kind === "session") {
    const s = sessions.get(a.id);
    if (!s || s.parentId !== null || !placedOwn(a.id)) return null;
    let target: string | null;
    if (o.kind === GROUP) {
      if (groups.items.get(o.id)?.projectId !== s.projectId) return null;
      target = o.id;
    } else if (o.kind === "session") {
      const t = sessions.get(o.id);
      if (!t || t.parentId !== null || t.projectId !== s.projectId || !placedOwn(o.id)) {
        return null;
      }
      target = t.groupId;
    } else {
      return null;
    }
    return s.groupId === target ? null : { verb: "moveToGroup", id: a.id, groupId: target };
  }
  if (a.kind === GROUP && o.kind === GROUP) {
    const from = groups.ids.indexOf(a.id);
    const to = groups.ids.indexOf(o.id);
    const project = groups.items.get(a.id)?.projectId;
    if (from < 0 || to < 0 || project !== groups.items.get(o.id)?.projectId) return null;
    const ids = [...groups.ids];
    ids.splice(from, 1);
    ids.splice(to, 0, a.id);
    return { verb: "reorderGroups", ids };
  }
  return null;
}

/** Whether a session sits where sessions put it (its project or a group), not claimed elsewhere. */
export function placedOwn(sessionId: string): boolean {
  const parent = shownParentOf(nodeId("session", sessionId));
  return parent == null || parent.startsWith("project:") || parent.startsWith(`${GROUP}:`);
}

/**
 * The order of every group after moving `id` one step up (-1) or down (+1)
 * among its own project's groups; null at an end.
 */
export function stepGroup(groups: Groups, id: string, step: -1 | 1): string[] | null {
  const project = groups.items.get(id)?.projectId;
  const from = groups.ids.indexOf(id);
  if (from < 0 || project === undefined) return null;
  let to = from + step;
  while (to >= 0 && to < groups.ids.length) {
    if (groups.items.get(groups.ids[to]!)?.projectId === project) break;
    to += step;
  }
  if (to < 0 || to >= groups.ids.length) return null;
  const ids = [...groups.ids];
  [ids[from], ids[to]] = [ids[to]!, ids[from]!];
  return ids;
}

// --- Search ------------------------------------------------------------------

/** `text` split into runs, marking each case-insensitive occurrence of `query`. */
export function highlightParts(text: string, query: string): { text: string; match: boolean }[] {
  const q = query.trim().toLowerCase();
  if (!q) return text ? [{ text, match: false }] : [];
  const lower = text.toLowerCase();
  const parts: { text: string; match: boolean }[] = [];
  let at = 0;
  for (let hit = lower.indexOf(q); hit >= 0; hit = lower.indexOf(q, at)) {
    if (hit > at) parts.push({ text: text.slice(at, hit), match: false });
    parts.push({ text: text.slice(hit, hit + q.length), match: true });
    at = hit + q.length;
  }
  if (at < text.length) parts.push({ text: text.slice(at), match: false });
  return parts;
}

/** `text` cut to start at most `keep` characters before the first match, so a narrow row shows it. */
export function leadIn(text: string, query: string, keep = 12): string {
  const at = text.toLowerCase().indexOf(query.trim().toLowerCase());
  if (at <= keep) return text;
  return `…${text.slice(at - keep).replace(/^\S*\s/, "")}`;
}
