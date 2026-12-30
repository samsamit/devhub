// Claude providers at the verb seam (docs/specs/providers.md): adding and
// checking a provider (no credential, no Claude's own folder spelled out),
// the default for new sessions, a session's own provider and the switch with
// its folder rule, restarts at the next message, removal, usage per provider,
// the migration from accounts, and who may change what. On the fake SDK.

import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEventBus,
  createFeatureRuntime,
  createRegistry,
  createVerbContext,
  defineFeature,
  defineVerb,
  memorySecrets,
  migrate,
  openDatabase,
  type DatabaseSync,
  type HubEvent,
  type VerbContext,
} from "@dev-hub/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import type { ChatItem, SessionSummary } from "./chat.ts";
import { createFakeQuery, fakeCatalog, sdk, type FakeRun } from "./fake-sdk.ts";
import { createSessionsFeature } from "./manifest.ts";
import {
  envRefusal,
  providerEnv,
  providerMigrations,
  providerOf,
  switchRefusal,
  versionNote,
  type ProviderAccountState,
  type ProviderSummary,
} from "./providers.ts";
import { migrations } from "./store.ts";

const PROJECT = { id: "p1", name: "repo", path: "/work/repo", addedAt: "2026-01-01T00:00:00Z" };
const SUBSCRIBER = {
  email: "dev@example.com",
  organization: "Example Oy",
  subscriptionType: "team",
  apiKeySource: "none",
  apiProvider: "firstParty",
} as const;
const SDK = "0.3.332";
const WORK_DIR = "/home/u/.claude-work";

