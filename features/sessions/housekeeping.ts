// Session housekeeping in dev-hub's own index (P1): the user's titles, their
// sidebar groups and deleting a session from dev-hub (search is in
// search-index.ts). Claude Code's `~/.claude` transcripts are never touched:
// a session deleted here can still be resumed from a terminal.

import { VerbFailure, type DatabaseSync } from "@dev-hub/core";
import type { SessionGroup, SessionSummary } from "./chat.ts";
import { fromRow, type SessionRow } from "./store.ts";

const GROUP_COLUMNS =
  'SELECT id, name, position AS "order", project_id AS projectId FROM sessions_groups';

export function createHousekeeping(db: DatabaseSync) {
  const now = () => new Date().toISOString();

  function mustGetRow(id: string): SessionRow {
    const row = db.prepare("SELECT * FROM sessions_sessions WHERE id = ?").get(id) as
      | SessionRow
      | undefined;
    if (!row) throw new VerbFailure(`there is no session with id "${id}"`);
    return row;
  }

  const session = (id: string) => fromRow(mustGetRow(id));

  function mustGetGroup(id: string): SessionGroup {
    const group = db.prepare(GROUP_COLUMNS + " WHERE id = ?").get(id) as SessionGroup | undefined;
    if (!group) throw new VerbFailure(`there is no group with id "${id}"`);
    return group;
  }

  return {
    /** Sets the user's title; an empty one brings the automatic title back. */
    rename(id: string, title: string): SessionSummary {
      mustGetRow(id);
      const custom = title.trim().replace(/\s+/g, " ") || null;
      db.prepare("UPDATE sessions_sessions SET custom_title = ?, updated_at = ? WHERE id = ?").run(
        custom,
        now(),
        id,
      );
      return session(id);
    },

    /** The session and every subsession below it, deepest first. */
    subtree(id: string): string[] {
      const rows = db
        .prepare(
          `WITH RECURSIVE tree(id, depth) AS (
             SELECT id, 0 FROM sessions_sessions WHERE id = ?
             UNION ALL
             SELECT s.id, tree.depth + 1 FROM sessions_sessions s JOIN tree ON s.parent_id = tree.id
           )
           SELECT id FROM tree ORDER BY depth DESC`,
        )
        .all(id) as { id: string }[];
      return rows.map((r) => r.id);
    },

    /** Deletes the session's rows (subsessions and items cascade). */
    deleteSession(id: string): void {
      db.prepare("DELETE FROM sessions_sessions WHERE id = ?").run(id);
    },

    listGroups(): SessionGroup[] {
      return db.prepare(GROUP_COLUMNS + " ORDER BY position, rowid").all() as SessionGroup[];
    },

    /** A group in one project, last in the order. */
    createGroup(id: string, name: string, projectId: string): SessionGroup {
      const { next } = db
        .prepare("SELECT COALESCE(MAX(position), -1) + 1 AS next FROM sessions_groups")
        .get() as { next: number };
      db.prepare(
        "INSERT INTO sessions_groups (id, name, position, project_id) VALUES (?, ?, ?, ?)",
      ).run(id, name.trim(), next, projectId);
      return mustGetGroup(id);
    },

    renameGroup(id: string, name: string): SessionGroup {
      mustGetGroup(id);
      db.prepare("UPDATE sessions_groups SET name = ? WHERE id = ?").run(name.trim(), id);
      return mustGetGroup(id);
    },

    /** Deletes the group; its sessions go back under their projects. Returns them. */
    removeGroup(id: string): SessionSummary[] {
      mustGetGroup(id);
      const members = db.prepare("SELECT id FROM sessions_sessions WHERE group_id = ?").all(id) as {
        id: string;
      }[];
      const at = now();
      db.prepare(
        "UPDATE sessions_sessions SET group_id = NULL, updated_at = ? WHERE group_id = ?",
      ).run(at, id);
      db.prepare("DELETE FROM sessions_groups WHERE id = ?").run(id);
      return members.map((m) => session(m.id));
    },

    /** Puts the groups in the order given (every group, once). Returns the ones that moved. */
    reorderGroups(ids: readonly string[]): SessionGroup[] {
      const groups = this.listGroups();
      const known = new Set(groups.map((g) => g.id));
      if (ids.length !== known.size || new Set(ids).size !== ids.length) {
        throw new VerbFailure("list every group exactly once");
      }
      const unknown = ids.find((id) => !known.has(id));
      if (unknown) throw new VerbFailure(`there is no group with id "${unknown}"`);
      const set = db.prepare("UPDATE sessions_groups SET position = ? WHERE id = ?");
      const moved: SessionGroup[] = [];
      ids.forEach((id, order) => {
        const group = groups.find((g) => g.id === id)!;
        if (group.order === order) return;
        set.run(order, id);
        moved.push({ ...group, order });
      });
      return moved;
    },

    /** Moves a top-level session into one of its project's groups, or back under its project (null). */
    moveToGroup(id: string, groupId: string | null): SessionSummary {
      const row = mustGetRow(id);
      if (row.parent_id !== null) {
        throw new VerbFailure(
          "only top-level sessions go in groups; a subsession stays with its parent",
        );
      }
      if (groupId !== null && mustGetGroup(groupId).projectId !== row.project_id) {
        throw new VerbFailure(
          "that group is in another project; a session goes only in its own project's groups",
        );
      }
      if (row.group_id === groupId) return fromRow(row);
      db.prepare("UPDATE sessions_sessions SET group_id = ?, updated_at = ? WHERE id = ?").run(
        groupId,
        now(),
        id,
      );
      return session(id);
    },
  };
}

export type Housekeeping = ReturnType<typeof createHousekeeping>;
