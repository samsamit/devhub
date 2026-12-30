// The MCP servers verbs at the verb seam (docs/specs/mcp-servers.md): the
// list Claude Code gives through a probe, what is hidden and cut from it, who
// may refresh, and switching and reconnecting servers in live sessions. On the
// fake SDK.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cutEnv,
  migrate,
  openDatabase,
  type CommandRun,
  type HubEvent,
  type VerbContext,
} from "@dev-hub/core";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { SessionSummary } from "../chat.ts";
import { createFakeQuery, type FakeMcpServer, type FakeRun } from "../fake-sdk.ts";
import { createSessionsFeature } from "../manifest.ts";
import type { McpList } from "./rows.ts";
import { safeAuthUrl } from "./address.ts";

const PROJECT = { id: "p1", name: "repo", path: "/work/repo", addedAt: "2026-01-01T00:00:00Z" };
const OTHER = { id: "p2", name: "other", path: "/work/other", addedAt: "2026-01-01T00:00:00Z" };
const ACCOUNT = { email: "dev@example.com", apiProvider: "firstParty" } as const;
const TOKEN = "tok_9f8e7d6c";

const SERVERS: FakeMcpServer[] = [
  {
    name: "acme",
    source: "user",
    scope: "user",
    config: {
      type: "stdio",
      command: "/opt/bin/acme-mcp",
      args: ["--key", TOKEN],
      env: { K: TOKEN },
    },
    tools: [{ name: "a" }, { name: "b" }],
  },
  {
    name: "remote",
    source: "project",
    scope: "project",
    status: "needs-auth",
    config: {
      type: "http",
      url: `https://mcp.example.com/v1/sse?key=${TOKEN}`,
      headers: { A: TOKEN },
    },
  },
  {
    name: "broken",
    source: "plugin",
    scope: "dynamic",
    status: "failed",
    error: `spawn failed: /opt/bin/acme-mcp --key ${TOKEN}\n${"x".repeat(400)}`,
    config: { type: "stdio", command: "/opt/bin/acme-mcp", args: ["--key", TOKEN] },
  },
  { name: "devhub", source: "sdk", scope: "dynamic", config: { type: "sdk", name: "devhub" } },
];

let events: HubEvent[];
let fake: ReturnType<typeof createFakeQuery>;
let feature: ReturnType<typeof createSessionsFeature>;
let ctx: VerbContext;
let probeDir: string;
let commands: CommandRun[];
let commandCode: number;
let commandThrows: string | null;

