// The start mode new sessions take (docs/specs/start-mode.md, section 1) and who
// may steer a session in auto (section 2), at the verb seam.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  migrate,
  openDatabase,
  type DatabaseSync,
  type HubEvent,
  type VerbContext,
} from "@dev-hub/core";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import type { SessionSummary } from "./chat.ts";
import { createFakeQuery, sdk } from "./fake-sdk.ts";
import { createSessionsFeature } from "./manifest.ts";

const PROJECT = { id: "p1", name: "repo", path: "/work/repo", addedAt: "2026-01-01T00:00:00Z" };

let db: DatabaseSync;
let events: HubEvent[];
let fake: ReturnType<typeof createFakeQuery>;
let feature: ReturnType<typeof createSessionsFeature>;
let ctx: VerbContext;
let configDir: string;
const savedConfigDir = process.env.CLAUDE_CONFIG_DIR;

beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), "dev-hub-start-mode-"));
  process.env.CLAUDE_CONFIG_DIR = configDir;
  db = openDatabase(":memory:");
  migrate(db, [createSessionsFeature()]);
  events = [];
  fake = createFakeQuery();
  feature = createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude" });
  ctx = { db, emit: (e) => events.push(e), call: async () => ({ projects: [PROJECT] }) };
});

afterEach(() => {
  rmSync(configDir, { recursive: true, force: true });
  if (savedConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = savedConfigDir;
});

type By = { caller?: "user" | "agent"; session?: string };
const as = (by: By = {}): VerbContext => ({
  ...ctx,
  ...(by.caller ? { caller: by.caller } : {}),
  ...(by.session ? { session: by.session } : {}),
});

async function verb<T = Record<string, unknown>>(
  name: string,
  input: unknown,
  by: By = {},
): Promise<T> {
  const v = feature.verbs.find((x) => x.name === `sessions.${name}`)!;
  return v.output.parse(await v.run(v.input.parse(input), as(by))) as T;
}

const start = async (extra: Record<string, unknown> = {}, by: By = {}) =>
  (
    await verb<{ session: SessionSummary }>(
      "start",
      { projectId: "p1", prompt: "Hi", ...extra },
      by,
    )
  ).session;
const setMode = (id: string, mode: string) => verb("setPermissionMode", { id, mode });
const send = (id: string, by: By, extra: Record<string, unknown> = {}) =>
  verb("send", { id, text: "Go on", ...extra }, by);
const stop = (id: string, by: By, extra: Record<string, unknown> = {}) =>
  verb<{ session: SessionSummary }>("stop", { id, ...extra }, by);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const idle = async () => {
  fake.runs.at(-1)!.push(sdk.init(`c${fake.runs.length}`));
  fake.runs.at(-1)!.push(sdk.result());
  await settle();
};

describe("sessions.startMode and sessions.setStartMode", () => {
  it("starts at default and keeps what the user sets, announcing it", async () => {
    expect(await verb("startMode", {})).toEqual({ mode: "default", claudeDefault: null });
    expect(await verb("setStartMode", { mode: "auto" })).toEqual({ mode: "auto" });
    expect(await verb("startMode", {})).toMatchObject({ mode: "auto" });
    expect(events.at(-1)).toEqual({ type: "sessions.startMode", mode: "auto" });
  });

  it("is the user's alone: an approve verb", () => {
    expect(feature.verbs.find((v) => v.name === "sessions.setStartMode")?.risk).toBe("approve");
  });

  it.each(["acceptEdits", "dontAsk", "bypassPermissions"])("can't name %s", async (mode) => {
    await expect(verb("setStartMode", { mode })).rejects.toThrow();
  });

  it("reports Claude Code's own default without using it", async () => {
    writeFileSync(
      join(configDir, "settings.json"),
      JSON.stringify({ permissions: { defaultMode: "acceptEdits" } }),
    );
    expect(await verb("startMode", {})).toEqual({ mode: "default", claudeDefault: "acceptEdits" });
    expect((await start()).permissionMode).toBe("default");
  });
});

describe("new sessions and the start mode", () => {
  it("starts a session without a mode in the start mode, an agent's too", async () => {
    await verb("setStartMode", { mode: "auto" });
    const mine = await start();
    expect(mine.permissionMode).toBe("auto");
    expect(fake.runs.at(-1)!.options.permissionMode).toBe("auto");
    expect((await start({}, { caller: "agent", session: "lead" })).permissionMode).toBe("auto");
  });

  it.each(["default", "plan"])("takes an explicit %s over the start mode", async (mode) => {
    await verb("setStartMode", { mode: "auto" });
    expect((await start({ permissionMode: mode })).permissionMode).toBe(mode);
  });

  it("still refuses auto named in the input", async () => {
    await verb("setStartMode", { mode: "auto" });
    await expect(start({ permissionMode: "auto" })).rejects.toThrow();
  });

  it("lets DEV_HUB_PERMISSION_MODE (the host's own mode) win over the start mode", async () => {
    feature = createSessionsFeature({
      query: fake.query,
      claudePath: () => "/bin/claude",
      permissionMode: "plan",
    });
    await verb("setStartMode", { mode: "auto" });
    expect((await start()).permissionMode).toBe("plan");
  });

  it("starts a profile session in default whatever the start mode", async () => {
    await verb("setStartMode", { mode: "auto" });
    const { session } = await verb<{ session: SessionSummary }>("startWithProfile", {
      projectId: "p1",
      profile: { appendSystemPrompt: "Lead.", scopeVerb: "lead.scope" },
    });
    expect(session.permissionMode).toBe("default");
  });
});

describe("an agent steering a session in auto", () => {
  async function started(by: By = { caller: "agent", session: "S" }) {
    await verb("setStartMode", { mode: "auto" });
    const session = await start({}, by);
    await idle();
    return session;
  }

  it("may send to and stop a session it started", async () => {
    const t = await started();
    await expect(send(t.id, { caller: "agent", session: "S" })).resolves.toBeDefined();
    expect((await stop(t.id, { caller: "agent", session: "S" })).session.status).toBe("stopped");
  });

  it("can't steer one another session started, nor without a calling session", async () => {
    const t = await started();
    await expect(send(t.id, { caller: "agent", session: "X" })).rejects.toThrow(/permission mode/);
    await expect(send(t.id, { caller: "agent" })).rejects.toThrow(/permission mode/);
    await expect(stop(t.id, { caller: "agent", session: "X" })).rejects.toThrow(/permission mode/);
  });

  it("can't steer one the user started", async () => {
    const t = await started({});
    await expect(send(t.id, { caller: "agent", session: "S" })).rejects.toThrow(/permission mode/);
  });

  it.each(["acceptEdits", "dontAsk", "bypassPermissions"])(
    "can't steer one it started once the user put it in %s",
    async (mode) => {
      const t = await started();
      await setMode(t.id, mode);
      await expect(send(t.id, { caller: "agent", session: "S" })).rejects.toThrow(
        /permission mode/,
      );
      await expect(stop(t.id, { caller: "agent", session: "S" })).rejects.toThrow(
        /permission mode/,
      );
    },
  );

  it("steers one it started that the user switched to auto", async () => {
    const t = await start({}, { caller: "agent", session: "S" });
    await idle();
    await setMode(t.id, "auto");
    await expect(send(t.id, { caller: "agent", session: "S" })).resolves.toBeDefined();
  });

  it("may stop a subagent of a session it started", async () => {
    await verb("setStartMode", { mode: "auto" });
    const t = await start({}, { caller: "agent", session: "S" });
    const run = fake.runs.at(-1)!;
    run.push(sdk.init("c1"));
    run.push(sdk.assistant("m1", [sdk.toolUse("t1", "Agent", { description: "L", prompt: "L" })]));
    run.push(sdk.assistant("m2", [sdk.text("Looking")], { parent: "t1", agentId: "agent-1" }));
    await settle();
    const sub = (await verb<{ sessions: SessionSummary[] }>("list", {})).sessions.find(
      (s) => s.parentId === t.id,
    )!;
    await expect(stop(sub.id, { caller: "agent", session: "X" })).rejects.toThrow(
      /permission mode/,
    );
    expect((await stop(sub.id, { caller: "agent", session: "S" })).session.status).toBe("stopped");
  });

  describe("a successor of the session that started it", () => {
    it("steers once recorded, and only then", async () => {
      const t = await started();
      await expect(send(t.id, { caller: "agent", session: "S2" })).rejects.toThrow(
        /permission mode/,
      );
      const s2 = await start({}, {});
      await verb("setPredecessor", { id: s2.id, predecessor: "S" });
      await expect(send(t.id, { caller: "agent", session: s2.id })).resolves.toBeDefined();
      // And the successor's successor.
      const s3 = await start({}, {});
      await verb("setPredecessor", { id: s3.id, predecessor: s2.id });
      await expect(stop(t.id, { caller: "agent", session: s3.id })).resolves.toBeDefined();
    });

    it("is recorded for a top-level session only", async () => {
      const t = await start();
      const run = fake.runs.at(-1)!;
      run.push(sdk.init("c1"));
      run.push(
        sdk.assistant("m1", [sdk.toolUse("t1", "Agent", { description: "L", prompt: "L" })]),
      );
      await settle();
      const sub = (await verb<{ sessions: SessionSummary[] }>("list", {})).sessions.find(
        (s) => s.parentId === t.id,
      )!;
      await expect(verb("setPredecessor", { id: sub.id, predecessor: "S" })).rejects.toThrow(
        /top-level/,
      );
    });

    it("is recorded by the user only, never by an agent", () => {
      const v = feature.verbs.find((x) => x.name === "sessions.setPredecessor");
      expect(v?.agents).toBe(false);
      expect(v?.risk).toBe("write");
    });

    it("refuses a session as its own predecessor, and survives a loop", async () => {
      const a = await start();
      await expect(verb("setPredecessor", { id: a.id, predecessor: a.id })).rejects.toThrow();
      const b = await start();
      await verb("setPredecessor", { id: a.id, predecessor: b.id });
      await verb("setPredecessor", { id: b.id, predecessor: a.id });
      const t = await started();
      await expect(send(t.id, { caller: "agent", session: a.id })).rejects.toThrow(
        /permission mode/,
      );
    });
  });

  describe("a steer key (a room's deliveries)", () => {
    it("lets a call with the session's key steer it in auto", async () => {
      await verb("setStartMode", { mode: "auto" });
      const t = await start({ steerKey: "k-1-0123456789abcdef" });
      await idle();
      await expect(
        send(t.id, { caller: "agent" }, { steerKey: "nope-0123456789abcdef" }),
      ).rejects.toThrow(/permission mode/);
      await expect(send(t.id, { caller: "agent" })).rejects.toThrow(/permission mode/);
      await expect(
        send(t.id, { caller: "agent" }, { steerKey: "k-1-0123456789abcdef" }),
      ).resolves.toBeDefined();
      await expect(
        stop(t.id, { caller: "agent" }, { steerKey: "k-1-0123456789abcdef" }),
      ).resolves.toBeDefined();
    });

    it("never steers a session the user put in acceptEdits", async () => {
      const t = await start({ steerKey: "k-1-0123456789abcdef" });
      await idle();
      await setMode(t.id, "acceptEdits");
      await expect(
        send(t.id, { caller: "agent" }, { steerKey: "k-1-0123456789abcdef" }),
      ).rejects.toThrow(/permission mode/);
    });

    it("is the user's to give: an agent's start with one is refused", async () => {
      await expect(
        start({ steerKey: "k-1-0123456789abcdef" }, { caller: "agent", session: "S" }),
      ).rejects.toThrow(/only the user/);
    });

    it("never shows in an output or an event", async () => {
      const t = await start({ steerKey: "secret-key-0123456789" });
      await idle();
      await setMode(t.id, "acceptEdits");
      const refused = await send(t.id, { caller: "agent" }, { steerKey: "secret-key-0123456789" })
        .then(() => "sent")
        .catch((e: unknown) => String(e));
      expect(refused).toMatch(/permission mode/);
      const outputs = [
        t,
        refused,
        await verb("list", {}),
        await verb("transcript", { id: t.id }),
        await send(t.id, {}),
      ];
      expect(JSON.stringify([outputs, events])).not.toContain("secret-key-0123456789");
    });
  });
});
