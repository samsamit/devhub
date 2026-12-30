// dev-hub's own data in one SQLite file through `node:sqlite` (D12): no native
// dependencies. Claude's files stay the source of truth for Claude's data (P1).
//
// Rules for feature tables:
// - Each feature owns its tables, and every table (and index, view, trigger)
//   it creates is named `<feature>_...`, e.g. `sessions_index`. `migrate`
//   rejects a migration that creates anything else. Other features read the
//   data through the owner's verbs.
// - Migrations are forward-only. An applied migration stays as written; change
//   the schema with a new one appended to the feature's list. `_migrations`
//   records what ran, by feature and id.
// - A migration touches only its own feature's tables. Only new names are
//   checked; a DROP or INSERT on another feature's table is a review finding.

import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Feature } from "./feature.ts";

export type { DatabaseSync };

/** dev-hub's data folder: DEV_HUB_HOME, else ~/.dev-hub. */
export function devHubHome(): string {
  return process.env.DEV_HUB_HOME ?? join(homedir(), ".dev-hub");
}

/** `${DEV_HUB_HOME ?? ~/.dev-hub}/dev-hub.db` */
export function defaultDatabasePath(): string {
  return join(devHubHome(), "dev-hub.db");
}

/** Opens (and creates) the database. Pass `":memory:"` in tests. */
export function openDatabase(path: string = defaultDatabasePath()): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  return db;
}

function schemaNames(db: DatabaseSync): Set<string> {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'")
    .all() as { name: string }[];
  return new Set(rows.map((r) => r.name));
}

/**
 * Applies each feature's pending migrations, in list order, in one
 * transaction: either all of them land or none do.
 */
export function migrate(db: DatabaseSync, features: readonly Feature[]): void {
  db.exec(`CREATE TABLE IF NOT EXISTS _migrations (
    feature TEXT NOT NULL,
    id TEXT NOT NULL,
    applied_at TEXT NOT NULL,
    PRIMARY KEY (feature, id)
  )`);
  const applied = db.prepare("SELECT 1 FROM _migrations WHERE feature = ? AND id = ?");
  const record = db.prepare("INSERT INTO _migrations (feature, id, applied_at) VALUES (?, ?, ?)");

  db.exec("BEGIN");
  try {
    for (const feature of features) {
      const seen = new Set<string>();
      for (const migration of feature.migrations ?? []) {
        if (seen.has(migration.id)) {
          throw new Error(`feature "${feature.name}" has migration "${migration.id}" twice`);
        }
        seen.add(migration.id);
        if (applied.get(feature.name, migration.id)) continue;

        const before = schemaNames(db);
        db.exec(migration.sql);
        for (const name of schemaNames(db)) {
          if (!before.has(name) && !name.startsWith(`${feature.name}_`)) {
            throw new Error(
              `migration "${feature.name}/${migration.id}" creates "${name}"; ` +
                `a feature's tables are named "${feature.name}_..."`,
            );
          }
        }
        record.run(feature.name, migration.id, new Date().toISOString());
      }
    }
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

/**
 * When a feature's migration was applied (ISO 8601), or null: from when the tables it made
 * can hold anything, so a feature that records history can say since when it does.
 */
export function migratedAt(db: DatabaseSync, feature: string, id: string): string | null {
  const row = db
    .prepare("SELECT applied_at FROM _migrations WHERE feature = ? AND id = ?")
    .get(feature, id) as { applied_at: string } | undefined;
  return row?.applied_at ?? null;
}
