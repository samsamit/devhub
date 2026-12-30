// A workspace's app (docs/specs/workspace-app.md 6): the custom command's
// status answers `app`, read on demand and kept in memory. Scratch folders
// and scripts in the temp folder only.

import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate, openDatabase, type HubEvent, type Verb, type VerbContext } from "@dev-hub/core";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { appClock, appOf, forgetApps, readingOf } from "./app.ts";
import type { WorkspaceApp } from "./contract.ts";
import manifest from "./manifest.ts";

let root: string;
let log: string;
let events: HubEvent[];
let ctx: VerbContext;
let now: number;
let tickets: { id: string; key: string; title: string; state: string; category: string }[];

afterEach(() => rmSync(root, { recursive: true, force: true }));

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "dh-app-")));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  log = join(root, "..", `app-${Date.now()}-${Math.random()}.log`);
  now = 1_000_000;
  appClock.now = () => now;
  forgetApps();
  events = [];
  tickets = [
    { id: "t1", key: "T-1", title: "One", state: "doing", category: "open" },
    { id: "t2", key: "T-2", title: "Two", state: "done", category: "done" },
  ];
  const db = openDatabase(":memory:");
  migrate(db, [manifest]);
  const verbs = new Map<string, Verb>(manifest.verbs.map((v) => [v.name, v]));
  ctx = {
    db,
    emit: (e) => events.push(e),
    verb: (name) =>
      (verbs.get(name) ??
        (["tickets.list", "tickets.get", "sessions.list", "projects.list"].includes(name)
          ? ({ name } as Verb)
          : undefined)) as never,
    call: async (name, input) => {
      const i = input as Record<string, string>;
      if (name === "projects.list") return { projects: [{ id: "p1", name: "r", path: root }] };
      if (name === "tickets.list") return { tickets };
      if (name === "tickets.get") return { ticket: tickets.find((t) => t.id === i.ticketId) };
      if (name === "sessions.list") return { sessions: [] };
      const v = verbs.get(name)!;
      return v.run(v.input.parse(input), ctx);
    },
  } as VerbContext;
});

async function verb<T>(name: string, input: unknown): Promise<T> {
  const v = manifest.verbs.find((x) => x.name === `workspaces.${name}`)!;
  return v.output.parse(await v.run(v.input.parse(input), ctx)) as T;
}

type AppRow = {
  ticketId: string;
  app: WorkspaceApp | null;
  current: boolean;
  error: string | null;
};
const apps = (input: { ticketId?: string; refresh?: boolean } = {}) =>
  verb<{ projects: { id: string; apps: AppRow[] }[] }>("app", { projectId: "p1", ...input }).then(
    (r) => r.projects[0]?.apps ?? [],
  );
const wsOf = (ticketId: string) =>
  (
    ctx.db.prepare("SELECT id FROM workspaces_workspaces WHERE ticket_id = ?").get(ticketId) as {
      id: string;
    }
  ).id;
const runs = () => readFileSync(log, "utf8").split("\n").filter(Boolean).length;

/**
 * A custom command whose status prints what the file `answer` beside the log holds; each
 * status run adds a line to the log. Workspaces for T-1 and T-2 are made.
 */
async function withCommand(answer: string) {
  const answerFile = `${log}.answer`;
  writeFileSync(answerFile, answer);
  const dir = mkdtempSync(join(tmpdir(), "dh-app-cmd-"));
  const cmd = join(dir, "run.sh");
  writeFileSync(
    cmd,
    [
      "#!/bin/sh",
      'read input; key=$(printf "%s" "$input" | sed -n \'s/.*"key":"\\([^"]*\\)".*/\\1/p\')',
      'case "$1" in',
      `  create) mkdir -p "$PWD/.ws/$key"; printf '{"path":"%s"}' "$PWD/.ws/$key" ;;`,
      `  status) echo "$key" >> ${log}`,
      `    if [ -f ${log}.slow ]; then echo + >> ${log}.overlap; sleep 0.3; echo - >> ${log}.overlap; fi`,
      `    cat ${answerFile} ;;`,
      "esac",
    ].join("\n"),
  );
  chmodSync(cmd, 0o755);
  await verb("setSetting", { projectId: "p1", kind: "custom", custom: [cmd] });
  await verb("ensure", { projectId: "p1", ticketId: "t1" });
  await verb("ensure", { projectId: "p1", ticketId: "t2" });
  writeFileSync(log, "");
  return (next: string) => writeFileSync(answerFile, next);
}

