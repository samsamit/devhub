// Sessions' nodes in the sidebar's one tree (core/client/tree.ts): each
// project's groups, its top-level sessions (newest first, under their group or
// their project) and its "Elsewhere" node last. Subsessions are drawn by
// their parent's row, so they aren't nodes. Other features may claim a
// session (a ticket its linked ones, a room its members); it then shows there,
// except a session in one of the person's groups, which keeps its place, and
// one needing the person (waiting, or counted in Needs you: failed or finished
// and not seen since), which goes only where it shows: a ticket the sidebar
// leaves out takes its other sessions out with it (T-16).

import type { ItemState, TreeNode, TreeSnapshot, TreeSource } from "@dev-hub/core/client";
import type { SessionGroup, SessionSummary } from "../chat.ts";
import { placementKey } from "./apply.ts";
import { attentionNow, subscribeAttention, type Attention } from "./notifications.ts";
import {
  groupsStore,
  holdSessionsList,
  projectNamesStore,
  retryList,
  sessionsListLoad,
  sessionsStore,
  type Load,
} from "./data.ts";
import { ELSEWHERE, GROUP } from "./sidebar.ts";

const project = (id: string) => ({ kind: "project", id });

const noAttention: Attention = new Map();

/** Whether a session needs the person, so no claim may take it out of view. */
const needsYou = (s: SessionSummary, attention: Attention) =>
  s.status === "waiting" || attention.has(s.id);

/** Whether the session or an ancestor of it is archived. */
function archivedRoot(s: SessionSummary, items: ReadonlyMap<string, SessionSummary>): boolean {
  for (let at: SessionSummary | undefined = s, n = 0; at && n < 100; n++) {
    if (at.archivedAt) return true;
    at = at.parentId ? items.get(at.parentId) : undefined;
  }
  return false;
}

/** The nodes for these sessions, groups and projects; `attention` as Needs you counts it. */
export function sessionNodes(
  sessions: ItemState<SessionSummary>,
  groups: ItemState<SessionGroup>,
  projects: ItemState<unknown>,
  attention: Attention = noAttention,
): TreeNode[] {
  const nodes: TreeNode[] = [];
  for (const id of groups.ids) {
    const g = groups.items.get(id);
    if (g) nodes.push({ kind: GROUP, id, parent: project(g.projectId) });
  }
  const top = [...sessions.items.values()]
    // An archived session is out of the sidebar, any subsession of it with it.
    .filter((s) => !archivedRoot(s, sessions.items))
    .filter((s) => s.parentId === null || !sessions.items.has(s.parentId))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  for (const s of top) {
    const grouped = s.groupId !== null && groups.items.get(s.groupId)?.projectId === s.projectId;
    const keep = grouped ? "place" : needsYou(s, attention) ? "view" : undefined;
    nodes.push({
      kind: "session",
      id: s.id,
      parent: grouped ? { kind: GROUP, id: s.groupId! } : project(s.projectId),
      ...(keep && { keep }),
    });
  }
  // Outside sessions in the project's folder, below everything else.
  for (const id of projects.ids)
    nodes.push({ kind: ELSEWHERE, id, parent: project(id), order: 95 });
  return nodes;
}

/** The top-level sessions needing the person, as one string, so a status change elsewhere leaves it. */
let inViewMemo: { sessions: ItemState<SessionSummary>; attention: Attention; key: string } | null =
  null;
function inViewKey(sessions: ItemState<SessionSummary>, attention: Attention): string {
  if (inViewMemo?.sessions === sessions && inViewMemo.attention === attention) {
    return inViewMemo.key;
  }
  const ids: string[] = [];
  for (const s of sessions.items.values()) {
    if (s.parentId === null && needsYou(s, attention)) ids.push(s.id);
  }
  inViewMemo = { sessions, attention, key: ids.sort().join("|") };
  return inViewMemo.key;
}

let last:
  | {
      placement: string;
      inView: string;
      groups: ItemState<SessionGroup>;
      projects: ItemState<unknown>;
      load: Load;
      snapshot: TreeSnapshot;
    }
  | undefined;

/**
 * The snapshot, rebuilt only when a session moves, starts or stops needing the
 * person, a group or project changes, or the load does.
 */
function snapshot(): TreeSnapshot {
  const sessions = sessionsStore.getState();
  // A status or title change leaves the placement alone, so the tree isn't rebuilt (D13).
  const placement = placementKey(sessions);
  const attention = attentionNow();
  const inView = inViewKey(sessions, attention);
  const groups = groupsStore.getState();
  const projects = projectNamesStore.getState();
  const load = sessionsListLoad.get();
  if (
    last?.placement !== placement ||
    last.inView !== inView ||
    last.groups !== groups ||
    last.projects !== projects ||
    last.load !== load
  ) {
    last = {
      placement,
      inView,
      groups,
      projects,
      load,
      snapshot: {
        nodes: sessionNodes(sessions, groups, projects, attention),
        load: load.state === "error" ? { ...load, retry: retryList } : { state: load.state },
      },
    };
  }
  return last.snapshot;
}

export const sessionsSource: TreeSource = {
  id: "sessions.nodes",
  order: 30,
  subscribe: (listener) => {
    const offs = [
      sessionsStore.subscribe(listener),
      groupsStore.subscribe(listener),
      projectNamesStore.subscribe(listener),
      sessionsListLoad.subscribe(listener),
      // Needs you's count: a session leaves it once seen, so it may follow its ticket out.
      subscribeAttention(listener),
    ];
    return () => offs.forEach((off) => off());
  },
  getSnapshot: snapshot,
  start: holdSessionsList,
};