beforeEach(() => {
  const db = openDatabase(":memory:");
  migrate(db, [createSessionsFeature()]);
  events = [];
  commands = [];
  commandCode = 0;
  commandThrows = null;
  probeDir = mkdtempSync(join(tmpdir(), "dh-mcp-"));
  fake = createFakeQuery(undefined, ACCOUNT);
  fake.mcp.servers = SERVERS;
  feature = createSessionsFeature({
    query: fake.query,
    claudePath: () => "/bin/claude",
    mcpProbeDir: probeDir,
    mcpPollMs: 1,
    mcpWaitMs: 200,
    mcpMarginMs: 30,
    mcpFlowMs: 400,
    mcpCommand: async (run) => {
      commands.push(run);
      if (commandThrows) throw new Error(commandThrows);
      return { code: commandCode, stdout: "", stderr: `echoed ${TOKEN}` };
    },
    mcpFlowPollMs: 5,
  });
  ctx = {
    db,
    emit: (e) => events.push(e),
    call: async () => ({ projects: [PROJECT, OTHER] }),
  };
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

async function verb<T>(name: string, input: unknown, as: VerbContext = ctx): Promise<T> {
  const v = feature.verbs.find((x) => x.name === `sessions.${name}`)!;
  return v.output.parse(await v.run(v.input.parse(input), as)) as T;
}
const agent = (): VerbContext => ({ ...ctx, caller: "agent" });
const servers = (input: Record<string, unknown> = { projectId: "p1" }, as?: VerbContext) =>
  verb<{
    checkedAt: string | null;
    servers: McpList["servers"] | null;
    signInAvailable: boolean | null;
  }>("mcpServers", input, as);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
/** Probes that were started (a live session keeps its transcript). */
const probes = () => fake.runs.filter((r) => r.options.persistSession === false);
const started = async (projectId = "p1", profile = false) => {
  const input = profile
    ? { projectId, prompt: "Hi", profile: { appendSystemPrompt: "Lead.", scopeVerb: "lead.scope" } }
    : { projectId, prompt: "Hi" };
  const { session } = await verb<{ session: SessionSummary }>(
    profile ? "startWithProfile" : "start",
    input,
  );
  await settle();
  return session;
};
const toggles = (run: FakeRun) => run.controls.filter((c) => c.name === "toggleMcpServer");

describe("sessions.mcpServers", () => {
  it("probes with the user's MCP config, waits for servers to settle and closes the probe", async () => {
    fake.mcp.pendingCalls = 2;
    const out = await servers();
    const [probe] = probes();
    expect(probe.options).toMatchObject({
      cwd: "/work/repo",
      settingSources: ["user", "project", "local"],
      persistSession: false,
      settings: { disableAllHooks: true },
    });
    expect(probe.options).not.toHaveProperty("strictMcpConfig");
    expect(probe.options).not.toHaveProperty("mcpServers");
    expect(probe.sent).toEqual([]);
    expect(probe.closed).toBe(true);
    expect(out.servers?.map((s) => [s.name, s.status])).toEqual([
      ["acme", "connected"],
      ["remote", "needs-auth"],
      ["broken", "failed"],
    ]);
  });

  it("hides dev-hub's own server and gives a row nothing of a config but its command name or origin", async () => {
    const out = await servers();
    expect(out.servers?.find((s) => s.name === "devhub")).toBeUndefined();
    expect(out.servers?.slice(0, 2)).toEqual([
      expect.objectContaining({
        name: "acme",
        scope: "user",
        transport: "stdio",
        target: "acme-mcp",
        toolCount: 2,
        removable: "user",
        signIn: null,
      }),
      expect.objectContaining({
        name: "remote",
        scope: "project",
        transport: "http",
        target: "https://mcp.example.com",
        removable: "project",
        signIn: "http",
      }),
    ]);
    // A plugin's server: Claude Code's source wins over its scope; not removable.
    expect(out.servers?.[2]).toMatchObject({ scope: "plugin", removable: null });
    const error = out.servers![2].error!;
    expect(error).toHaveLength(300);
    expect(error).toMatch(/^spawn failed: acme-mcp … …/);
    // Nothing of the config leaves, in the output or in the event.
    expect(JSON.stringify([out, events])).not.toContain(TOKEN);
  });

  it("answers from the cache until refreshed, and user-wide runs in dev-hub's own empty folder", async () => {
    await servers();
    await servers();
    expect(probes()).toHaveLength(1);
    await servers({ projectId: "p1", refresh: true });
    expect(probes()).toHaveLength(2);
    await servers({});
    expect(probes().at(-1)!.options.cwd).toBe(probeDir);
    // The user-wide list is a list of its own.
    expect(events.at(-1)).toMatchObject({ type: "sessions.mcpListed", projectId: null });
  });

  it("gives an agent the cache alone: no probe, null before anyone looked, no refresh", async () => {
    expect(await servers({ projectId: "p1", refresh: true }, agent())).toEqual({
      checkedAt: null,
      servers: null,
      signInAvailable: null,
    });
    expect(probes()).toHaveLength(0);
    await servers();
    const seen = await servers({ projectId: "p1", refresh: true }, agent());
    expect(seen.servers).toHaveLength(3);
    expect(probes()).toHaveLength(1);
  });

  it("tells every provider on the folder, and only those", async () => {
    await verb("addProvider", { name: "Work", directory: "/home/u/.claude-work" });
    await verb("addProvider", { name: "Work 2", directory: "/home/u/.claude-work" });
    const providers = (await verb<{ providers: { id: string; name: string }[] }>("providers", {}))
      .providers;
    const id = (name: string) => providers.find((p) => p.name === name)!.id;
    events.length = 0;
    await servers({ providerId: id("Work"), projectId: "p1" });
    const listed = events.filter((e) => e.type === "sessions.mcpListed");
    expect(listed.map((e) => String(e.providerId)).toSorted((a, b) => a.localeCompare(b))).toEqual(
      [id("Work"), id("Work 2")].toSorted((a, b) => a.localeCompare(b)),
    );
    expect(probes().at(-1)!.options.env?.CLAUDE_CONFIG_DIR).toBe("/home/u/.claude-work");
  });

  it("closes a probe that is still waiting when sessions stop", async () => {
    fake.mcp.pendingCalls = 1000;
    const asked = servers().then(
      () => "",
      (e: Error) => e.message,
    );
    await settle();
    await feature.stop?.("shutdown");
    expect(await asked).toMatch(/stopping/);
    expect(probes()[0].closed).toBe(true);
  });
});

describe("a probe's limits", () => {
  it("gives back servers still pending past the wait, and closes the probe", async () => {
    fake.mcp.pendingCalls = 1000;
    const out = await servers();
    expect(out.servers?.map((s) => s.status)).toEqual(["pending", "pending", "pending"]);
    expect(probes()[0].closed).toBe(true);
  });

  it("gives up a probe whose request never answers", async () => {
    fake.mcp.hang = true;
    await expect(servers()).rejects.toThrow(/in time/);
    expect(probes()[0].closed).toBe(true);
  });

  it("makes one probe for two refreshes at once", async () => {
    await Promise.all([
      servers({ projectId: "p1", refresh: true }),
      servers({ projectId: "p1", refresh: true }),
    ]);
    expect(probes()).toHaveLength(1);
  });

  it("refuses a probe started while sessions stop", async () => {
    await servers();
    const stopping = feature.stop?.("shutdown");
    await expect(servers({ projectId: "p1", refresh: true })).rejects.toThrow(/stopping/);
    await stopping;
  });

  it("keeps a list read before a switch from overwriting it", async () => {
    fake.mcp.pendingCalls = 3;
    const reading = servers();
    await settle();
    fake.mcp.pendingCalls = 0;
    await verb("mcpSetEnabled", { projectId: "p1", server: "acme", enabled: false });
    await reading;
    const now = await servers();
    expect(now.servers?.find((s) => s.name === "acme")?.status).toBe("disabled");
  });
});

describe("sessions.mcpSetEnabled", () => {
  it("saves the choice through a probe and applies it to live sessions of the project, not to profile sessions or other projects", async () => {
    await started();
    await started("p1", true);
    await started("p2");
    const runs = fake.runs.filter((r) => !probes().includes(r));
    expect(runs).toHaveLength(3);

    const list = await verb<McpList>("mcpSetEnabled", {
      projectId: "p1",
      server: "acme",
      enabled: false,
    });
    // The probe toggled (Claude Code saved it) and reported the server off.
    const [probe] = probes();
    expect(toggles(probe)).toEqual([{ name: "toggleMcpServer", arg: ["acme", false] }]);
    expect(fake.mcp.disabled.get("/work/repo")).toEqual(new Set(["acme"]));
    expect(list.servers.find((s) => s.name === "acme")?.status).toBe("disabled");
    // Only the ordinary session in the project followed.
    expect(runs.map((r) => toggles(r).length)).toEqual([1, 0, 0]);
    expect(events.at(-1)).toMatchObject({ type: "sessions.mcpListed", projectId: "p1" });

    await verb("mcpSetEnabled", { projectId: "p1", server: "acme", enabled: true });
    expect(runs.map((r) => toggles(r).length)).toEqual([2, 0, 0]);
    expect(fake.mcp.disabled.get("/work/repo")?.size).toBe(0);
  });

  it("holds when a server that can't start fails the request to switch it on, and fails when nothing was switched", async () => {
    fake.mcp.connectFails.add("broken");
    await verb("mcpSetEnabled", { projectId: "p1", server: "broken", enabled: false });
    const list = await verb<McpList>("mcpSetEnabled", {
      projectId: "p1",
      server: "broken",
      enabled: true,
    });
    expect(list.servers.find((s) => s.name === "broken")?.status).toBe("failed");
    fake.mcp.refuseToggle = true;
    await expect(
      verb("mcpSetEnabled", { projectId: "p1", server: "acme", enabled: false }),
    ).rejects.toThrow(/couldn't switch "acme" off/);
  });

  it("runs two switches on a folder one after the other", async () => {
    fake.mcp.pendingCalls = 30;
    const first = verb("mcpSetEnabled", { projectId: "p1", server: "acme", enabled: false });
    const second = verb("mcpSetEnabled", { projectId: "p1", server: "remote", enabled: false });
    await settle();
    await settle();
    expect(probes()).toHaveLength(1);
    await Promise.all([first, second]);
    expect(probes()).toHaveLength(2);
    expect(probes()[0].closed).toBe(true);
  });

  it("refuses a server Claude Code doesn't list, dev-hub's own included, and agents", async () => {
    await expect(
      verb("mcpSetEnabled", { projectId: "p1", server: "nope", enabled: false }),
    ).rejects.toThrow(/no MCP server named "nope"/);
    await expect(
      verb("mcpSetEnabled", { projectId: "p1", server: "devhub", enabled: false }),
    ).rejects.toThrow(/no MCP server/);
    const set = feature.verbs.find((v) => v.name === "sessions.mcpSetEnabled")!;
    expect(set.risk).toBe("approve");
    expect(set.agents).toBe(false);
    expect(feature.verbs.find((v) => v.name === "sessions.mcpReconnect")?.agents).toBe(false);
  });
});

describe("sessions.mcpReconnect", () => {
  it("reconnects the server in the project's live sessions and reads the list afresh", async () => {
    await started();
    await started("p2");
    await servers();
    expect(probes()).toHaveLength(1);
    const runs = fake.runs.filter((r) => r.sent.length > 0);
    await verb<McpList>("mcpReconnect", { projectId: "p1", server: "broken" });
    const reconnects = (r: FakeRun) => r.controls.filter((c) => c.name === "reconnectMcpServer");
    expect(reconnects(runs[0])).toEqual([{ name: "reconnectMcpServer", arg: "broken" }]);
    expect(reconnects(runs[1])).toEqual([]);
    expect(probes()).toHaveLength(2);
  });

  it("with no project reaches every project's sessions on the folder, and none on another folder", async () => {
    await verb("addProvider", { name: "Work", directory: "/home/u/.claude-work" });
    const work = (
      await verb<{ providers: { id: string; name: string }[] }>("providers", {})
    ).providers.find((p) => p.name === "Work")!.id;
    await started();
    await started("p2");
    await verb("setDefaultProvider", { id: work });
    await started();
    const runs = fake.runs.filter((r) => r.sent.length > 0);
    expect(runs).toHaveLength(3);
    await verb("mcpReconnect", { providerId: "own", server: "broken" });
    const hits = (r: FakeRun) => r.controls.filter((c) => c.name === "reconnectMcpServer").length;
    expect(runs.map(hits)).toEqual([1, 1, 0]);
  });

  it("drops the cached lists of other places on the folder when it reconnects with no project", async () => {
    await servers();
    await verb("mcpReconnect", { server: "broken" });
    const before = probes().length;
    await servers();
    expect(probes()).toHaveLength(before + 1);
  });

  it("goes on when a session refuses (a disabled server) and never touches dev-hub's own", async () => {
    await started();
    await verb("mcpSetEnabled", { projectId: "p1", server: "acme", enabled: false });
    await expect(verb("mcpReconnect", { projectId: "p1", server: "acme" })).resolves.toBeDefined();
    expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(/didn't reach session/));
    await expect(verb("mcpReconnect", { server: "devhub" })).rejects.toThrow(/own server/);
  });

  it("logs nothing of a config when a session's reconnect fails", async () => {
    await started();
    fake.mcp.refuseReconnect = `failed with ${TOKEN}`;
    await verb("mcpReconnect", { projectId: "p1", server: "acme" });
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain(TOKEN);
    expect(console.warn).toHaveBeenCalled();
  });
});

describe("signing in to a server", () => {
  const AUTH_URL = "http://127.0.0.1:9/acme-sign-in";
  const signIn = (server = "remote") =>
    verb<{ flowId: string; authUrl: string | null; done: boolean }>("mcpSignIn", {
      projectId: "p1",
      server,
    });
  const row = async (name = "remote") => (await servers()).servers?.find((s) => s.name === name);
  const flowRuns = () =>
    probes().filter((r) => r.controls.some((c) => c.name === "mcpAuthenticate"));
  const flowOf = async () => (await row())?.flow;
  const wait = (check: () => Promise<boolean> | boolean, timeout = 1500) =>
    vi.waitFor(async () => expect(await check()).toBe(true), { timeout });

  beforeEach(async () => {
    await servers();
  });

  it("opens a flow that ends when the server connects, reconnects live sessions, and keeps the address to itself", async () => {
    await started();
    const live = fake.runs.find((r) => r.sent.length > 0)!;
    fake.mcp.auth.set("remote", false);
    live.mcpAuth.set("remote", false);
    expect((await servers()).signInAvailable).toBe(true);
    const out = await signIn();
    expect(out).toEqual({ flowId: expect.any(String), authUrl: AUTH_URL, done: false });
    expect((await flowOf())?.state).toBe("waiting");
    expect(flowRuns()[0].closed).toBe(false);

    fake.mcp.completeSignIn("remote");
    await wait(async () => (await flowOf())?.state === "done");
    expect((await row())?.status).toBe("connected");
    expect(flowRuns()[0].closed).toBe(true);
    expect(live.controls).toContainEqual({ name: "reconnectMcpServer", arg: "remote" });
    expect(JSON.stringify([events, vi.mocked(console.warn).mock.calls])).not.toContain(
      "acme-sign-in",
    );
  });

  it("is done at once when Claude Code needs nothing from the person", async () => {
    fake.mcp.authNeedsNoAction = true;
    expect(await signIn()).toEqual({ flowId: expect.any(String), authUrl: null, done: true });
    expect((await flowOf())?.state).toBe("done");
  });

  it("expires after its time and closes the probe", async () => {
    await signIn();
    await wait(async () => (await flowOf())?.state === "expired");
    expect((await flowOf())?.reason).toMatch(/in time/);
    expect(flowRuns()[0].closed).toBe(true);
  });

  it("replaces the flow before it for the same server", async () => {
    const first = await signIn();
    const second = await signIn();
    expect(flowRuns()).toHaveLength(2);
    // Far sooner than the flow would expire: only the abort can have closed it.
    await wait(() => flowRuns()[0].closed, 150);
    expect(flowRuns()[1].closed).toBe(false);
    expect((await flowOf())?.id).toBe(second.flowId);
    // The first one's id is spent: cancelling it touches nothing.
    await verb("mcpSignInCancel", { flowId: first.flowId });
    expect((await flowOf())?.state).toBe("waiting");
  });

  it("is given up by cancel", async () => {
    const { flowId } = await signIn();
    await verb("mcpSignInCancel", { flowId });
    await wait(() => flowRuns()[0].closed, 150);
    expect(await flowOf()).toBeNull();
  });

  it("takes a pasted address, and says nothing of it when it fails", async () => {
    const { flowId } = await signIn();
    const pasted = "http://localhost:9/callback?code=never-shown";
    fake.mcp.submitFails = true;
    const failure = await verb("mcpSignInCallback", { flowId, url: pasted }).catch(
      (e: Error) => e.message,
    );
    expect(failure).toMatch(/didn't accept/);
    expect(JSON.stringify([failure, vi.mocked(console.warn).mock.calls])).not.toContain(
      "never-shown",
    );
    fake.mcp.submitFails = false;
    await verb("mcpSignInCallback", { flowId, url: pasted });
    expect(flowRuns()[0].controls).toContainEqual({
      name: "mcpSubmitOAuthCallbackUrl",
      arg: ["remote", pasted],
    });
    await wait(async () => (await row())?.status === "connected");
    const err = await verb("mcpSignInCallback", { flowId: "gone", url: pasted }).catch(
      (e: Error) => e.message,
    );
    expect(err).toMatch(/no sign-in is waiting/);
    expect(JSON.stringify([events, err])).not.toContain("never-shown");
    const callback = feature.verbs.find((v) => v.name === "sessions.mcpSignInCallback")!;
    expect(callback.secret).toEqual(["url"]);
  });

  it("signs out: the saved sign-in is cleared and the list shows it", async () => {
    fake.mcp.auth.set("remote", true);
    expect(
      (await verb<McpList>("mcpSignOut", { projectId: "p1", server: "remote" })).servers.find(
        (s) => s.name === "remote",
      )?.status,
    ).toBe("needs-auth");
    expect(probes().some((r) => r.controls.some((c) => c.name === "mcpClearAuth"))).toBe(true);
  });

  it("refuses a stdio server, a claude.ai connector, an unknown one, and agents", async () => {
    fake.mcp.servers = [
      ...SERVERS,
      {
        name: "hosted",
        source: "claudeai",
        scope: "claudeai",
        status: "needs-auth",
        config: { type: "claudeai-proxy", url: "https://example.com/x", id: "c1" },
      },
    ];
    await expect(signIn("acme")).rejects.toThrow(/only a remote/);
    await expect(signIn("hosted")).rejects.toThrow(/claude\.ai/);
    await expect(signIn("nope")).rejects.toThrow(/no MCP server/);
    await expect(verb("mcpSignOut", { projectId: "p1", server: "acme" })).rejects.toThrow(/remote/);
    for (const name of ["SignIn", "SignInCallback", "SignInCancel", "SignOut"]) {
      expect(feature.verbs.find((v) => v.name === `sessions.mcp${name}`)).toMatchObject({
        risk: "write",
        agents: false,
      });
    }
    expect(flowRuns().every((r) => r.closed)).toBe(true);
  });

  it("says it can't sign in when this Claude Code lacks the methods", async () => {
    fake.mcp.noAuthMethods = true;
    expect((await servers({ projectId: "p1", refresh: true })).signInAvailable).toBe(false);
    await expect(signIn()).rejects.toThrow(/can't sign in/);
  });

  it("stays open past a check's usual wait and is done when the server connects later", async () => {
    await signIn();
    await new Promise((r) => setTimeout(r, 300));
    expect(flowRuns()[0].closed).toBe(false);
    fake.mcp.completeSignIn("remote");
    await wait(async () => (await flowOf())?.state === "done");
  });

  it("tells the browser it waits, then that it is done, in the row", async () => {
    await signIn();
    const states = () =>
      events
        .filter((e) => e.type === "sessions.mcpListed")
        .map((e) => (e.list as McpList).servers.find((s) => s.name === "remote")?.flow?.state);
    expect(states()).toContain("waiting");
    fake.mcp.completeSignIn("remote");
    await wait(() => states().includes("done"));
  });

  it("reconnects only the sessions that still see the server down", async () => {
    await started();
    const live = fake.runs.find((r) => r.sent.length > 0)!;
    fake.mcp.auth.set("remote", false);
    live.mcpAuth.set("remote", true);
    await signIn();
    fake.mcp.completeSignIn("remote");
    await wait(async () => (await flowOf())?.state === "done");
    expect(live.controls.some((c) => c.name === "reconnectMcpServer")).toBe(false);
  });

  it("never hands out an address a browser shouldn't be sent to", async () => {
    fake.mcp.authUrl = "javascript:alert(1)";
    expect(await signIn()).toEqual({ flowId: expect.any(String), authUrl: null, done: false });
    expect((await flowOf())?.state).toBe("failed");
    expect((await flowOf())?.reason).toMatch(/won't open/);
    await wait(() => flowRuns()[0].closed, 150);
    expect(safeAuthUrl("https://x.example/a")).toBeTruthy();
    expect(safeAuthUrl("http://localhost:5/a")).toBeTruthy();
    expect(safeAuthUrl("http://[::1]:5/a")).toBeTruthy();
    expect(safeAuthUrl("http://evil.example/a")).toBeNull();
    expect(safeAuthUrl("file:///etc/passwd")).toBeNull();
  });

  it("ends failed when the server can't be reached after the sign-in, or when Claude Code stops answering", async () => {
    await signIn();
    fake.mcp.servers = fake.mcp.servers.map((s) =>
      s.name === "remote" ? { ...s, status: "failed", error: "refused" } : s,
    );
    await wait(async () => (await flowOf())?.state === "failed");
    expect((await flowOf())?.reason).toMatch(/couldn't be reached/);
    fake.mcp.servers = SERVERS;
    await signIn();
    fake.mcp.breakStatus = "status exploded";
    await wait(async () => (await flowOf())?.state === "failed");
    expect((await flowOf())?.reason).toMatch(/stopped before/);
  });

  it("says nothing of Claude Code's own words before the answer", async () => {
    fake.mcp.breakStatus = `status exploded ${TOKEN}`;
    const err = await signIn().catch((e: Error) => e.message);
    expect(err).toMatch(/couldn't start the sign-in/);
    expect(err).not.toContain(TOKEN);
  });

  it("refuses a server that is signed in already", async () => {
    fake.mcp.auth.set("remote", true);
    await expect(signIn()).rejects.toThrow(/doesn't need a sign-in/);
  });

  it("sign-out ends a flow still waiting for that server", async () => {
    await signIn();
    await verb("mcpSignOut", { projectId: "p1", server: "remote" });
    await wait(() => flowRuns()[0].closed, 150);
    expect(await flowOf()).toBeNull();
  });

  it("keeps the list after a sign-in from overwriting a switch made meanwhile", async () => {
    await signIn();
    fake.mcp.completeSignIn("remote");
    await verb("mcpSetEnabled", { projectId: "p1", server: "acme", enabled: false });
    await wait(async () => (await flowOf())?.state === "done");
    const out = await servers();
    expect(out.servers?.find((s) => s.name === "acme")?.status).toBe("disabled");
    expect(out.servers?.find((s) => s.name === "remote")?.status).toBe("connected");
  });

  it("clears a flow that ended on the next read", async () => {
    fake.mcp.authUrl = "javascript:alert(1)";
    await signIn();
    expect((await flowOf())?.state).toBe("failed");
    await servers({ projectId: "p1", refresh: true });
    expect(await flowOf()).toBeNull();
  });

  it("closes an open flow when sessions stop", async () => {
    await signIn();
    await feature.stop?.("shutdown");
    expect(flowRuns()[0].closed).toBe(true);
  });
});

describe("adding and removing a server", () => {
  const add = (input: Record<string, unknown>) =>
    verb<McpList>("mcpAdd", { projectId: "p1", scope: "local", name: "acme-new", ...input });
  const STDIO = { command: "node", args: ["server.js"], env: { KEY: TOKEN } };

  it.each([
    ["stdio", STDIO],
    ["http", { type: "http", url: "https://mcp.example.com/x?k=1", headers: { A: TOKEN } }],
    ["sse", { type: "sse", url: "http://127.0.0.1:9/sse" }],
  ])("adds a %s server with the JSON on standard input only", async (_t, config) => {
    await add({ config: JSON.stringify(config) });
    const [run] = commands;
    expect(run.args).toEqual(["mcp", "add-json", "-s", "local", "acme-new", "-"]);
    expect(JSON.parse(run.stdin!)).toEqual(config);
    expect(run.command).toBe("/bin/claude");
    expect(run.cwd).toBe("/work/repo");
    expect(JSON.stringify(run.args)).not.toContain(TOKEN);
    expect(JSON.stringify(events)).not.toContain(TOKEN);
  });

  it("refuses a config, a name, a scope or a missing project that isn't right, running nothing", async () => {
    const bad = [
      { config: "{nope" },
      { config: JSON.stringify({ command: "x", extra: 1 }) },
      { config: JSON.stringify({ type: "http", url: "ftp://x.example" }) },
      { config: JSON.stringify(STDIO), name: "-rf" },
      { config: JSON.stringify(STDIO), name: "a b" },
      { config: JSON.stringify(STDIO), scope: "plugin" },
    ];
    for (const input of bad) await expect(add(input)).rejects.toThrow();
    for (const scope of ["local", "project"]) {
      await expect(
        add({ config: JSON.stringify(STDIO), scope, projectId: undefined }),
      ).rejects.toThrow(/name one/);
    }
    expect(commands).toHaveLength(0);
    // A parse error would quote the config; the message is fixed.
    const err = await add({ config: `{"command": "${TOKEN}"` }).catch((e: Error) => e.message);
    expect(err).not.toContain(TOKEN);
  });

  it("adds to the user scope with no project, in the empty folder", async () => {
    await verb("mcpAdd", { scope: "user", name: "acme-new", config: JSON.stringify(STDIO) });
    expect(commands[0].cwd).toBe(probeDir);
    expect(commands[0].args.slice(0, 4)).toEqual(["mcp", "add-json", "-s", "user"]);
  });

  it("answers a failure with a fixed message, never the CLI's own words", async () => {
    commandCode = 1;
    const err = await add({ config: JSON.stringify(STDIO) }).catch((e: Error) => e.message);
    expect(err).toBe(
      "Claude Code didn't add acme-new: a server of that name may already be in that scope",
    );
    expect(JSON.stringify([err, vi.mocked(console.warn).mock.calls])).not.toContain(TOKEN);
  });

  it("removes through claude mcp remove, and refuses what Claude Code doesn't keep here", async () => {
    await servers();
    await verb("mcpRemove", { projectId: "p1", scope: "user", name: "acme" });
    expect(commands[0].args).toEqual(["mcp", "remove", "-s", "user", "acme"]);
    expect(commands[0].stdin).toBeUndefined();
    // "broken" is a plugin's: not removable from any scope, and "plugin" is no scope.
    await servers({ projectId: "p1", refresh: true });
    await expect(
      verb("mcpRemove", { projectId: "p1", scope: "user", name: "broken" }),
    ).rejects.toThrow(/comes from plugin/);
    await expect(
      verb("mcpRemove", { projectId: "p1", scope: "plugin", name: "broken" }),
    ).rejects.toThrow();
    expect(commands).toHaveLength(1);
  });

  it("reads the other cached places of the folder again and tells the browser each", async () => {
    await servers();
    await servers({});
    const before = probes().length;
    events.length = 0;
    await add({ config: JSON.stringify(STDIO) });
    const waitFor = (check: () => boolean) =>
      vi.waitFor(() => expect(check()).toBe(true), { timeout: 1500 });
    await waitFor(() => probes().length === before + 2);
    await waitFor(() =>
      events.some((e) => e.type === "sessions.mcpListed" && e.projectId === null),
    );
    expect(events.at(-1)).toMatchObject({ type: "sessions.mcpListed" });
    // The user-wide list is the fresh one: no probe is needed to read it.
    await servers({});
    expect(probes()).toHaveLength(before + 2);
  });

  it("runs with the provider's folder and values, not dev-hub's environment", async () => {
    vi.stubEnv("DEV_HUB_SECRETISH", "leak");
    await verb("addProvider", {
      name: "Work",
      directory: "/home/u/.claude-work",
      env: { ACME_MODE: "work" },
    });
    const work = (
      await verb<{ providers: { id: string; name: string }[] }>("providers", {})
    ).providers.find((p) => p.name === "Work")!.id;
    await add({ providerId: work, config: JSON.stringify(STDIO) });
    const env = cutEnv(commands[0].env);
    expect(env.CLAUDE_CONFIG_DIR).toBe("/home/u/.claude-work");
    expect(env.ACME_MODE).toBe("work");
    expect(env).not.toHaveProperty("DEV_HUB_SECRETISH");
    vi.unstubAllEnvs();
  });

  it("writes where dev-hub reads, also when dev-hub itself runs with a config folder", async () => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", "/home/u/.claude-own");
    try {
      await add({ config: JSON.stringify(STDIO) });
      expect(cutEnv(commands[0].env).CLAUDE_CONFIG_DIR).toBe("/home/u/.claude-own");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("leaves dev-hub's own server alone", async () => {
    await expect(add({ name: "devhub", config: JSON.stringify(STDIO) })).rejects.toThrow(
      /own server isn't managed here/,
    );
    await expect(
      verb("mcpRemove", { projectId: "p1", scope: "local", name: "devhub" }),
    ).rejects.toThrow(/own server isn't managed here/);
    expect(commands).toHaveLength(0);
  });

  it("says a fixed sentence when the command breaks, and runs nothing while closing", async () => {
    commandThrows = `spawn failed ${TOKEN}`;
    const err = await add({ config: JSON.stringify(STDIO) }).catch((e: Error) => e.message);
    expect(err).toMatch(/didn't add acme-new/);
    expect(err).not.toContain(TOKEN);
    commandThrows = null;
    const stopping = feature.stop?.("shutdown");
    await expect(add({ config: JSON.stringify(STDIO) })).rejects.toThrow(/stopping/);
    await stopping;
    expect(commands).toHaveLength(1);
  });

  it("checks the scope of a removal in its turn, after the change before it", async () => {
    await servers({ projectId: "p1", refresh: true });
    // The change ahead of it replaces the list: the check reads what is cached then.
    const first = add({ config: JSON.stringify(STDIO) });
    fake.mcp.servers = [...SERVERS, { name: "acme-new", status: "connected", scope: "user" }];
    const second = verb("mcpRemove", { projectId: "p1", scope: "local", name: "acme-new" });
    await first;
    await expect(second).rejects.toThrow(/comes from user, not from local/);
    expect(commands).toHaveLength(1);
  });

  it("a probe still running when a change is made cannot keep its older list", async () => {
    fake.mcp.hang = true;
    const slow = servers({ projectId: "p1", refresh: true });
    await settle();
    fake.mcp.hang = false;
    await add({ config: JSON.stringify(STDIO) });
    fake.mcp.servers = SERVERS.filter((s) => s.name !== "acme");
    await servers({ projectId: "p1", refresh: true });
    await slow.catch(() => undefined);
    const after = await servers();
    expect(after.servers?.some((s) => s.name === "acme")).toBe(false);
  });

  it("is the user's alone and its config is a secret", () => {
    const byName = (n: string) => feature.verbs.find((v) => v.name === `sessions.${n}`)!;
    expect(byName("mcpAdd")).toMatchObject({ risk: "approve", agents: false, secret: ["config"] });
    expect(byName("mcpRemove")).toMatchObject({ risk: "approve", agents: false });
  });
});