const running = JSON.stringify({
  status: "ok",
  app: {
    state: "running",
    detail: "up\u0007 2h",
    urls: [
      { url: "https://acme-1.localhost", label: "App" },
      { url: "javascript:alert(1)" },
      { url: "file:///etc/passwd" },
      { url: "https://me:secret@acme-1.localhost" },
      { url: `https://acme-1.localhost/${"x".repeat(2100)}` },
    ],
  },
});

it("reads the app from status: control characters cleaned, only http(s) links kept", () => {
  expect(appOf(JSON.parse(running).app)).toEqual({
    state: "running",
    detail: "up 2h",
    urls: [{ url: "https://acme-1.localhost", label: "App" }],
  });
  expect(appOf(undefined)).toBeNull();
  expect(appOf(null)).toBeNull();
  expect(appOf({ state: "flying" })).toBe("malformed");
  expect(appOf({ state: "starting", detail: "x".repeat(300) })).toMatchObject({
    detail: "x".repeat(200),
    urls: [],
  });
});

it("runs status once per freshness window, for every caller at once", async () => {
  await withCommand(running);
  const [a, b] = await Promise.all([apps({ ticketId: "t1" }), apps({ ticketId: "t1" })]);
  expect(a[0]).toMatchObject({ ticketId: "t1", current: true, app: { state: "running" } });
  expect(b).toEqual(a);
  expect(runs()).toBe(1);
  now += 30_000;
  await apps({ ticketId: "t1" });
  expect(runs()).toBe(1);
  now += 31_000;
  await apps({ ticketId: "t1" });
  expect(runs()).toBe(2);
  // The person's Check again runs now, but never twice within 5 s.
  await apps({ ticketId: "t1", refresh: true });
  expect(runs()).toBe(2);
  now += 5_000;
  await apps({ ticketId: "t1", refresh: true });
  expect(runs()).toBe(3);
});

it("asks a starting app again sooner, and tells the browser only of a change", async () => {
  const answer = await withCommand(
    JSON.stringify({ status: "ok", app: { state: "starting", detail: "deploying" } }),
  );
  await apps({ ticketId: "t1" });
  now += 10_000;
  await apps({ ticketId: "t1" });
  expect(runs()).toBe(2);
  expect(events.filter((e) => e.type === "workspaces.app")).toHaveLength(1);
  answer(running);
  now += 10_000;
  await apps({ ticketId: "t1" });
  const told = events.filter((e) => e.type === "workspaces.app");
  expect(told).toHaveLength(2);
  expect(told[1]).toMatchObject({ projectId: "p1", ticketId: "t1", app: { state: "running" } });
});

it("without a ticket, skips done tickets and asks a command that reports no app rarely", async () => {
  await withCommand(JSON.stringify({ status: "ok" }));
  const all = await apps();
  expect(all.map((r) => r.ticketId)).toEqual(["t1", "t2"]);
  expect(all[0]!.app).toBeNull();
  expect(runs()).toBe(1);
  // Named, a done ticket's is asked about.
  await apps({ ticketId: "t2" });
  expect(runs()).toBe(2);
  now += 5 * 60_000;
  await apps();
  expect(runs()).toBe(2);
  now += 5 * 60_000;
  await apps();
  expect(runs()).toBe(3);
});