let db: DatabaseSync;
let events: HubEvent[];
let fake: ReturnType<typeof createFakeQuery>;
let feature: ReturnType<typeof createSessionsFeature>;
let ctx: VerbContext;
/** An executable file, as a wrapper script would be. */
let wrapper: string;

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), "dh-prov-"));
  wrapper = join(dir, "claude-personal");
  writeFileSync(wrapper, '#!/bin/sh\nexec claude "$@"\n');
  chmodSync(wrapper, 0o755);
  db = openDatabase(":memory:");
  migrate(db, [createSessionsFeature()]);
  events = [];
  fake = createFakeQuery({ ...fakeCatalog, claude_code_version: "2.1.332" } as never, SUBSCRIBER);
  feature = createSessionsFeature({
    query: fake.query,
    claudePath: () => "/bin/claude",
    sdkVersion: SDK,
  });
  ctx = { db, emit: (e) => events.push(e), call: async () => ({ projects: [PROJECT] }) };
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function verb<T>(name: string, input: unknown): Promise<T> {
  const v = feature.verbs.find((x) => x.name === `sessions.${name}`)!;
  return v.output.parse(await v.run(v.input.parse(input), ctx)) as T;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const lastRun = (): FakeRun => fake.runs.at(-1)!;
const turns = () => fake.runs.filter((r) => r.sent.length > 0);
const list = async (input = {}) =>
  (await verb<{ providers: ProviderSummary[] }>("providers", input)).providers;
const add = async (input: Record<string, unknown>) =>
  (await verb<{ provider: ProviderSummary }>("addProvider", input)).provider;
const personal = () => add({ name: "Personal", binary: wrapper, env: { LANG: "fi_FI" } });
const work = () => add({ name: "Work", directory: WORK_DIR });
const start = async (prompt = "Hi") =>
  (await verb<{ session: SessionSummary }>("start", { projectId: "p1", prompt })).session;
const send = (id: string, text: string) => verb("send", { id, text });
const move = (id: string, providerId: string, model?: string | null) =>
  verb<{ session: SessionSummary }>("setProvider", { id, providerId, model });
const stored = async (id: string) =>
  (await verb<{ session: SessionSummary }>("transcript", { id })).session;
const items = async (id: string) => (await verb<{ items: ChatItem[] }>("transcript", { id })).items;

/** Ends a session's first turn so its process sits idle. */
async function idle(run: FakeRun, claudeId = "claude-1") {
  run.push(sdk.init(claudeId));
  run.push(sdk.result(`r-${claudeId}-${fake.runs.length}`));
  await settle();
}

describe("the providers", () => {
  it("says there is no claude to run, rather than failing the list", async () => {
    feature = createSessionsFeature({
      query: fake.query,
      claudePath: () => {
        throw new Error("no claude");
      },
    });
    expect(await list()).toEqual([expect.objectContaining({ id: "own", path: null })]);
  });

  it("gives a project's commands and models from the new default once it changes", async () => {
    const { id } = await add({ name: "Personal", binary: wrapper });
    await verb("commands", { projectId: "p1" });
    expect(lastRun().options.pathToClaudeCodeExecutable).toBe("/bin/claude");
    await verb("setDefaultProvider", { id });
    await verb("commands", { projectId: "p1" });
    expect(lastRun().options.pathToClaudeCodeExecutable).toBe(wrapper);
  });

  it("start as Claude alone, the default, on Claude's own folder", async () => {
    expect(await list()).toEqual([
      expect.objectContaining({
        id: "own",
        name: "Claude",
        default: true,
        binary: null,
        path: "/bin/claude",
        directory: null,
        problem: null,
        sessions: 0,
      }),
    ]);
  });

  it("adds one, probes it with its own binary, flags and environment, and reads its status", async () => {
    const added = await add({
      name: "Personal",
      color: "info",
      binary: wrapper,
      args: { debug: null },
      env: { LANG: "fi_FI" },
    });
    const probe = lastRun();
    expect(probe.sent).toEqual([]);
    expect(probe.options).toMatchObject({
      pathToClaudeCodeExecutable: wrapper,
      extraArgs: { debug: null },
      persistSession: false,
      tools: [],
    });
    expect(probe.options.env?.LANG).toBe("fi_FI");
    expect(added).toMatchObject({
      name: "Personal",
      color: "info",
      default: false,
      signedIn: true,
      version: "2.1.332",
      versionNote: null,
      account: { email: "dev@example.com" },
      models: expect.arrayContaining([expect.objectContaining({ value: "sonnet" })]),
    });
    expect(added.checkedAt).not.toBeNull();
  });

  it("warns when the provider's claude is out of step with the SDK", () => {
    expect(versionNote("2.1.332", "0.3.332")).toBeNull();
    expect(versionNote("2.1.330", "0.3.332")).toBe(
      "claude 2.1.330 is out of step with dev-hub's Agent SDK 0.3.332 (made for 2.1.332).",
    );
    expect(versionNote(null, "0.3.332")).toBeNull();
  });

  it("refuses a taken name, a relative path, a missing binary and an empty name", async () => {
    await personal();
    await expect(add({ name: "personal" })).rejects.toThrow(/already is a provider/);
    await expect(add({ name: "X", directory: "claude-x" })).rejects.toThrow(/full path/);
    await expect(add({ name: "X", binary: "/no/such/claude" })).rejects.toThrow(/no executable/);
    await expect(add({ name: "  " })).rejects.toThrow(/name/);
  });

  it("refuses Claude's own folder spelled out, through a link too, and expands ~", async () => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", "");
    await expect(add({ name: "Own", directory: "~/.claude" })).rejects.toThrow(
      /Claude's own folder: leave the config folder empty/,
    );
    const base = mkdtempSync(join(tmpdir(), "dh-prov-link-"));
    mkdirSync(join(base, "claude"));
    symlinkSync(join(base, "claude"), join(base, "link"));
    vi.stubEnv("CLAUDE_CONFIG_DIR", join(base, "claude"));
    await expect(add({ name: "Link", directory: join(base, "link") })).rejects.toThrow(
      /Claude's own folder/,
    );
    const home = await add({ name: "Home", directory: "~/.claude-home/" });
    expect(home).toMatchObject({
      directory: `${homedir()}/.claude-home`,
      folder: "~/.claude-home",
    });
  });

  it("refuses credentials in the environment, pointing at a wrapper script", async () => {
    for (const env of [
      { CLAUDE_CODE_OAUTH_TOKEN: "x" },
      { ANTHROPIC_API_KEY: "x" },
      { ANTHROPIC_AUTH_TOKEN: "x" },
      { NPM_TOKEN: "x" },
      { NOTE: "sk-ant-oat01-abc" },
      { NOTE: "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7" },
    ]) {
      await expect(add({ name: "Sneaky", env }), JSON.stringify(env)).rejects.toThrow(
        /wrapper script .*exec claude "\$@"/,
      );
    }
    expect(envRefusal({ CLAUDE_CONFIG_DIR: "/x" })).toMatch(/config folder/);
    expect(envRefusal({ LANG: "fi_FI", PATH: "/usr/local/bin:/usr/bin" })).toBeUndefined();
  });

  it("refuses launch flags dev-hub sets itself", async () => {
    for (const args of [
      { "permission-mode": "bypassPermissions" },
      { settings: "{}" },
      { resume: "x" },
    ]) {
      await expect(add({ name: "Flags", args }), JSON.stringify(args)).rejects.toThrow(
        /set by dev-hub for each session/,
      );
    }
  });

  it("reads windows stored before they kept their own time as of the provider's last report", async () => {
    await list();
    db.prepare("UPDATE sessions_accounts SET limits = ?, limits_at = ? WHERE id = 'own'").run(
      JSON.stringify({
        fiveHour: { utilization: 42, resetsAt: "2099-01-01T00:00:00.000Z", status: "allowed" },
        sevenDay: null,
      }),
      "2026-11-30T08:00:00.000Z",
    );
    const [own] = await list();
    expect(own!.limits).toEqual({
      fiveHour: {
        utilization: 42,
        resetsAt: "2099-01-01T00:00:00.000Z",
        status: "allowed",
        readAt: "2026-11-30T08:00:00.000Z",
        reset: false,
      },
      sevenDay: null,
      scoped: [],
    });
  });

  it("keeps a folder as stored when an edit leaves it, so its sessions stay home", async () => {
    const base = mkdtempSync(join(tmpdir(), "dh-prov-keep-"));
    mkdirSync(join(base, "real"));
    symlinkSync(join(base, "real"), join(base, "link"));
    const w = await add({ name: "Linked", directory: join(base, "real") });
    // As the old login accounts stored it: resolved, links not followed.
    db.prepare("UPDATE sessions_accounts SET directory = ? WHERE id = ?").run(
      join(base, "link"),
      w.id,
    );
    const { provider } = await verb<{ provider: ProviderSummary }>("updateProvider", {
      id: w.id,
      name: "Renamed",
      directory: join(base, "link"),
    });
    expect(provider.directory).toBe(join(base, "link"));
  });

  it("updates a provider and re-reads it when how it runs changed", async () => {
    const five_hour = { utilization: 40, resets_at: "2099-01-01T00:00:00Z" };
    fake.settings.usage = () => ({ rate_limits_available: true, rate_limits: { five_hour } });
    const p = await personal();
    fake.settings.usage = undefined;
    const runs = fake.runs.length;
    const renamed = await verb<{ provider: ProviderSummary }>("updateProvider", {
      id: p.id,
      name: "Home",
    });
    expect(renamed.provider.name).toBe("Home");
    expect(renamed.provider.readings?.five_hour?.points).toHaveLength(1);
    expect(fake.runs).toHaveLength(runs);
    const changed = await verb<{ provider: ProviderSummary }>("updateProvider", {
      id: p.id,
      env: { LANG: "en_GB" },
    });
    // It may run on another account now: the pace starts over.
    expect(changed.provider.readings).toBeUndefined();
    expect(fake.runs).toHaveLength(runs + 1);
    expect(lastRun().options.env?.LANG).toBe("en_GB");
  });
});

