// The Custom kind (connectors.md 9, 12.5): the sample command through the
// conformance suite, and the runner with real child processes: the protocol,
// a misfit answer, failures with and without an error object, the time and
// size limits, the cut environment, the secret on standard input only, and
// the pinned file.

import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vite-plus/test";
import { ConnectorError, type Conn } from "../../engine/kind.ts";
import { conformance } from "../conformance.ts";
import { createCustomKind } from "./kind.ts";
import { runCommand } from "./runner.ts";

export const SAMPLE = fileURLToPath(new URL("./sample/tasks-source.mjs", import.meta.url));

type Task = { n: number; text: string; done: boolean; tags?: string[]; notes?: string };

/** A tasks file in a fresh folder, and a connection to the sample command over it. */
export function tasksFixture(tasks: Task[] = []) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dev-hub-custom-")));
  const file = join(dir, "tasks.json");
  const write = (all: Task[]) => writeFileSync(file, JSON.stringify({ tasks: all }));
  const read = () => (JSON.parse(readFileSync(file, "utf8")) as { tasks: Task[] }).tasks;
  write(tasks);
  const conn = (values: Conn["values"] = {}): Conn => ({
    id: "custom-test",
    values: { command: SAMPLE, args: ["--file", file], ...values },
    learned: {},
    secret: async () => null,
    fetch: async () => {
      throw new Error("no fetch");
    },
    now: () => Date.now(),
    folder: join(dir, "work"),
  });
  return { dir, file, write, read, conn };
}

conformance("custom (the sample command)", () => {
  const f = tasksFixture();
  let n = 0;
  const kind = createCustomKind();
  return {
    kind,
    conn: () => f.conn(),
    add: (title) => {
      n += 1;
      f.write([...f.read(), { n, text: title, done: false }]);
      return String(n);
    },
    change: (id, title) =>
      f.write(f.read().map((t) => (String(t.n) === id ? { ...t, text: title } : t))),
    remove: (id) => f.write(f.read().filter((t) => String(t.n) !== id)),
  };
});

/** An executable script in a fresh folder. */
function script(body: string) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "dev-hub-cmd-")));
  const path = join(dir, "cmd.mjs");
  writeFileSync(path, `#!/usr/bin/env node\n${body}`);
  chmodSync(path, 0o755);
  return { dir, path };
}
const run = (path: string, extra: Partial<Parameters<typeof runCommand>[0]> = {}) =>
  runCommand({
    command: path,
    args: ["--flag"],
    verb: "check",
    input: { settings: {} },
    connection: "custom-x",
    folder: join(tmpdir(), "dev-hub-cmd-work"),
    ...extra,
  });
const refusal = async (p: Promise<unknown>) => {
  const e = await p.catch((x: unknown) => x);
  expect(e).toBeInstanceOf(ConnectorError);
  return e as ConnectorError;
};

