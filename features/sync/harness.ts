// What sync's tests run on: a bare repo as the remote, a clone as the project's folder and a second
// clone as someone else's, all in a temp folder; projects and sessions are stand-ins, the feature
// runs in core's runtime, and time is a clock the tests move by hand.

import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  createEventBus,
  createFeatureRuntime,
  createRegistry,
  createVerbContext,
  defineFeature,
  defineVerb,
  openDatabase,
  type Clock,
  type HubEvent,
} from "@dev-hub/core";
import { afterAll } from "vite-plus/test";
import { z } from "zod";
import type { SyncProject } from "./contract.ts";
import { createSyncFeature } from "./manifest.ts";

export const MINUTE = 60_000;

/** Runs git as the person would in a terminal; throws with git's words. */
export const sh = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** Writes files, commits them all and answers the new commit. */
export function commit(cwd: string, message: string, files: Record<string, string | null>): string {
  for (const [path, text] of Object.entries(files)) {
    if (text === null) rmSync(join(cwd, path), { recursive: true });
    else {
      // A file may come where a folder was.
      rmSync(join(cwd, path), { recursive: true, force: true });
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), text);
    }
  }
  const tops = new Set(Object.keys(files).map((path) => path.split("/")[0]!));
  if (tops.size > 0) sh(cwd, "add", "--all", "--force", "--", ...tops);
  sh(cwd, "commit", "-q", "-m", message);
  return sh(cwd, "rev-parse", "HEAD");
}

function manualClock() {
  let now = Date.parse("2026-12-16T09:00:00Z");
  let seq = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  const clock: Clock = {
    now: () => now,
    setTimer: (run, ms) => {
      timers.set(++seq, { at: now + ms, run });
      return seq;
    },
    clearTimer: (timer) => void timers.delete(timer as number),
  };
  return {
    clock,
    timers: () => timers.size,
    /** Time passes; the timers due fire, each once (what they start isn't waited for). */
    pass(ms: number) {
      now += ms;
      for (const [id, t] of [...timers].filter(([, timer]) => timer.at <= now)) {
        timers.delete(id);
        t.run();
      }
    },
  };
}

export type FakeSession = {
  id: string;
  projectId: string;
  parentId: string | null;
  title: string;
  directory: string | null;
  status: string;
};

let template: string | undefined;
afterAll(() => {
  if (template) rmSync(template, { recursive: true, force: true });
});

/** The three repos, made once for a test file: each test gets a copy. */
function repos(): string {
  if (template) return template;
  // The person's own git config (signing, hooks, a default branch) stays out.
  process.env.GIT_CONFIG_GLOBAL = "/dev/null";
  const root = realpathSync(mkdtempSync(join(tmpdir(), "dh-sync-all-")));
  const identity = (cwd: string) => {
    sh(cwd, "config", "user.email", "t@example.com");
    sh(cwd, "config", "user.name", "T");
  };
  sh(root, "init", "-q", "--bare", "-b", "main", "remote.git");
  const other = join(root, "colleague");
  sh(root, "clone", "-q", join(root, "remote.git"), other);
  identity(other);
  sh(other, "switch", "-q", "-C", "main");
  commit(other, "first", { "a.txt": "one\n", "dir/b.txt": "b\n", ".gitignore": ".env\ncache/\n" });
  sh(other, "push", "-q", "-u", "origin", "main");
  sh(root, "clone", "-q", join(root, "remote.git"), join(root, "acme"));
  identity(join(root, "acme"));
  return (template = root);
}

