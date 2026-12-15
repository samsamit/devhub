import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { defineFeature, migrate, openDatabase, type Migration } from "../index.ts";

const demo = (migrations: Migration[]) =>
  defineFeature({ name: "demo", description: "A demo.", verbs: [], migrations });

const create = { id: "001", sql: "CREATE TABLE demo_items (id TEXT PRIMARY KEY)" };
const addTitle = { id: "002", sql: "ALTER TABLE demo_items ADD COLUMN title TEXT" };

describe("migrate", () => {
  it("applies a feature's migrations in order and records them", () => {
    const db = openDatabase(":memory:");
    migrate(db, [demo([create, addTitle])]);
    db.prepare("INSERT INTO demo_items (id, title) VALUES (?, ?)").run("1", "One");
    expect(db.prepare("SELECT feature, id FROM _migrations").all()).toEqual([
      { feature: "demo", id: "001" },
      { feature: "demo", id: "002" },
    ]);
  });

  it("runs only the migrations not applied yet", () => {
    const db = openDatabase(":memory:");
    migrate(db, [demo([create])]);
    // Re-running 001 would fail ("table already exists").
    migrate(db, [demo([create, addTitle])]);
    expect(db.prepare("SELECT count(*) AS n FROM _migrations").get()).toEqual({ n: 2 });
  });

  it("rejects a table not prefixed with the feature name, and rolls back", () => {
    const db = openDatabase(":memory:");
    const bad = { id: "002", sql: "CREATE TABLE items (id TEXT)" };
    expect(() => migrate(db, [demo([create, bad])])).toThrow(/named "demo_..."/);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).toEqual([
      { name: "_migrations" },
    ]);
  });

  it("rolls back every feature's migrations when a later one fails", () => {
    const db = openDatabase(":memory:");
    const other = defineFeature({
      name: "other",
      description: "Other.",
      verbs: [],
      migrations: [{ id: "001", sql: "CREATE TABLE other_x (id TEXT); NOT SQL" }],
    });
    expect(() => migrate(db, [demo([create]), other])).toThrow();
    expect(db.prepare("SELECT count(*) AS n FROM _migrations").get()).toEqual({ n: 0 });
  });

  it("rejects a migration id used twice", () => {
    expect(() => migrate(openDatabase(":memory:"), [demo([create, create])])).toThrow(/twice/);
  });
});

describe("openDatabase", () => {
  let dir = "";
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("creates the file's folder and uses WAL", () => {
    dir = mkdtempSync(join(tmpdir(), "dev-hub-"));
    const db = openDatabase(join(dir, "nested", "dev-hub.db"));
    expect(db.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    db.close();
  });
});