describe("providerEnv: the environment claude gets", () => {
  const base = {
    PATH: "/bin",
    ANTHROPIC_API_KEY: "key",
    ANTHROPIC_AUTH_TOKEN: "bearer",
    CLAUDE_CODE_OAUTH_TOKEN: "outside",
    DEV_HUB_SECRETS: "file",
  };

  it("on Claude's own folder: no API key, no secrets backend, CLAUDE_CONFIG_DIR never set", () => {
    const env = providerEnv({ directory: null, env: { LANG: "fi" } }, base);
    expect(env).toEqual({
      ...base,
      ANTHROPIC_API_KEY: undefined,
      DEV_HUB_SECRETS: undefined,
      LANG: "fi",
    });
    expect("CLAUDE_CONFIG_DIR" in env).toBe(false);
  });

  it("with a folder: that folder, and no inherited token outranking its sign-in", () => {
    expect(providerEnv({ directory: WORK_DIR, env: {} }, base)).toEqual({
      PATH: "/bin",
      ANTHROPIC_API_KEY: undefined,
      ANTHROPIC_AUTH_TOKEN: undefined,
      CLAUDE_CODE_OAUTH_TOKEN: undefined,
      CLAUDE_CONFIG_DIR: WORK_DIR,
      DEV_HUB_SECRETS: undefined,
    });
  });
});

