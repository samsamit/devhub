// The conformance suite (connectors.md 12.1): one set of checks every kind
// runs against its own fake (Linear: the fake Linear; Custom: the sample
// command as a real child process). It checks the interface, not the source.
// A kind without push, comments, a secret or a rate limit skips those items.

import { describe, expect, it } from "vite-plus/test";
import { ConnectorError, type Conn, type Connector, type Link } from "../engine/kind.ts";
import { readValue } from "../engine/mapping.ts";

export type Fixture = {
  kind: Connector;
  /** A connection on the fake; `secret` overrides the one it holds. */
  conn: (secret?: string | null) => Conn;
  /** Adds an open record and returns its id. */
  add: (title: string) => Promise<string> | string;
  change: (id: string, title: string) => Promise<void> | void;
  remove: (id: string) => Promise<void> | void;
  /** The secret the fake holds; checks look for it in every error. */
  secret?: string;
  /** Makes the next call meet a rate limit, or no network. */
  failRate?: () => void;
  failNetwork?: () => void;
};

const SAFE_RULE: Record<string, string> = {};

export function conformance(name: string, setup: () => Promise<Fixture> | Fixture) {
  describe(`the conformance suite: ${name}`, () => {
    /** A ready conn and a link to its first target. */
    async function ready(f: Fixture) {
      const conn = f.conn();
      const learned = (await f.kind.check(conn)).learned ?? {};
      const c = { ...conn, learned };
      const [target] = await f.kind.targets(c);
      const link: Link = { target: target!.id, rule: SAFE_RULE, states: target!.states ?? [] };
      return { conn: c, link };
    }
    async function all(f: Fixture, conn: Conn, link: Link, cursor: string | null) {
      const records = [];
      let page: string | null = null;
      for (let n = 0; n < 50; n++) {
        const p = await f.kind.changed(conn, link, cursor, page);
        records.push(...p.records);
        if (!p.next) return { records, cursor: p.cursor };
        page = p.next;
      }
      throw new Error("paging didn't end");
    }

    it("1. declares valid setup and rule fields, with at most one secret", async () => {
      const f = await setup();
      const { conn } = await ready(f);
      for (const fields of [f.kind.setup, f.kind.rule(conn)]) {
        for (const field of fields) expect(field.name).toMatch(/^[a-z0-9_]+$/);
        expect(fields.filter((x) => x.type === "secret").length).toBeLessThanOrEqual(1);
      }
    });

    it("2. answers an account, and a refused secret is a key error", async () => {
      const f = await setup();
      expect((await f.kind.check(f.conn())).account).not.toBe("");
      if (!f.secret) return;
      const error = await f.kind.check(f.conn("wrong-secret")).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConnectorError);
      expect((error as ConnectorError).kind).toBe("key");
    });

    it("3. lists targets with ids, and states with categories", async () => {
      const f = await setup();
      const targets = await f.kind.targets((await ready(f)).conn);
      expect(targets.length).toBeGreaterThan(0);
      for (const t of targets) {
        expect(t.id).not.toBe("");
        for (const s of t.states ?? []) expect(["open", "done"]).toContain(s.category);
      }
    });

    it("4-6. reads records whose fields are valid, comes back with a cursor, and marks a change", async () => {
      const f = await setup();
      const id = await f.add("First");
      const { conn, link } = await ready(f);
      const first = await all(f, conn, link, null);
      const one = first.records.find((r) => r.id === id)!;
      expect(one).toMatchObject({ title: "First", state: { category: "open" } });
      expect(one.version).not.toBe("");
      expect(first.cursor).not.toBeNull();
      // Right after: nothing new, or the same versions.
      const again = await all(f, conn, link, first.cursor);
      for (const r of again.records) {
        expect(first.records.find((x) => x.id === r.id)?.version).toBe(r.version);
      }
      await f.change(id, "Changed");
      const later = await all(f, conn, link, first.cursor);
      const changed = later.records.find((r) => r.id === id)!;
      expect(changed.title).toBe("Changed");
      expect(changed.version).not.toBe(one.version);
    });

    it("7-8. gets known ids, lists unknown ones as missing, and never answers a removed one as open", async () => {
      const f = await setup();
      const id = await f.add("Kept");
      const doomed = await f.add("Doomed");
      const { conn, link } = await ready(f);
      const got = await f.kind.get(conn, link, [id, "no-such-id"]);
      expect(got.records.map((r) => r.id)).toEqual([id]);
      expect(got.missing).toEqual(["no-such-id"]);
      await f.remove(doomed);
      const after = await f.kind.get(conn, link, [doomed]);
      const r = after.records[0];
      expect(r === undefined ? after.missing : r.gone).toBeTruthy();
    });

    it("9-10. gives keys that never read as local ones, and a catalogue whose values read back", async () => {
      const f = await setup();
      await f.add("Catalogued");
      const { conn, link } = await ready(f);
      const { records } = await all(f, conn, link, null);
      for (const r of records) if (r.key) expect(r.key).not.toMatch(/^T-\d+$/i);
      const catalogue = f.kind.catalogue(conn, link, records);
      expect(catalogue.length).toBeGreaterThan(0);
      for (const e of catalogue) expect(e.name).toMatch(/^[A-Za-z0-9_.-]+$/);
      expect(catalogue.some((e) => records.some((r) => readValue(r, e.name) !== null))).toBe(true);
    });

    it("11. with push: a title change answers the new title and a new version", async () => {
      const f = await setup();
      const { conn, link } = await ready(f);
      if (!f.kind.push || !f.kind.writes(conn).includes("title")) return;
      const id = await f.add("Before");
      const [before] = (await f.kind.get(conn, link, [id])).records;
      const after = await f.kind.push(conn, link, id, { title: "After" });
      expect(after).toMatchObject({ id, title: "After" });
      expect(after.version).not.toBe(before!.version);
    });

    it("12. with comments: a created comment comes back once", async () => {
      const f = await setup();
      const { conn, link } = await ready(f);
      const comments = f.kind.comments;
      if (!comments || !f.kind.writes(conn).includes("comments")) return;
      const id = await f.add("Discussed");
      const { cursor } = await comments.of(conn, link, [id]);
      const made = await comments.create(
        conn,
        link,
        id,
        "Hello",
        "c0ffee00-0000-4000-8000-000000000001",
      );
      if (comments.idempotent)
        await comments.create(conn, link, id, "Hello", "c0ffee00-0000-4000-8000-000000000001");
      const seen = (await comments.changed(conn, link, cursor)).comments.filter(
        (c) => c.record === id,
      );
      expect(seen.map((c) => c.id)).toEqual([made.id]);
    });

    it("13. says a rate limit with retryAt, an unreachable source as network, and never the secret", async () => {
      const f = await setup();
      const { conn, link } = await ready(f);
      const errors: unknown[] = [];
      if (f.failRate) {
        f.failRate();
        const e = await f.kind.changed(conn, link, null, null).catch((x: unknown) => x);
        expect(e).toMatchObject({ kind: "rate" });
        expect((e as ConnectorError).retryAt).toBeGreaterThan(0);
        errors.push(e);
      }
      if (f.failNetwork) {
        f.failNetwork();
        const e = await f.kind.changed(conn, link, null, null).catch((x: unknown) => x);
        expect(e).toMatchObject({ kind: "network" });
        errors.push(e);
      }
      if (f.secret) {
        errors.push(await f.kind.check(f.conn("wrong")).catch((x: unknown) => x));
        for (const e of errors) expect(String((e as Error).message)).not.toContain(f.secret);
      }
    });
  });
}