it("runs at most 3 of a project's status at once", async () => {
  tickets.push(
    { id: "t3", key: "T-3", title: "Three", state: "doing", category: "open" },
    { id: "t4", key: "T-4", title: "Four", state: "doing", category: "open" },
    { id: "t5", key: "T-5", title: "Five", state: "doing", category: "open" },
  );
  await withCommand(running);
  for (const t of ["t3", "t4", "t5"]) await verb("ensure", { projectId: "p1", ticketId: t });
  writeFileSync(log, "");
  writeFileSync(`${log}.slow`, "");
  // Two callers at once share the project's 3 places and each workspace's run.
  await Promise.all([apps(), apps()]);
  expect(runs()).toBe(4);
  let at = 0;
  let most = 0;
  for (const step of readFileSync(`${log}.overlap`, "utf8").split("\n").filter(Boolean)) {
    at += step === "+" ? 1 : -1;
    most = Math.max(most, at);
  }
  expect(most).toBe(3);
});

it("keeps the last state as not current when status fails, and drops a malformed app alone", async () => {
  const answer = await withCommand(running);
  await apps({ ticketId: "t1" });
  answer('{"error":{"message":"docker is down"}}');
  now += 61_000;
  expect((await apps({ ticketId: "t1" }))[0]).toMatchObject({
    app: { state: "running" },
    current: false,
    error: expect.stringMatching(/docker is down/),
  });
  answer(JSON.stringify({ status: "ok", app: { state: 7 } }));
  now += 61_000;
  expect((await apps({ ticketId: "t1" }))[0]).toMatchObject({
    app: null,
    current: true,
    error: expect.stringMatching(/couldn't be read/),
  });
});

it("feeds the memory from every status run; forgets it when the setting changes or it stops", async () => {
  await withCommand(running);
  await verb("list", { projectId: "p1" });
  expect(runs()).toBe(2);
  expect((await apps({ ticketId: "t1" }))[0]!.app?.state).toBe("running");
  expect(runs()).toBe(2);
  // Every project's at once, as the board asks.
  const every = await verb<{ projects: { id: string; apps: AppRow[] }[] }>("app", {});
  expect(every.projects.map((p) => [p.id, p.apps.length])).toEqual([["p1", 2]]);
  const t1 = () => readingOf({ id: wsOf("t1"), projectId: "p1", ticketId: "t1" }).checkedAt;
  await manifest.stop!("switch");
  expect(t1()).toBeNull();
  await apps({ ticketId: "t1" });
  expect(t1()).not.toBeNull();
  await verb("setSetting", { projectId: "p1", kind: "worktree" });
  expect(await apps()).toEqual([]);
  // Core runs the feature's handler on its own event.
  await manifest.on!["workspaces.setting"]!(events.at(-1)!, ctx);
  expect(t1()).toBeNull();
});

it("never brings back the reading of a workspace removed while its status ran", async () => {
  await withCommand(running);
  const id = wsOf("t1");
  const asked = apps({ ticketId: "t1" });
  await manifest.on!["workspaces.removed"]!(
    { type: "workspaces.removed", projectId: "p1", workspaceId: id, ticketId: "t1" },
    ctx,
  );
  ctx.db.prepare("DELETE FROM workspaces_workspaces WHERE id = ?").run(id);
  await asked;
  expect(readingOf({ id, projectId: "p1", ticketId: "t1" }).checkedAt).toBeNull();
  // Nor of one whose run was under way when the feature stopped.
  writeFileSync(`${log}.slow`, "");
  writeFileSync(log, "");
  const again = apps({ ticketId: "t2" });
  while (runs() === 0) await new Promise((r) => setTimeout(r, 10));
  await manifest.stop!("switch");
  await again;
  expect(readingOf({ id: wsOf("t2"), projectId: "p1", ticketId: "t2" }).checkedAt).toBeNull();
});