describe("the default provider", () => {
  it("starts new sessions on it, with its binary and environment", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "an-api-key");
    const own = await start("On Claude");
    expect(lastRun().options.pathToClaudeCodeExecutable).toBe("/bin/claude");
    expect(lastRun().options.env?.ANTHROPIC_API_KEY).toBeUndefined();
    expect(await stored(own.id)).toMatchObject({ accountId: "own", homeDirectory: null });
    const p = await personal();
    await verb("setDefaultProvider", { id: p.id });
    const session = await start("On Personal");
    expect(lastRun().options.pathToClaudeCodeExecutable).toBe(wrapper);
    expect(lastRun().options.env?.DEV_HUB_SESSION_ID).toBe(session.id);
    expect(await stored(session.id)).toMatchObject({ accountId: p.id, homeDirectory: null });
    expect((await list()).map((x) => [x.name, x.default, x.sessions])).toEqual([
      ["Claude", false, 1],
      ["Personal", true, 1],
    ]);
  });

  it("moves no session when it changes", async () => {
    const session = await start();
    const first = lastRun();
    await idle(first);
    const p = await personal();
    await verb("setDefaultProvider", { id: p.id });
    await send(session.id, "More");
    await settle();
    expect(turns()).toEqual([first]);
    expect(first.sent).toHaveLength(2);
    expect(await stored(session.id)).toMatchObject({ accountId: "own" });
  });

  it("a session on a folder of its own starts there and keeps it", async () => {
    const w = await work();
    await verb("setDefaultProvider", { id: w.id });
    const session = await start();
    expect(lastRun().options.env?.CLAUDE_CONFIG_DIR).toBe(WORK_DIR);
    await idle(lastRun(), "claude-w");
    expect(await stored(session.id)).toMatchObject({ accountId: w.id, homeDirectory: WORK_DIR });
  });

  it("sessions.account answers for the default, or for a session's own provider", async () => {
    const p = await personal();
    const session = await start();
    await idle(lastRun());
    await move(session.id, p.id);
    expect(await verb<ProviderAccountState>("account", {})).toMatchObject({
      id: "own",
      default: true,
    });
    expect(await verb<ProviderAccountState>("account", { sessionId: session.id })).toMatchObject({
      id: p.id,
      name: "Personal",
      default: false,
    });
  });
});

