// The hiring end-to-end harness (app/hiring*.test.ts): the composition root's
// wiring with real projects, harness, library, lead and sessions on a fake
// Agent SDK.
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEventBus,
  createRegistry,
  createVerbContext,
  migrate,
  openDatabase,
  resolveEnabled,
  type Feature,
  type HubEvent,
} from "@dev-hub/core";
import { createSessionsFeature } from "@dev-hub/feature-sessions";
import {
  createFakeQuery,
  fakeCatalog,
  sdk,
  type FakeRun,
} from "@dev-hub/feature-sessions/fake-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, expect, vi } from "vite-plus/test";
import { installedNames, loadFeatures } from "./hub.ts";

const installed = await loadFeatures(installedNames());
const runs = (name: string) =>
  resolveEnabled(installed, [name]).features.some((f) => f.name === name);
export const hiringInstalled = runs("hiring") && runs("lead");

const ACCOUNT = { email: "a@example.com", subscriptionType: "max" };

export type Candidate = {
  id: string;
  projectId: string;
  name: string;
  status: string;
  revision: number;
  to: string;
  content: string;
  asks: { field: string; note: string | null }[];
  declineReason: string | null;
  hiredAs: string | null;
};

export const homes: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

export const ARCHITECT =
  "---\nname: architect\ndescription: Plans a change before it is built.\nmodel: opus\n---\n\n" +
  "You are the architect.\n";
export const WIDE =
  "---\nname: builder\ndescription: Builds the spec\nmodel: sonnet\neffort: high\n" +
  "tools: Read, Edit, Bash\npermissionMode: bypassPermissions\nhooks:\n  Stop: []\n" +
  "mcpServers:\n  extra:\n    command: extra\nskills:\n  - tdd\nfavourite: blue\n---\n\n" +
  "You build.\n";

export async function hiringHub(options: { personalRoot?: string; recruiter?: boolean } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "dev-hub-hiring-e2e-")));
  homes.push(home);
  const work = join(home, "work");
  const other = join(home, "other");
  mkdirSync(work);
  mkdirSync(other);
  vi.stubEnv("CLAUDE_CONFIG_DIR", join(home, "claude-home"));
  vi.stubEnv("DEV_HUB_HOME", home);
  const fake = createFakeQuery(fakeCatalog, ACCOUNT as never);
  const sessions = createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude" });
  const { createLeadFeature } = (await import("@dev-hub/feature-lead" as string)) as {
    createLeadFeature: (o: { dir: () => string }) => Feature;
  };
  const { createLibraryFeature } = (await import("@dev-hub/feature-library" as string)) as {
    createLibraryFeature: (o: { dir: () => string; personalRoot: () => string }) => Feature;
  };
  const lib = join(home, "library");
  const personalRoot = options.personalRoot ?? join(home, "project-libraries");
  const lead = createLeadFeature({ dir: () => join(home, "lead") });
  const library = createLibraryFeature({ dir: () => lib, personalRoot: () => personalRoot });
  const others = await loadFeatures(
    installedNames().filter((n) => !["sessions", "lead", "library"].includes(n)),
  );
  const all = [...others, sessions, lead, library];
  const features = resolveEnabled(
    all,
    all.map((f) => f.name),
  ).features;
  const registry = createRegistry(features);
  const db = openDatabase(":memory:");
  migrate(db, features);
  const bus = createEventBus();
  const events: HubEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const ctx = createVerbContext({ registry, db, bus });
  await library.start!(ctx);
  // Hiring's start hook starts dev-hub's recruiter, as at start-up.
  if (options.recruiter) await features.find((f) => f.name === "hiring")!.start!(ctx);
  const call = async <T = Record<string, unknown>>(name: string, input: unknown) =>
    (await ctx.call!(name, input)) as T;
  const agent = async <T = Record<string, unknown>>(name: string, input: unknown) =>
    (await ctx.as!("agent").call!(name, input)) as T;
  const { project } = await call<{ project: { id: string } }>("projects.add", { path: work });
  const { project: second } = await call<{ project: { id: string } }>("projects.add", {
    path: other,
  });
  const projectId = project.id;

  const runOf = (sessionId: string): FakeRun =>
    fake.runs.findLast((r) => r.options.env?.DEV_HUB_SESSION_ID === sessionId)!;
  const sentTo = (sessionId: string) =>
    fake.runs
      .filter((r) => r.options.env?.DEV_HUB_SESSION_ID === sessionId)
      .flatMap((r) => r.sent.map((m) => m.message.content))
      .map((c) => (typeof c === "string" ? c : JSON.stringify(c)));

  /** Starts the lead, seeing only the first project, and lets its first turn end. */
  async function startLead() {
    const out = await call<{ sessionId: string }>("lead.start", {});
    await call("lead.setVisible", { projectIds: [projectId] });
    await call("sessions.send", { id: out.sessionId, text: "Hi" });
    const run = runOf(out.sessionId);
    run.push(sdk.init(`claude-${out.sessionId}`));
    run.push(sdk.result());
    await vi.waitFor(async () => {
      const { sessions } = await call<{ sessions: { id: string; status: string }[] }>(
        "sessions.list",
        {},
      );
      expect(sessions.find((s) => s.id === out.sessionId)?.status).toBe("idle");
    });
    return out.sessionId;
  }

  const propose = (content: string, extra: Record<string, unknown> = {}) =>
    agent<{ candidate: Candidate }>("hiring.propose", {
      projectId,
      content,
      reason: "The team has no one for this.",
      ...extra,
    }).then((o) => o.candidate);

  /** The personal library's folder for the first project. */
  const personalDir = async () =>
    (await call<{ folder: string }>("library.personal", { projectId })).folder;

  const libraryAgents = () =>
    existsSync(join(lib, "agents")) ? readdirSync(join(lib, "agents")) : [];

  return {
    home,
    lib,
    work,
    events,
    call,
    agent,
    projectId,
    secondId: second.id,
    runOf,
    sentTo,
    startLead,
    propose,
    personalDir,
    libraryAgents,
    /** Calls a verb as an agent in this session (its in-session tools' caller). */
    asSession: async <T = Record<string, unknown>>(session: string, name: string, input: unknown) =>
      (await ctx.as!("agent", { session }).call!(name, input)) as T,
  };
}

export async function toolsOf(run: FakeRun) {
  await vi.waitFor(() => expect(run.mcpServers.devhub).toBeDefined());
  const server = run.mcpServers.devhub as McpSdkServerConfigWithInstance;
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.instance.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[])[0]!.text;
    return { isError: Boolean(result.isError), text };
  };
  return { client, call };
}