export async function setup() {
  const from = repos();
  const root = realpathSync(mkdtempSync(join(tmpdir(), "dh-sync-")));
  cpSync(from, root, { recursive: true });
  const [remote, folder, other] = ["remote.git", "acme", "colleague"].map((d) => join(root, d)) as [
    string,
    string,
    string,
  ];
  for (const clone of [folder, other]) {
    const config = join(clone, ".git/config");
    writeFileSync(config, readFileSync(config, "utf8").replaceAll(from, root));
  }

  const time = manualClock();
  const db = openDatabase(":memory:");
  const bus = createEventBus();
  const events: HubEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const sessions = new Map<string, FakeSession>();
  const starts: Record<string, unknown>[] = [];
  const hooks = {
    /** Runs at each read of the sessions, with how many came before in this sync. */
    onSessions: undefined as ((nth: number) => unknown) | undefined,
    /** Runs while a session is being started. */
    onStart: undefined as (() => unknown) | undefined,
    failStart: "",
    /** The next read of the projects fails. */
    failProjects: false,
    /** The project is in the list. */
    listed: true,
  };
  let reads = 0;
  const verb = (
    name: string,
    run: (input: Record<string, unknown>) => unknown,
    risk: "read" | "write" = "read",
  ) =>
    defineVerb({
      name,
      risk,
      scope: "free",
      description: `${name}, faked for the sync tests.`,
      input: z.record(z.string(), z.unknown()),
      output: z.unknown(),
      run: async (input) => run(input),
    });
  const registry = createRegistry([]);
  const runtime = createFeatureRuntime({ registry, db, bus });
  const fakes = [
    defineFeature({
      name: "projects",
      description: "Projects, faked.",
      verbs: [
        // Hidden, so a sync that forgets to ask for those finds nothing.
        verb("projects.list", ({ includeHidden }) => {
          if (hooks.failProjects) {
            hooks.failProjects = false;
            throw new Error("not now");
          }
          const listed = includeHidden && hooks.listed;
          return { projects: listed ? [{ id: "p1", name: "acme", path: folder }] : [] };
        }),
      ],
    }),
    defineFeature({
      name: "sessions",
      description: "Sessions, faked.",
      verbs: [
        verb("sessions.list", async () => {
          await hooks.onSessions?.(reads++);
          return { sessions: [...sessions.values()] };
        }),
        verb(
          "sessions.start",
          async (input) => {
            await hooks.onStart?.();
            if (hooks.failStart) throw new Error(hooks.failStart);
            starts.push(input);
            const id = `job${starts.length}`;
            sessions.set(id, { ...session(id), status: "running" });
            return { session: { id } };
          },
          "write",
        ),
      ],
    }),
  ];
  const session = (id: string): FakeSession => ({
    id,
    projectId: "p1",
    parentId: null,
    title: `Session ${id}`,
    directory: null,
    status: "running",
  });
  const sync = createSyncFeature({ clock: time.clock });
  const features = [...fakes, sync];
  await runtime.apply(features);
  const ctx = createVerbContext({ registry, db, bus });
  /** Publishes an event and lets its handlers run. */
  const tell = async (event: HubEvent) => {
    bus.emit(event);
    await new Promise((done) => setImmediate(done));
  };
  const call = async <T>(name: string, input: Record<string, unknown> = {}): Promise<T> => {
    reads = 0;
    return (await ctx.call!(name, { projectId: "p1", ...input })) as T;
  };
  const projectOf = async () =>
    (await call<{ projects: SyncProject[] }>("sync.status")).projects[0]!;
  return {
    root,
    remote,
    folder,
    other,
    time,
    ctx,
    asAgent: createVerbContext({ registry, db, bus, caller: "agent" }),
    events,
    hooks,
    starts,
    sessions,
    call,
    projectOf,
    /** Switches sync on; the sync that starts waits for the clock, or for `now`. */
    on: (setting: Record<string, unknown> = {}) =>
      call<{ project: SyncProject }>("sync.setSetting", { on: true, ...setting }),
    now: async () => (await call<{ project: SyncProject }>("sync.now")).project,
    /** Lets `ms` pass and waits for the sync a timer started, if one did. */
    async pass(ms: number) {
      reads = 0;
      time.pass(ms);
      for (let i = 0; i < 5; i++) await new Promise((done) => setImmediate(done));
      while ((await projectOf())?.status.running) await new Promise((done) => setTimeout(done, 5));
    },
    /** A colleague pushes a commit. */
    push(message: string, files: Record<string, string | null>) {
      sh(other, "pull", "-q", "--rebase");
      const at = commit(other, message, files);
      sh(other, "push", "-q");
      return at;
    },
    /** Stores a commit object as given and answers its hash. */
    hash: (commitText: string | Buffer) =>
      execFileSync("git", ["hash-object", "-t", "commit", "-w", "--stdin"], {
        cwd: folder,
        input: commitText,
        encoding: "utf8",
      }).trim(),
    fastImport: (stream: string) =>
      execFileSync("git", ["fast-import", "--quiet"], { cwd: folder, input: stream }),
    addSession(more: Partial<FakeSession> & { id: string }) {
      sessions.set(more.id, { ...session(more.id), ...more });
    },
    /** A session's status changes, as sessions tells it. */
    async sessionTo(id: string, status: string) {
      sessions.set(id, { ...sessions.get(id)!, status });
      await tell({ type: "sessions.upserted", session: sessions.get(id)! });
    },
    tell,
    restart: async () => {
      await runtime.apply(fakes);
      await runtime.apply(features);
    },
    stopFeature: () => runtime.apply(fakes),
    async end() {
      await runtime.stop();
      db.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

export type Setup = Awaited<ReturnType<typeof setup>>;