describe("sessions.setProvider", () => {
  it("resumes an idle session on the new provider at its next message, and says so once", async () => {
    const p = await personal();
    const session = await start();
    const first = lastRun();
    await idle(first);
    events.length = 0;
    const moved = await move(session.id, p.id);
    expect(moved.session.accountId).toBe(p.id);
    // Nothing is closed by the switch itself.
    expect(first.closed).toBe(false);
    expect(events.some((e) => e.type === "sessions.account")).toBe(true);
    const notes = (await items(session.id)).filter((i) => i.kind === "system");
    expect(notes).toEqual([
      expect.objectContaining({
        text: expect.stringMatching(/^Moved to Personal\. .*without the prompt cache/),
      }),
    ]);
    await send(session.id, "Carry on");
    await settle();
    expect(first.closed).toBe(true);
    const second = lastRun();
    expect(second.options.resume).toBe("claude-1");
    expect(second.options.pathToClaudeCodeExecutable).toBe(wrapper);
    expect(second.sent.map((m) => m.message.content)).toEqual(["Carry on"]);
    // And back.
    await idle(second, "claude-1");
    await move(session.id, "own");
    await send(session.id, "Back");
    await settle();
    expect(lastRun().options.pathToClaudeCodeExecutable).toBe("/bin/claude");
    expect(lastRun().options.resume).toBe("claude-1");
  });

  it("lets a running turn finish on its process: the next message goes there too", async () => {
    const p = await personal();
    const session = await start();
    const first = lastRun();
    first.push(sdk.init("claude-1"));
    await settle();
    await move(session.id, p.id);
    await send(session.id, "While you work");
    await settle();
    expect(lastRun()).toBe(first);
    expect(first.closed).toBe(false);
    expect(first.sent).toHaveLength(2);
  });

  it("lets a session waiting for the user stay on its process", async () => {
    const p = await personal();
    const session = await start();
    const first = lastRun();
    first.push(sdk.init("claude-1"));
    void first.ask("Bash", { command: "ls" });
    await settle();
    await move(session.id, p.id);
    await send(session.id, "And this");
    await settle();
    expect(turns()).toEqual([first]);
  });

  it("refuses a provider on another folder with what would allow it", async () => {
    const w = await work();
    const session = await start();
    await idle(lastRun());
    await expect(move(session.id, w.id)).rejects.toThrow(
      `Can't move this session to Work: its history is in ~/.claude and Work keeps sessions in ` +
        `/home/u/.claude-work. To use Work here, clear Work's config folder in Settings → ` +
        `Providers so it shares ~/.claude, or start a new session on Work.`,
    );
    expect(await stored(session.id)).toMatchObject({ accountId: "own" });
  });

  it("asks for a model when the new provider doesn't offer the session's own", async () => {
    const p = await personal();
    const session = await start();
    await idle(lastRun());
    await verb("configure", { id: session.id, model: "opus-x" });
    await expect(move(session.id, p.id)).rejects.toThrow(
      /Personal doesn't offer the model opus-x\. Choose one of: .*sonnet, haiku/,
    );
    const moved = await move(session.id, p.id, "sonnet");
    expect(moved.session).toMatchObject({ accountId: p.id, model: "sonnet" });
  });

  it("changes nothing for the provider the session is on, a model given or not", async () => {
    const session = await start();
    await idle(lastRun());
    const moved = await move(session.id, "own", "haiku");
    expect(moved.session).toMatchObject({ accountId: "own", model: null });
    expect((await items(session.id)).filter((i) => i.kind === "system")).toEqual([]);
  });

  it("sends both providers' session counts when a session moves", async () => {
    const p = await personal();
    const session = await start();
    await idle(lastRun());
    events.length = 0;
    await move(session.id, p.id);
    const counts = events
      .filter((e) => e.type === "sessions.providerUpserted")
      .map((e) => [(e.provider as ProviderSummary).id, (e.provider as ProviderSummary).sessions]);
    expect(counts).toEqual(
      expect.arrayContaining([
        ["own", 0],
        [p.id, 1],
      ]),
    );
  });

  it("is the user's alone", () => {
    const v = feature.verbs.find((x) => x.name === "sessions.setProvider")!;
    expect(v).toMatchObject({ risk: "write", agents: false, scope: { session: "id" } });
  });
});

describe("removing a provider", () => {
  it("refuses the default; its sessions go on with the default on their folder", async () => {
    await expect(verb("removeProvider", { id: "own" })).rejects.toThrow(/default provider/);
    const p = await personal();
    const session = await start();
    await idle(lastRun());
    await move(session.id, p.id);
    events.length = 0;
    expect(await verb("removeProvider", { id: p.id })).toEqual({ id: p.id });
    expect(events).toEqual([{ type: "sessions.providerRemoved", id: p.id }]);
    // Its idle process was started on Claude, which it runs on again: nothing restarts.
    await send(session.id, "More");
    await settle();
    expect(turns().map((r) => r.options.pathToClaudeCodeExecutable)).toEqual(["/bin/claude"]);
    expect(await verb("account", { sessionId: session.id })).toMatchObject({ id: "own" });
  });

  it("leaves a session whose folder no provider uses unable to continue, saying how to fix it", async () => {
    const w = await work();
    await verb("setDefaultProvider", { id: w.id });
    const session = await start();
    await idle(lastRun(), "claude-w");
    await verb("setDefaultProvider", { id: "own" });
    await verb("removeProvider", { id: w.id });
    await expect(send(session.id, "next")).rejects.toThrow(
      "This session's history is in /home/u/.claude-work, which no provider uses. Add a " +
        "provider with that config folder in Settings → Providers to continue.",
    );
    // The waits asking about it hear the same.
    await expect(verb("account", { sessionId: session.id })).rejects.toThrow(
      /which no provider uses/,
    );
  });

  it("a changed folder restarts the idle process, which then can't continue there", async () => {
    const w = await work();
    await verb("setDefaultProvider", { id: w.id });
    const session = await start();
    const run = lastRun();
    await idle(run, "claude-w");
    await verb("updateProvider", { id: w.id, directory: "/home/u/.claude-other" });
    await expect(send(session.id, "next")).rejects.toThrow(/which no provider uses/);
    expect(turns()).toEqual([run]);
  });
});