describe("the Custom runner", () => {
  it("hands JSON in with the verb last, and takes JSON out", async () => {
    const { path } = script(
      `const fs = await import("node:fs"); const input = JSON.parse(fs.readFileSync(0, "utf8"));\n` +
        `process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), input }));`,
    );
    expect(await run(path)).toEqual({
      argv: ["--flag", "check"],
      input: { protocol: 1, settings: {} },
    });
  });

  it("gives the command only PATH, HOME, LANG, TMPDIR and its connection, in its own folder", async () => {
    process.env.DEV_HUB_SESSION_ID = "s-should-not-pass";
    const { path, dir } = script(
      `process.stdout.write(JSON.stringify({ env: Object.keys(process.env).sort(), cwd: process.cwd() }));`,
    );
    const out = (await run(path, { folder: join(dir, "work") })) as { env: string[]; cwd: string };
    delete process.env.DEV_HUB_SESSION_ID;
    // macOS adds __CF_USER_TEXT_ENCODING to every process it starts.
    const allowed = ["PATH", "HOME", "LANG", "TMPDIR", "__CF_USER_TEXT_ENCODING"];
    expect(out.env.filter((k) => !allowed.includes(k))).toEqual(["DEV_HUB_CONNECTION"]);
    expect(realpathSync(out.cwd)).toBe(join(dir, "work"));
  });

  it("takes the command's error object, with any exit code", async () => {
    const { path } = script(
      `process.stdout.write(JSON.stringify({ error: { kind: "rate", message: "slow down", retryAt: "2026-12-01T10:00:00Z" } })); process.exit(3);`,
    );
    const e = await refusal(run(path));
    expect([e.kind, e.message, e.retryAt]).toEqual([
      "rate",
      "slow down",
      Date.parse("2026-12-01T10:00:00Z"),
    ]);
  });

  it("says a failure without an error object with the first line of standard error, scrubbed", async () => {
    const { path } = script(
      `console.error("\\nboom: token s3cr3t-value leaked\\nmore"); process.exit(2);`,
    );
    const e = await refusal(run(path, { secret: "s3cr3t-value" }));
    expect(e.kind).toBe("source");
    expect(e.message).toBe("the command failed (exit 2): boom: token [secret] leaked");
  });

  it("refuses an answer that isn't JSON", async () => {
    const { path } = script(`process.stdout.write("hello");`);
    expect((await refusal(run(path))).message).toMatch(/isn't JSON/);
  });

  it("kills a command that runs too long, and one that says too much", async () => {
    const slow = script(`setTimeout(() => {}, 60_000);`);
    expect((await refusal(run(slow.path, { timeoutMs: 300 }))).message).toMatch(
      /longer than 0.3 seconds/,
    );
    // Its whole process group goes: a child it started dies with it.
    const marker = join(slow.dir, "grandchild-alive");
    const parent = script(
      `const { spawn } = await import("node:child_process");\n` +
        `spawn(process.execPath, ["-e", "setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, 'x'), 1500)"], { stdio: "ignore" });\n` +
        `setTimeout(() => {}, 60_000);`,
    );
    await refusal(run(parent.path, { timeoutMs: 300 }));
    await new Promise((r) => setTimeout(r, 2_000));
    expect(existsSync(marker)).toBe(false);
    const loud = script(`process.stdout.write("x".repeat(5000));`);
    expect((await refusal(run(loud.path, { maxBytes: 1000 }))).message).toMatch(
      /larger than 1000 bytes/,
    );
  });

  it("puts the secret on standard input only: never in arguments, environment or errors", async () => {
    const { path } = script(
      `const fs = await import("node:fs"); const input = JSON.parse(fs.readFileSync(0, "utf8"));\n` +
        `process.stdout.write(JSON.stringify({ args: process.argv.join(" "), env: JSON.stringify(process.env), secret: input.secret }));`,
    );
    const kind = createCustomKind();
    const conn: Conn = {
      ...tasksFixture().conn({ command: path, args: [] }),
      secret: async () => ({ reveal: () => "tok-123456" }),
    };
    const seen = await runCommand({
      command: path,
      args: [],
      verb: "x",
      input: { secret: "tok-123456" },
      connection: "c",
      folder: tmpdir(),
    });
    expect(seen).toMatchObject({ secret: "tok-123456" });
    expect(JSON.stringify((seen as { args: string; env: string }).args)).not.toContain(
      "tok-123456",
    );
    expect((seen as { env: string }).env).not.toContain("tok-123456");
    // The kind's own error (the answer doesn't fit describe) holds no secret either.
    const e = await refusal(kind.check(conn));
    expect(e.message).not.toContain("tok-123456");
  });
});

describe("the Custom kind", () => {
  it("describes itself, checks, and lists its target and states", async () => {
    const f = tasksFixture([{ n: 1, text: "One", done: false, tags: ["web"] }]);
    const kind = createCustomKind();
    const checked = await kind.check(f.conn());
    expect(checked).toMatchObject({ account: f.file, canWrite: true, name: "Tasks" });
    const conn = { ...f.conn(), learned: checked.learned! };
    expect(kind.writes(conn)).toEqual(["title", "state"]);
    expect(kind.rule(conn)).toEqual([{ name: "tag", label: "Only tasks tagged", type: "text" }]);
    expect(kind.interval(f.conn({ interval: "15" }))).toBe(15 * 60_000);
    expect(kind.interval(f.conn())).toBe(5 * 60_000);
  });

  it("pins the command's file: its fingerprint changes with the file", async () => {
    const { path } = script(`process.stdout.write("{}");`);
    const kind = createCustomKind();
    const conn = tasksFixture().conn({ command: path, args: [] });
    const before = await kind.fingerprint!(conn);
    writeFileSync(path, `#!/usr/bin/env node\nprocess.stdout.write("{ }");`);
    expect(await kind.fingerprint!(conn)).not.toBe(before);
  });

  it("skips a record that doesn't fit and counts it", async () => {
    const { path } = script(
      `process.stdout.write(JSON.stringify({ records: [{ id: "1", version: "a", title: "ok", state: { name: "Open", category: "open" }, matches: true, data: {} }, { id: 2 }], next: null, cursor: "c" }));`,
    );
    const kind = createCustomKind();
    const page = await kind.changed(
      tasksFixture().conn({ command: path, args: [] }),
      { target: "t", rule: {}, states: [] },
      null,
      null,
    );
    expect(page.records.map((r) => r.id)).toEqual(["1"]);
    expect(page.skipped).toBe(1);
  });

  it("doesn't call a record it answered unreadably missing, and a page that doesn't fit fails", async () => {
    const { path } = script(
      `const verb = process.argv.at(-1);\n` +
        `process.stdout.write(verb === "get" ? JSON.stringify({ records: [{ id: "7" }], missing: ["8"] }) : JSON.stringify({ records: "nope" }));`,
    );
    const kind = createCustomKind();
    const conn = tasksFixture().conn({ command: path, args: [] });
    const link = { target: "t", rule: {}, states: [] };
    expect(await kind.get(conn, link, ["7", "8"])).toEqual({ records: [], missing: ["8"] });
    expect((await refusal(kind.changed(conn, link, null, null))).message).toMatch(/doesn't fit/);
  });

  it("skips a record whose key reads as a local one", async () => {
    const { path } = script(
      `process.stdout.write(JSON.stringify({ records: [{ id: "3", key: "T-3", version: "a", title: "x", state: { name: "Open", category: "open" }, matches: true, data: {} }], next: null, cursor: "c" }));`,
    );
    const page = await createCustomKind().changed(
      tasksFixture().conn({ command: path, args: [] }),
      { target: "t", rule: {}, states: [] },
      null,
      null,
    );
    expect([page.records.length, page.skipped]).toEqual([0, 1]);
  });

  it("pins the script files its arguments name too", async () => {
    const { path } = script(`process.stdout.write("{}");`);
    const extra = script(`// the real script`);
    const kind = createCustomKind();
    const conn = tasksFixture().conn({ command: path, args: [extra.path] });
    const before = await kind.fingerprint!(conn);
    writeFileSync(extra.path, "// changed by a session");
    expect(await kind.fingerprint!(conn)).not.toBe(before);
  });
});

describe("an enrichment command (enrichment.md 3)", () => {
  const PAGES = fileURLToPath(new URL("./sample/pages-enrichment.mjs", import.meta.url));
  const ticket = {
    key: "ENG-1",
    number: 1,
    title: "One",
    state: "todo",
    category: "open" as const,
    fields: {},
    source: null,
  };
  function pages(docs: object) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "dev-hub-pages-")));
    const file = join(dir, "pages.json");
    writeFileSync(file, JSON.stringify(docs));
    const conn: Conn = {
      id: "pages-test",
      values: { command: PAGES, args: ["--file", file, "--base", "https://review.example/p"] },
      learned: {},
      secret: async () => null,
      fetch: async () => {
        throw new Error("no fetch");
      },
      now: () => Date.now(),
      folder: join(dir, "work"),
    };
    return { conn, file };
  }

  it("says it enriches in describe, and answers enrich with final values by catalogue name", async () => {
    const kind = createCustomKind();
    const { conn } = pages({ "ENG-1": { triage: true, approach: true } });
    const checked = await kind.check(conn);
    const learned = { ...conn, learned: checked.learned ?? {} };
    expect(kind.enriches!(learned)).toBe(true);
    expect(kind.enriches!(conn)).toBe(false);
    expect(
      kind.catalogue(learned, { target: "", rule: {}, states: [] }, []).map((e) => e.name),
    ).toEqual(["triage", "plan", "pr"]);
    expect(await kind.enrich!(learned, ticket)).toEqual({
      triage: "https://review.example/p/ENG-1?tab=triage",
      plan: "https://review.example/p/ENG-1",
      pr: null,
    });
    expect(await kind.enrich!(learned, { ...ticket, key: "ENG-2" })).toEqual({
      triage: null,
      plan: null,
      pr: null,
    });
  });

  it("an error object is the command's failure, and an answer that doesn't fit is a source error", async () => {
    const kind = createCustomKind();
    const { conn } = pages({ signedOut: true });
    await expect(kind.enrich!(conn, ticket)).rejects.toMatchObject({
      kind: "key",
      message: expect.stringMatching(/not signed in/),
    });
    const bad = script(`process.stdout.write(JSON.stringify({ values: { "a b": 1 } }));`);
    await expect(
      kind.enrich!({ ...conn, values: { command: bad.path } }, ticket),
    ).rejects.toMatchObject({
      kind: "source",
      message: expect.stringMatching(/enrich doesn't fit/),
    });
  });
});
