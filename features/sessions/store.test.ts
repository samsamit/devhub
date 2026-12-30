import { defineFeature, migrate, openDatabase } from "@dev-hub/core";
import { describe, expect, it } from "vite-plus/test";
import { createStore, migrations, readItem } from "./store.ts";

describe("forkedFrom", () => {
  it("reads rows from before it existed as null, and keeps it when a session is saved again", () => {
    const db = openDatabase(":memory:");
    const sessions = (ids: (id: string) => boolean) =>
      defineFeature({
        name: "sessions",
        description: "Sessions.",
        verbs: [],
        migrations: migrations.filter((m) => ids(m.id)),
      });
    migrate(db, [sessions((id) => id < "008")]);
    db.prepare(
      `INSERT INTO sessions_sessions (id, project_id, kind, title, status, created_at, updated_at)
       VALUES ('s1', 'p1', 'session', 'Old', 'idle', 'x', 'x')`,
    ).run();
    migrate(db, [sessions(() => true)]);
    const store = createStore(db);
    expect(store.getSession("s1")?.forkedFrom).toBeNull();

    store.saveSession({ ...store.getSession("s1")!, id: "s2", forkedFrom: "outside-1" });
    const { forkedFrom: _, ...withoutIt } = store.getSession("s2")!;
    store.saveSession({ ...withoutIt, status: "running" });
    expect(store.getSession("s2")).toMatchObject({ status: "running", forkedFrom: "outside-1" });
  });
});

describe("readItem", () => {
  it("loads a user message saved before attachments existed", () => {
    const old = JSON.stringify({
      id: "u1",
      at: "2026-11-18T10:00:00.000Z",
      kind: "user",
      text: "hi",
    });
    expect(readItem(old)).toEqual({
      id: "u1",
      at: "2026-11-18T10:00:00.000Z",
      kind: "user",
      text: "hi",
      attachments: [],
    });
  });

  it("keeps attachments that were saved", () => {
    const item = {
      id: "u2",
      at: "2026-11-19T10:00:00.000Z",
      kind: "user",
      text: "look",
      attachments: [{ id: "a1", mediaType: "image/png", name: "shot.png" }],
    };
    expect(readItem(JSON.stringify(item))).toEqual(item);
  });
});

describe("engaged (T-68)", () => {
  it("counts a session read before it existed as engaged; one left unread isn't, and reads as read", () => {
    const db = openDatabase(":memory:");
    const sessions = (ids: (id: string) => boolean) =>
      defineFeature({
        name: "sessions",
        description: "Sessions.",
        verbs: [],
        migrations: migrations.filter((m) => ids(m.id)),
      });
    migrate(db, [sessions((id) => id < "027")]);
    const insert = db.prepare(
      `INSERT INTO sessions_sessions (id, project_id, kind, title, status, created_at, updated_at, unread)
       VALUES (?, 'p1', 'session', 'Old', 'idle', 'x', 'x', ?)`,
    );
    insert.run("read", 0);
    insert.run("unseen", 1);
    migrate(db, [sessions(() => true)]);
    const store = createStore(db);
    expect(store.engaged("read")).toBe(true);
    expect(store.engaged("unseen")).toBe(false);
    expect(store.getSession("unseen")?.unread).toBe(false);
  });
});

describe("token use", () => {
  it("marks rows from before it existed as late, so they report no first call", () => {
    const db = openDatabase(":memory:");
    const sessions = (ids: (id: string) => boolean) =>
      defineFeature({
        name: "sessions",
        description: "Sessions.",
        verbs: [],
        migrations: migrations.filter((m) => ids(m.id)),
      });
    migrate(db, [sessions((id) => id < "029")]);
    db.prepare(
      `INSERT INTO sessions_sessions (id, project_id, kind, title, status, created_at, updated_at)
       VALUES ('old', 'p1', 'session', 'Old', 'idle', 'x', 'x')`,
    ).run();
    migrate(db, [sessions(() => true)]);
    db.prepare(
      `INSERT INTO sessions_sessions (id, project_id, kind, title, status, created_at, updated_at)
       VALUES ('new', 'p1', 'session', 'New', 'idle', 'x', 'x')`,
    ).run();
    const store = createStore(db);
    expect(store.getTokenUse("old")?.late).toBe(true);
    expect(store.getTokenUse("new")).toBeNull();
    expect(store.getSession("old")?.estimatedCostUsd).toBeNull();
  });
});