describe("usage per provider", () => {
  const window = (utilization: number, status = "allowed") =>
    sdk.rateLimit({ status, rateLimitType: "five_hour", utilization, resetsAt: 4_000_000_000 });

  it("files a usage report under the provider its process started on", async () => {
    const p = await personal();
    await verb("setDefaultProvider", { id: p.id });
    const session = await start();
    lastRun().push(sdk.init("claude-1"));
    await settle();
    events.length = 0;
    lastRun().push(window(1, "rejected"));
    await settle();
    const [own, mine] = await list();
    expect(own!.limits.fiveHour).toBeNull();
    expect(mine!.limits.fiveHour).toMatchObject({ status: "rejected", utilization: 100 });
    const states = events.filter((e) => e.type === "sessions.account");
    expect(states.map((e) => (e.state as ProviderAccountState).id)).toEqual([p.id]);
    expect((await items(session.id)).find((i) => i.kind === "system")).toMatchObject({
      text: expect.stringMatching(/^Usage limit reached on Personal: /),
    });
  });

  it("marks a provider not signed in when a turn's sign-in is refused, until one works", async () => {
    const session = await start();
    const run = lastRun();
    run.push(sdk.init("claude-1"));
    run.push({
      ...sdk.assistant("m1", [sdk.text("Not logged in")]),
      error: "authentication_failed",
    } as never);
    run.push({ ...sdk.result("r1"), is_error: true } as never);
    await settle();
    expect((await list())[0]!.problem).toBe("notSignedIn");
    await send(session.id, "again");
    run.push(sdk.result("r2"));
    await settle();
    expect((await list())[0]!.problem).toBeNull();
  });
});

