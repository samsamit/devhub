// Core's own tables, named `hub_...` and applied like a feature's migrations
// under the name `hub`, the first time core touches a database.

import type { Feature } from "./feature.ts";
import { migrate, type DatabaseSync } from "./storage.ts";

const tables = {
  name: "hub",
  description: "core's own tables",
  verbs: [],
  migrations: [
    {
      id: "001-create-customisations",
      sql: `CREATE TABLE hub_customisations (
        feature TEXT NOT NULL,
        name TEXT NOT NULL,
        project TEXT NOT NULL,
        document TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (feature, name, project)
      )`,
    },
    {
      // The user's tool switches that differ from an agent's defaults (`agent-tools.ts`).
      id: "002-create-agent-tools",
      sql: `CREATE TABLE hub_agent_tools (
        agent TEXT NOT NULL,
        feature TEXT NOT NULL,
        risk TEXT NOT NULL CHECK (risk IN ('read', 'write')),
        "on" INTEGER NOT NULL,
        PRIMARY KEY (agent, feature, risk)
      )`,
    },
    {
      // The appearance's revisions (`appearance/verbs.ts`): the latest is in force.
      id: "003-create-appearance-revisions",
      sql: `CREATE TABLE hub_appearance_revisions (
        revision INTEGER PRIMARY KEY,
        document TEXT NOT NULL,
        by TEXT NOT NULL,
        at TEXT NOT NULL
      )`,
    },
    {
      // Core's file store (`files.ts`): each file a feature keeps for one of its items.
      id: "004-create-files",
      sql: `CREATE TABLE hub_files (
        id TEXT PRIMARY KEY,
        feature TEXT NOT NULL,
        owner TEXT NOT NULL,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        size INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (feature, owner, name)
      )`,
    },
  ],
} satisfies Feature;

const ready = new WeakSet<DatabaseSync>();

/** The database with core's tables in place. */
export function coreTables(db: DatabaseSync): DatabaseSync {
  if (!ready.has(db)) {
    migrate(db, [tables]);
    ready.add(db);
  }
  return db;
}
