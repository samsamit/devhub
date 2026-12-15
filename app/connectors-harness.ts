// The connectors end-to-end harness (docs/specs/connectors.md 12.2, linear.md
// 12, ticket-integrations.md 12), wired as the composition root wires it: real
// projects, sessions (on a fake Agent SDK) and tickets, connectors with the
// Linear kind on the fake Linear and a clock the test moves. A test file calls
// `cleanUp` after each test. Tests run only while `connectors` is installed
// (`linearInstalled`), so removing the feature keeps the suite green.

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEventBus,
  createFeatureRuntime,
  createRegistry,
  createVerbContext,
  openDatabase,
  resolveEnabled,
  type Feature,
  type FeatureRuntime,
  type HubEvent,
} from "@dev-hub/core";
import { createSessionsFeature } from "@dev-hub/feature-sessions";
import { createFakeQuery, fakeCatalog } from "@dev-hub/feature-sessions/fake-sdk";
import { expect, vi } from "vite-plus/test";
import { installedNames, loadFeatures } from "./hub.ts";

const installed = await loadFeatures(installedNames());
export const linearInstalled = resolveEnabled(installed, ["connectors"]).features.some(
  (f) => f.name === "connectors",
);

export const MINUTE = 60_000;
export const DAY = 24 * 60 * MINUTE;
export const KEY = "lin_api_FAKEKEYFORTESTS0123456789abcdef";

export type Source = {
  feature: string;
  label: string;
  key: string;
  url: string;
  live: boolean;
  note: string | null;
  details: { label: string; value: string }[];
  owns: { fields: string[]; comments: boolean };
  writes: string[];
  agents: boolean;
};
export type Ticket = {
  id: string;
  key: string;
  title: string;
  state: string;
  category: string;
  stateKnown: boolean;
  fields: Record<string, string>;
  source: Source | null;
};
export type Connection = {
  projectId: string;
  targetKey: string;
  syncedAt: string | null;
  error: string | null;
  errorKind: string | null;
  retryAt: string | null;
  note: string | null;
  tickets: number;
  detached: number;
  missingStates: string[];
  mappingSet: boolean;
  undo: { at: string; fields: string[]; labels: string[]; replaced: number } | null;
  agentsWrite: boolean;
  unsent: number;
};

const homes: string[] = [];
const runtimes: FeatureRuntime[] = [];
/** Stops every hub the test made and removes its home; call it in `afterEach`. */
export async function cleanUp() {
  for (const runtime of runtimes.splice(0)) await runtime.stop();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
}

export async function linearHub() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "dev-hub-connectors-e2e-")));
  homes.push(home);
  vi.stubEnv("CLAUDE_CONFIG_DIR", join(home, "claude-home"));
  vi.stubEnv("DEV_HUB_HOME", home);
  const logged: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...args) => void logged.push(args.join(" ")));
  vi.spyOn(console, "log").mockImplementation((...args) => void logged.push(args.join(" ")));
  const fakeSdk = createFakeQuery(fakeCatalog, { email: "a@example.com" } as never);
  const sessions = createSessionsFeature({ query: fakeSdk.query, claudePath: () => "/bin/claude" });

  let now = Date.parse("2026-11-30T09:00:00.000Z");
  const timers = new Map<number, { at: number; run: () => void }>();
  let seq = 0;
  const clock = {
    now: () => now,
    setTimer: (run: () => void, ms: number) => {
      timers.set(++seq, { at: now + ms, run });
      return seq;
    },
    clearTimer: (timer: unknown) => void timers.delete(timer as number),
  };
  // The connectors package is loaded by name, as the composition root does.
  const { createFakeLinear } = (await import(
    "@dev-hub/feature-connectors/fake-linear" as string
  )) as {
    // Loose on purpose: app/ names no feature's files, so deleting the folder leaves this typed.
    createFakeLinear: (o: { now: () => number }) => {
      requests: { operation: string; variables: Record<string, any>; bare: boolean }[];
      [method: string]: any;
    };
  };
  const { createConnectorsFeature } = (await import("@dev-hub/feature-connectors" as string)) as {
    createConnectorsFeature: (o: object) => Feature;
  };
  const linear = createFakeLinear({ now: () => now });
  const me = linear.addKey(KEY, "Ann Example");
  const bob = linear.addUser("Bob Builder");
  linear.addTeam("ENG", "Engineering");
  linear.addTeam("OPS", "Operations");

  const others = installed.filter((f) => ["projects", "tickets"].includes(f.name));
  const { features } = resolveEnabled(
    [...others, sessions, createConnectorsFeature({ fetch: linear.fetch, clock })],
    ["projects", "sessions", "tickets", "connectors"],
  );
  const registry = createRegistry([]);
  const db = openDatabase(":memory:");
  const bus = createEventBus();
  const events: HubEvent[] = [];
  bus.subscribe((event) => void events.push(event));
  const runtime = createFeatureRuntime({ registry, db, bus });
  runtimes.push(runtime);
  await runtime.apply(features);
  const ctx = createVerbContext({ registry, db, bus });
  const call = async <T = Record<string, any>>(name: string, input: unknown) =>
    (await ctx.call!(name, input)) as T;
  const agent = ctx.as!("agent");

  mkdirSync(join(home, "work"));
  const { project } = await call<{ project: { id: string } }>("projects.add", {
    path: join(home, "work"),
  });
  const projectId = project.id;

  const connectionEvents = () => events.filter((e) => e.type === "connectors.link").length;

  const h = {
    ctx,
    call,
    agent,
    linear,
    me,
    bob,
    events,
    logged,
    projectId,
    secrets: registry.secrets,
    get now() {
      return now;
    },
    /** Moves the clock and fires the timers that came due. */
    pass(ms: number) {
      now += ms;
      for (const [id, timer] of timers) {
        if (timer.at > now) continue;
        timers.delete(id);
        timer.run();
      }
    },
    /** Moves the clock and waits for the poll that comes due to finish. */
    async poll(ms = MINUTE) {
      const before = connectionEvents();
      h.pass(ms);
      await vi.waitFor(() => expect(connectionEvents()).toBeGreaterThan(before));
    },
    timers: () => timers.size,
    async setKey() {
      return call<{ connection: { id: string }; targets: { id: string; key: string }[] }>(
        "connectors.add",
        { kind: "linear", secret: KEY },
      );
    },
    async connect(rule: { whose?: "me" | "anyone"; label?: string | null; team?: string } = {}) {
      const { connection, targets } = await h.setKey();
      return call<{ link: Connection }>("connectors.link", {
        projectId,
        connectionId: connection.id,
        target: targets.find((t) => t.key === (rule.team ?? "ENG"))!.id,
        rule: { whose: rule.whose ?? "anyone", label: rule.label ?? null },
      });
    },
    async tickets(category = "all") {
      return (await call<{ tickets: Ticket[] }>("tickets.list", { projectId, category })).tickets;
    },
    async ticket(key: string) {
      return (await call<{ ticket: Ticket }>("tickets.get", { projectId, ticketId: key })).ticket;
    },
    async connection() {
      return (await call<{ links: Connection[] }>("connectors.links", { projectId })).links[0]!;
    },
    runtime,
    features,
  };
  return h;
}