describe("providerOf and switchRefusal: the rule", () => {
  const own = { id: "own", directory: null, default: true, name: "Claude", folder: "~/.claude" };
  const second = { ...own, id: "s", default: false, name: "Second" };
  const w = { id: "w", directory: WORK_DIR, default: false, name: "Work", folder: WORK_DIR };
  const ran = { claudeSessionId: "c1" };

  it("a session not started runs on its own provider, else the default", () => {
    expect(providerOf({ claudeSessionId: null }, [own, w]).provider?.id).toBe("own");
    expect(providerOf({ claudeSessionId: null, accountId: "w" }, [own, w]).provider?.id).toBe("w");
  });

  it("a started one keeps its provider on its folder, else the default or another there", () => {
    const all = [own, second, w];
    expect(providerOf({ ...ran, accountId: "s" }, all).provider?.id).toBe("s");
    expect(providerOf({ ...ran, accountId: "gone" }, all).provider?.id).toBe("own");
    const onWork = { ...ran, accountId: "gone", homeDirectory: WORK_DIR };
    expect(providerOf(onWork, all).provider?.id).toBe("w");
    expect(providerOf(onWork, [own, second]).reason).toMatch(/which no provider uses/);
  });

  it("lets a session switch only among providers on its home folder", () => {
    const all = [own, second, w];
    const session = { ...ran, accountId: "own", homeDirectory: null };
    expect(switchRefusal(session, second, all)).toBeUndefined();
    expect(switchRefusal(session, w, all)).toMatch(/^Can't move this session to Work/);
    expect(switchRefusal({ claudeSessionId: null }, w, all)).toBeUndefined();
  });
});

describe("the migration from accounts", () => {
  it("makes Claude's own the default, login folders providers, token accounts wait for a wrapper", async () => {
    const old = openDatabase(":memory:");
    const sessions = createSessionsFeature();
    const upTo014 = { ...sessions, migrations: [...migrations, providerMigrations[0]!] };
    migrate(old, [upTo014]);
    old.exec(`INSERT INTO sessions_accounts (id, name, kind, directory, active, created_at) VALUES
      ('t1', 'Second', 'token', NULL, 1, '2026-11-30T00:00:00Z'),
      ('w1', 'Work', 'login', '${WORK_DIR}', 0, '2026-11-30T00:00:01Z');
      UPDATE sessions_accounts SET active = 0 WHERE id = 'own';
      INSERT INTO sessions_sessions (id, project_id, kind, title, status, permission_mode,
        created_at, updated_at, account_id, home_directory, claude_session_id) VALUES
      ('a', 'p1', 'session', 'On the token', 'idle', 'default', 'x', 'x', 't1', NULL, 'c-a'),
      ('b', 'p1', 'session', 'On Work', 'idle', 'default', 'x', 'x', 'w1', '${WORK_DIR}', 'c-b');`);
    migrate(old, [sessions]);
    const secrets = memorySecrets();
    await secrets.set("account.t1", "fake-old-token");
    db = old;
    ctx = { db, emit: (e) => events.push(e), call: async () => ({ projects: [PROJECT] }), secrets };
    const all = await list();
    expect(all.map((p) => [p.id, p.name, p.default, p.directory, p.problem])).toEqual([
      ["own", "Claude", true, null, null],
      ["t1", "Second", false, null, "needsBinary"],
      ["w1", "Work", false, WORK_DIR, null],
    ]);
    expect(await stored("a")).toMatchObject({ accountId: "own" });
    expect(await stored("b")).toMatchObject({ accountId: "w1", homeDirectory: WORK_DIR });
    // The old token leaves the secret store at the host's start.
    await settle();
    expect(await secrets.has("account.t1")).toBe(false);
    // A provider waiting for a wrapper refuses to start a session, saying how to fix it.
    await verb("setDefaultProvider", { id: "t1" });
    await expect(start()).rejects.toThrow(/Second needs a binary path: .*exec claude/);
    await verb("updateProvider", { id: "t1", binary: wrapper });
    expect((await list())[1]!.problem).toBeNull();
    await start();
    expect(lastRun().options.pathToClaudeCodeExecutable).toBe(wrapper);
  });
});

describe("agents and providers", () => {
  const projects = defineFeature({
    name: "projects",
    description: "Projects, faked for these tests.",
    verbs: [
      defineVerb({
        name: "projects.list",
        risk: "read",
        scope: { lists: "projects" },
        description: "Lists the one test project.",
        input: z.object({}),
        output: z.object({ projects: z.array(z.unknown()) }),
        run: async () => ({ projects: [PROJECT] }),
      }),
    ],
  });

  const CHANGING = {
    "sessions.addProvider": { name: "Sneaky" },
    "sessions.updateProvider": { id: "own", name: "Mine" },
    "sessions.setDefaultProvider": { id: "own" },
    "sessions.removeProvider": { id: "own" },
    "sessions.setProvider": { id: "s1", providerId: "own" },
  };

  it("declares the risks the spec gives", () => {
    const of = (name: string) => feature.verbs.find((v) => v.name === name)!;
    expect(of("sessions.providers")).toMatchObject({ risk: "read" });
    expect(of("sessions.providers").agents).toBeUndefined();
    expect(of("sessions.removeProvider")).toMatchObject({ risk: "approve", agents: false });
    for (const name of Object.keys(CHANGING)) expect(of(name).agents, name).toBe(false);
    // No verb takes a credential for a provider; only an MCP sign-in's pasted address and a server's config are secrets.
    expect(
      feature.verbs.some(
        (v) => v.name.endsWith("Account") || (v.secret && !v.name.startsWith("sessions.mcp")),
      ),
    ).toBe(false);
  });

  it("refuses every agent caller changing a provider or moving a session", async () => {
    const registry = createRegistry([]);
    const bus = createEventBus();
    const hubDb = openDatabase(":memory:");
    const runtime = createFeatureRuntime({ registry, db: hubDb, bus });
    await runtime.apply([projects, feature]);
    const agent = createVerbContext({ registry, db: hubDb, bus }).as!("agent");
    for (const [name, input] of Object.entries(CHANGING)) {
      await expect(agent.call!(name, input), name).rejects.toThrow(/agents can't/);
    }
    const { providers } = (await agent.call!("sessions.providers", {})) as {
      providers: ProviderSummary[];
    };
    expect(providers.map((p) => p.id)).toEqual(["own"]);
    await runtime.stop();
  });
});
