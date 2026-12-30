// The composer's verbs at the verb seam: model and effort, interrupt, sending
// mid-turn, images, and the commands catalog.

import { existsSync, mkdtempSync, readdirSync, readFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  migrate,
  openDatabase,
  checkFiles,
  createFileStore,
  VerbFailure,
  type Files,
  type DatabaseSync,
  type HubEvent,
  type VerbContext,
} from "@dev-hub/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { ChatItem, SessionSummary } from "./chat.ts";
import { createFakeQuery, fakeCatalog, sdk, type FakeRun } from "./fake-sdk.ts";
import type { HostOptions } from "./host.ts";
import { copyFiles } from "./attachments.ts";
import { createSessionsFeature } from "./manifest.ts";

const PROJECT = { id: "p1", name: "repo", path: "/work/repo", addedAt: "2026-01-01T00:00:00Z" };
// A 1×1 PNG.
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

let db: DatabaseSync;
let events: HubEvent[];
let fake: ReturnType<typeof createFakeQuery>;
let feature: ReturnType<typeof createSessionsFeature>;
let ctx: VerbContext;
let attachmentsDir: string;
let files: Files;
let filesRoot: string;
/** The names in an owner's folder of copies; none when it has none. */
const listed = (owner: string) => {
  const dir = join(filesRoot, "_copies/sessions", owner);
  return existsSync(dir) ? readdirSync(dir).sort() : [];
};

function boot(options: Partial<HostOptions> = {}) {
  // Each run's initialize answers at once, so the catalog reads don't wait on a test.
  fake = createFakeQuery(undefined, { apiKeySource: "none", apiProvider: "firstParty" });
  feature = createSessionsFeature({
    query: fake.query,
    claudePath: () => "/bin/claude",
    attachmentsDir,
    ...options,
  });
  ctx = {
    db,
    emit: (e) => events.push(e),
    call: async () => ({ projects: [PROJECT] }),
    files,
  };
}

beforeEach(() => {
  // The defaults under test, whatever the shell running the tests sets.
  vi.stubEnv("DEV_HUB_MODEL", "");
  vi.stubEnv("DEV_HUB_PERMISSION_MODE", "");
  db = openDatabase(":memory:");
  migrate(db, [createSessionsFeature()]);
  events = [];
  attachmentsDir = join(mkdtempSync(join(tmpdir(), "dev-hub-attachments-")), "attachments");
  filesRoot = mkdtempSync(join(tmpdir(), "dev-hub-files-"));
  files = createFileStore({ root: filesRoot, db }).of("sessions");
  boot();
});

afterEach(() => vi.unstubAllEnvs());

async function verb<T = Record<string, unknown>>(name: string, input: unknown): Promise<T> {
  const v = feature.verbs.find((x) => x.name === `sessions.${name}`)!;
  return v.output.parse(await v.run(v.input.parse(input), ctx)) as T;
}

const start = async (extra: Record<string, unknown> = {}) =>
  (await verb<{ session: SessionSummary }>("start", { projectId: "p1", prompt: "Hi", ...extra }))
    .session;
const transcript = async (id: string) =>
  await verb<{ session: SessionSummary; items: ChatItem[] }>("transcript", { id });
const lastRun = (): FakeRun => fake.runs.at(-1)!;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
async function push(...messages: Parameters<FakeRun["push"]>[0][]) {
  for (const m of messages) lastRun().push(m);
  await settle();
}

describe("model and effort", () => {
  it("starts a session with the picked model and effort and keeps them", async () => {
    const session = await start({ model: "haiku", effort: "low" });
    expect(session).toMatchObject({ model: "haiku", effort: "low" });
    expect(lastRun().options).toMatchObject({ model: "haiku", effort: "low" });
    expect((await transcript(session.id)).session).toMatchObject({ model: "haiku", effort: "low" });
  });

  it("leaves both unset by default, so the user's Claude Code defaults apply", async () => {
    const session = await start();
    expect(session).toMatchObject({ model: null, effort: null });
    expect(lastRun().options.model).toBeUndefined();
    expect(lastRun().options.effort).toBeUndefined();
  });

  it("records DEV_HUB_MODEL as the model of new sessions", async () => {
    boot({ model: "haiku" });
    expect((await start()).model).toBe("haiku");
  });

  it("switches a live session from its next turn on", async () => {
    const session = await start();
    await push(sdk.init("c1"));
    const { session: after } = await verb<{ session: SessionSummary }>("configure", {
      id: session.id,
      model: "sonnet",
      effort: "high",
    });
    expect(after).toMatchObject({ model: "sonnet", effort: "high" });
    expect(lastRun().controls).toEqual([
      { name: "setModel", arg: "sonnet" },
      { name: "applyFlagSettings", arg: { effortLevel: "high" } },
    ]);
    expect(events.at(-1)).toEqual({ type: "sessions.upserted", session: after });
  });

  it("goes back to the defaults with null", async () => {
    const session = await start({ model: "haiku", effort: "low" });
    await verb("configure", { id: session.id, model: null, effort: null });
    expect(lastRun().controls).toEqual([
      { name: "setModel", arg: undefined },
      { name: "applyFlagSettings", arg: { effortLevel: null } },
    ]);
    expect((await transcript(session.id)).session).toMatchObject({ model: null, effort: null });
  });

  it("changes only the fields given", async () => {
    const session = await start({ model: "haiku", effort: "low" });
    await verb("configure", { id: session.id, effort: "max" });
    expect(lastRun().controls).toEqual([
      { name: "applyFlagSettings", arg: { effortLevel: "max" } },
    ]);
    expect((await transcript(session.id)).session).toMatchObject({ model: "haiku", effort: "max" });
  });

  it("applies to a stopped session when it resumes", async () => {
    const session = await start();
    await push(sdk.init("c1"), sdk.result());
    await verb("stop", { id: session.id });
    await verb("configure", { id: session.id, model: "sonnet", effort: "medium" });
    await verb("send", { id: session.id, text: "Go on" });
    expect(fake.runs).toHaveLength(2);
    expect(lastRun().options).toMatchObject({ resume: "c1", model: "sonnet", effort: "medium" });
  });

  it("offers and takes the xhigh effort", async () => {
    const { models } = await verb<{ models: { value: string; efforts: string[] }[] }>("commands", {
      projectId: "p1",
    });
    expect(models[0]!.efforts).toContain("xhigh");
    const session = await start({ effort: "xhigh" });
    expect(lastRun().options.effort).toBe("xhigh");
    expect((await transcript(session.id)).session.effort).toBe("xhigh");
  });

  it("keeps the model the CLI took when it then refuses the effort", async () => {
    const session = await start({ model: "haiku", effort: "low" });
    await push(sdk.init("c1"));
    lastRun().refuse.add("applyFlagSettings");
    await expect(
      verb("configure", { id: session.id, model: "sonnet", effort: "high" }),
    ).rejects.toThrow(/refused/);
    expect((await transcript(session.id)).session).toMatchObject({
      model: "sonnet",
      effort: "low",
    });
  });

  it("refuses a subagent that runs inside its parent", async () => {
    const session = await start();
    await push(
      sdk.init("c1"),
      sdk.assistant("m1", [sdk.toolUse("t1", "Agent", { description: "Look", prompt: "Look" })]),
    );
    const sub = (await verb<{ sessions: SessionSummary[] }>("list", {})).sessions.find(
      (s) => s.parentId === session.id,
    )!;
    await expect(verb("configure", { id: sub.id, model: "haiku" })).rejects.toThrow(
      /runs inside its parent/,
    );
  });
});

describe("sessions.interrupt", () => {
  it("ends the turn but keeps the session live for the next message", async () => {
    const session = await start();
    await push(sdk.init("c1"), sdk.streamStart("m1"), sdk.blockStart(0, "text"));
    await push(sdk.delta(0, "Half a sen"));
    await verb("interrupt", { id: session.id });
    expect(lastRun().controls).toEqual([{ name: "interrupt" }]);
    expect(lastRun().closed).toBe(false);
    await push(sdk.result("r1", true));
    const { session: after, items } = await transcript(session.id);
    expect(after.status).toBe("idle");
    // The streamed text is final as it stands.
    expect(items.find((i) => i.kind === "assistant")).toMatchObject({
      text: "Half a sen",
      streaming: false,
    });
    // The turn ends with the notice, not with a failed result.
    expect(items.map((i) => i.kind)).toEqual(["user", "assistant", "system"]);
    expect(items.at(-1)).toMatchObject({ text: "Interrupted." });
    await verb("send", { id: session.id, text: "Do this instead" });
    expect(fake.runs).toHaveLength(1);
  });

  it("denies an unanswered permission request", async () => {
    const session = await start();
    await push(sdk.init("c1"));
    const decision = lastRun().ask("Bash", { command: "rm -rf build" });
    await settle();
    await verb("interrupt", { id: session.id });
    expect(await decision).toMatchObject({ behavior: "deny" });
  });

  it("treats a query that ends right after the interrupt as idle, not failed", async () => {
    const session = await start();
    await push(sdk.init("c1"));
    await verb("interrupt", { id: session.id });
    lastRun().fail(new Error("aborted"));
    await settle();
    const { session: after, items } = await transcript(session.id);
    expect(after.status).toBe("idle");
    expect(items.some((i) => i.kind === "system" && i.text === "aborted")).toBe(false);
  });

  it("keeps the result of a message queued before the interrupt, and a later crash fails", async () => {
    const session = await start();
    await push(sdk.init("c1"), sdk.assistant("m1", [sdk.toolUse("t1", "Bash", {})]));
    await verb("send", { id: session.id, text: "Also this" });
    await verb("interrupt", { id: session.id });
    // The interrupted turn's result, then the queued message's turn.
    await push(sdk.result("r1", true));
    await push(sdk.assistant("m2", [sdk.text("Done")]), sdk.result("r2"));
    const { items } = await transcript(session.id);
    expect(items.filter((i) => i.kind === "result")).toHaveLength(1);
    lastRun().fail(new Error("claude crashed"));
    await settle();
    expect((await transcript(session.id)).session.status).toBe("error");
  });

  it("does nothing when no turn is running", async () => {
    const session = await start();
    await push(sdk.init("c1"), sdk.result());
    await verb("interrupt", { id: session.id });
    expect(lastRun().controls).toEqual([]);
  });
});

describe("sending while Claude works", () => {
  it("hands the message to the running turn at once, without a new query", async () => {
    const session = await start();
    await push(sdk.init("c1"), sdk.assistant("m1", [sdk.toolUse("t1", "Bash", {})]));
    await verb("send", { id: session.id, text: "Also check the tests" });
    await settle();
    expect(fake.runs).toHaveLength(1);
    const sent = lastRun().sent.at(-1)!;
    expect(sent.message.content).toBe("Also check the tests");
    // Claude Code's default: read in this turn once the running tools finish.
    expect(sent.priority).toBeUndefined();
    expect((await transcript(session.id)).session.status).toBe("running");
  });
});

describe("images", () => {
  const png = { name: "shot.png", mediaType: "image/png", data: PNG };

  it("sends images as content blocks and records them on the user item", async () => {
    const session = await start();
    await push(sdk.init("c1"), sdk.result());
    await verb("send", { id: session.id, text: "What is this?", attachments: [png] });
    await settle();
    const content = lastRun().sent.at(-1)!.message.content;
    expect(content).toEqual([
      { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } },
      { type: "text", text: "What is this?" },
    ]);
    const user = (await transcript(session.id)).items.at(-1)!;
    expect(user).toMatchObject({ kind: "user", text: "What is this?" });
    const [attachment] = (user as Extract<ChatItem, { kind: "user" }>).attachments;
    expect(attachment).toMatchObject({ name: "shot.png", mediaType: "image/png" });
    expect(readdirSync(attachmentsDir)).toEqual([`${attachment!.id}.png`]);

    const shown = await verb<{ dataUrl: string }>("attachment", { id: attachment!.id });
    expect(shown).toEqual({ mediaType: "image/png", dataUrl: `data:image/png;base64,${PNG}` });
  });

  it("sends an image without text", async () => {
    const session = await start();
    await push(sdk.init("c1"), sdk.result());
    await verb("send", { id: session.id, text: "", attachments: [png] });
    await settle();
    expect(lastRun().sent.at(-1)!.message.content).toHaveLength(1);
  });

  it("takes the media type from the bytes", async () => {
    const session = await start();
    await push(sdk.init("c1"), sdk.result());
    await verb("send", {
      id: session.id,
      text: "x",
      attachments: [{ ...png, mediaType: "image/jpeg" }],
    });
    const user = (await transcript(session.id)).items.at(-1) as Extract<ChatItem, { kind: "user" }>;
    expect(user.attachments[0]!.mediaType).toBe("image/png");
  });

  it("rejects what isn't an image, an empty message and too many images", async () => {
    const session = await start();
    const notImage = { ...png, data: Buffer.from("hello").toString("base64") };
    await expect(
      verb("send", { id: session.id, text: "x", attachments: [notImage] }),
    ).rejects.toBeInstanceOf(VerbFailure);
    await expect(verb("send", { id: session.id, text: "  " })).rejects.toThrow(/write a message/);
    await expect(
      verb("send", { id: session.id, text: "x", attachments: Array(11).fill(png) }),
    ).rejects.toThrow();
  });

  it("checks the images before starting the session", async () => {
    const notImage = { ...png, data: Buffer.from("hello").toString("base64") };
    await expect(start({ attachments: [notImage] })).rejects.toBeInstanceOf(VerbFailure);
    expect(fake.runs).toHaveLength(0);
    expect((await verb<{ sessions: SessionSummary[] }>("list", {})).sessions).toEqual([]);
  });

  it("keeps a forked subagent's seed when an image is refused", async () => {
    const session = await start();
    await push(
      sdk.init("c1"),
      sdk.assistant("m1", [sdk.toolUse("t1", "Agent", { description: "Look", prompt: "Look" })]),
      sdk.toolResult("t1", "found it"),
      sdk.result(),
    );
    const sub = (await verb<{ sessions: SessionSummary[] }>("list", {})).sessions.find(
      (s) => s.parentId === session.id,
    )!;
    expect(sub.continuation).toBe("fork");
    const notImage = { ...png, data: Buffer.from("hello").toString("base64") };
    await expect(
      verb("send", { id: sub.id, text: "x", attachments: [notImage] }),
    ).rejects.toBeInstanceOf(VerbFailure);
    await verb("send", { id: sub.id, text: "Go on" });
    await settle();
    const first = lastRun().sent[0]!.message.content as string;
    expect(first).toContain("<subagent-transcript>");
    expect(first).toMatch(/Go on$/);
  });

  it("deletes a removed session's images", async () => {
    const session = await start({ attachments: [png] });
    expect(readdirSync(attachmentsDir)).toHaveLength(1);
    await verb("remove", { id: session.id });
    expect(readdirSync(attachmentsDir)).toEqual([]);
  });

  it("starts a session with images", async () => {
    await start({ attachments: [png] });
    await settle();
    expect(lastRun().sent[0]!.message.content).toHaveLength(2);
  });

  it("refuses an unknown or malformed attachment id", async () => {
    await expect(verb("attachment", { id: "../../etc/passwd" })).rejects.toThrow(/no attachment/);
    expect(existsSync(attachmentsDir)).toBe(false);
  });
});

describe("files", () => {
  const b64 = (text: string) => Buffer.from(text).toString("base64");
  const notes = { name: "notes.md", data: b64("# Acme notes") };
  const user = async (id: string) =>
    (await transcript(id)).items.findLast((i) => i.kind === "user") as Extract<
      ChatItem,
      { kind: "user" }
    >;

  it("copies a file to the session's folder and sends its path, not its content", async () => {
    const session = await start();
    await push(sdk.init("c1"), sdk.result());
    await verb("send", { id: session.id, text: "Read this", files: [notes] });
    await settle();
    const path = join(files.copies.folder(session.id), "notes.md");
    expect(readFileSync(path, "utf8")).toBe("# Acme notes");
    const prompt = lastRun().sent.at(-1)!.message.content as string;
    expect(prompt).toMatch(/^Read this\n\nAttached files .*\n- .*notes\.md \(12 B\)$/);
    expect(prompt).toContain(path);
    expect(prompt).not.toContain("Acme notes");
    const item = await user(session.id);
    expect(item.text).toBe("Read this");
    expect(item.files).toEqual([{ name: "notes.md", path, size: 12 }]);
    // Its launch let Claude read that folder without asking.
    expect(lastRun().options.additionalDirectories).toEqual([files.copies.folder(session.id)]);
  });

  it("sends files alone, keeps both copies of one name, and starts with files", async () => {
    const session = await start({ files: [notes] });
    await push(sdk.init("c1"), sdk.result());
    expect(lastRun().sent[0]!.message.content).toContain("notes.md");
    await verb("send", { id: session.id, text: "", files: [notes] });
    expect((await user(session.id)).files!.map((f) => f.name)).toEqual(["notes-2.md"]);
    await expect(start({ prompt: undefined, files: [notes] })).rejects.toThrow();
  });

  it("refuses an empty file, one over 10 MB and 25 MB together, and changes nothing", async () => {
    const session = await start();
    await push(sdk.init("c1"), sdk.result());
    const sent = lastRun().sent.length;
    const big = (mb: number) => ({
      name: "big.bin",
      data: Buffer.alloc(mb * 1024 * 1024).toString("base64"),
    });
    await expect(
      verb("send", { id: session.id, text: "x", files: [{ name: "e.txt", data: "" }] }),
    ).rejects.toThrow(/"e.txt" is empty/);
    const overTen = {
      name: "big.bin",
      data: Buffer.alloc(10 * 1024 * 1024 + 1).toString("base64"),
    };
    await expect(verb("send", { id: session.id, text: "x", files: [overTen] })).rejects.toThrow(
      /"big.bin" is larger than 10 MB/,
    );
    await expect(
      verb("send", { id: session.id, text: "x", files: [big(9), big(9), big(9)] }),
    ).rejects.toThrow(/25 MB together/);
    expect(listed(session.id)).toEqual([]);
    expect(lastRun().sent).toHaveLength(sent);
    await expect(start({ files: [{ name: "e.txt", data: "" }] })).rejects.toThrow(/empty/);
    expect((await verb<{ sessions: SessionSummary[] }>("list", {})).sessions).toHaveLength(1);
  });

  it("copies a forked subagent's file to its folder, readable with its parents', and removes both", async () => {
    const session = await start();
    await push(
      sdk.init("c1"),
      sdk.assistant("m1", [sdk.toolUse("t1", "Agent", { description: "Look", prompt: "Look" })]),
      sdk.toolResult("t1", "found it"),
      sdk.result(),
    );
    const sub = (await verb<{ sessions: SessionSummary[] }>("list", {})).sessions.find(
      (s) => s.parentId === session.id,
    )!;
    expect(sub.continuation).toBe("fork");
    await verb("send", { id: sub.id, text: "And this", files: [notes] });
    expect(listed(sub.id)).toEqual(["notes.md"]);
    expect(lastRun().options.additionalDirectories).toEqual([
      files.copies.folder(sub.id),
      files.copies.folder(session.id),
    ]);
    await verb("remove", { id: session.id });
    expect(listed(sub.id)).toEqual([]);
  });

  it("refuses files for a subagent that resumes in place, copying nothing", async () => {
    const session = await start();
    await push(
      sdk.init("c1"),
      sdk.assistant("m1", [sdk.toolUse("t1", "Agent", { description: "Find" })]),
      sdk.userText("Find it", "t1"),
      sdk.assistant("m2", [sdk.text("Found")], { parent: "t1", agentId: "agent-1" }),
    );
    const sub = (await verb<{ sessions: SessionSummary[] }>("list", {})).sessions.find(
      (s) => s.parentId === session.id,
    )!;
    expect(sub.continuation).toBe("resume");
    await expect(verb("send", { id: sub.id, text: "x", files: [notes] })).rejects.toThrow(
      /can't be passed on to a subagent/,
    );
    expect(listed(sub.id)).toEqual([]);
    expect(listed(session.id)).toEqual([]);
  });

  it("takes back the copies already made when a write fails", async () => {
    let puts = 0;
    const failing: Files["copies"] = {
      ...files.copies,
      put: async (owner, name, bytes, options) => {
        if (++puts === 2) throw new Error("disk full");
        return files.copies.put(owner, name, bytes, options);
      },
    };
    const checked = checkFiles([notes, { name: "b.md", data: b64("b") }]);
    await expect(copyFiles(failing, "s1", checked)).rejects.toThrow("disk full");
    expect(listed("s1")).toEqual([]);
  });

  it("sweeps copies older than 30 days when the feature starts", async () => {
    const old = await files.copies.put("s1", "old.md", Buffer.from("o"), { maxBytes: 10 });
    const longAgo = new Date(Date.now() - 31 * 86_400_000);
    utimesSync(old.path, longAgo, longAgo);
    await feature.start!(ctx);
    await vi.waitFor(() => expect(listed("s1")).toEqual([]));
  });

  it("deletes a removed session's files", async () => {
    const session = await start({ files: [notes] });
    expect(listed(session.id)).toHaveLength(1);
    await verb("remove", { id: session.id });
    expect(listed(session.id)).toEqual([]);
  });
});

describe("sessions.commands", () => {
  it("probes the project once, without a prompt or hooks, and caches the answer", async () => {
    const catalog = await verb<{
      commands: { name: string }[];
      models: { value: string; efforts: string[] }[];
    }>("commands", { projectId: "p1" });
    expect(catalog.commands.map((c) => c.name)).toEqual(["review", "deploy"]);
    expect(catalog.commands[1]).toMatchObject({ argumentHint: "<env>", builtin: false });
    expect(catalog.models).toEqual([
      expect.objectContaining({
        value: "sonnet",
        efforts: ["low", "medium", "high", "xhigh", "max"],
      }),
      expect.objectContaining({ value: "haiku", efforts: [] }),
    ]);
    const probe = lastRun();
    // Minimal: no MCP servers or tools start for it.
    expect(probe.options).toMatchObject({
      cwd: "/work/repo",
      settingSources: ["user", "project", "local"],
      settings: { disableAllHooks: true },
      settingsDelivery: "argv",
      persistSession: false,
      strictMcpConfig: true,
      mcpServers: {},
      tools: [],
    });
    expect(probe.closed).toBe(true);
    expect(probe.sent).toEqual([]);

    await verb("commands", { projectId: "p1" });
    expect(fake.runs).toHaveLength(1);
    await verb("commands", { projectId: "p1", refresh: true });
    expect(fake.runs).toHaveLength(2);
  });

  type Skills = { commands: { name: string; builtin: boolean; skill: boolean }[] };
  const skillOf = (catalog: Skills) =>
    Object.fromEntries(catalog.commands.map((c) => [c.name, c.skill]));

  it("marks the skills, which Claude loads by name anywhere in a message", async () => {
    // Claude Code's own skills (e.g. /simplify) are skills too; /review here isn't one.
    fake.settings.skills = ["deploy"];
    expect(skillOf(await verb<Skills>("commands", { projectId: "p1" }))).toEqual({
      review: false,
      deploy: true,
    });
    fake.settings.skills = ["review", "deploy"];
    expect(skillOf(await verb<Skills>("commands", { projectId: "p1", refresh: true }))).toEqual({
      review: true,
      deploy: true,
    });
    expect(lastRun().controls).toContainEqual({ name: "reloadSkills" });
  });

  it("takes a live session's skills from the probe, without reloading its skills", async () => {
    fake.settings.skills = ["review"];
    await start();
    const live = lastRun();
    expect(skillOf(await verb<Skills>("commands", { projectId: "p1" }))).toEqual({
      review: true,
      deploy: false,
    });
    expect(live.controls).not.toContainEqual({ name: "reloadSkills" });
  });

  it("counts every command not Claude Code's own as a skill when it can't list skills", async () => {
    fake.settings.skills = null;
    expect(skillOf(await verb<Skills>("commands", { projectId: "p1" }))).toEqual({
      review: false,
      deploy: true,
    });
  });

  it("notes the account the probe reports", async () => {
    boot();
    fake = createFakeQuery(undefined, {
      email: "dev@example.com",
      subscriptionType: "max",
      apiProvider: "firstParty",
    });
    feature = createSessionsFeature({
      query: fake.query,
      claudePath: () => "/bin/claude",
      attachmentsDir,
    });
    await verb("commands", { projectId: "p1" });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "sessions.account",
        state: expect.objectContaining({ signedIn: true }),
      }),
    );
  });

  it("is ended by stopAll while it waits", async () => {
    fake = createFakeQuery();
    feature = createSessionsFeature({
      query: fake.query,
      claudePath: () => "/bin/claude",
      attachmentsDir,
    });
    const pending = verb("commands", { projectId: "p1" }).catch((e: unknown) => e);
    await settle();
    const probe = lastRun();
    await feature.stop?.("shutdown");
    expect(probe.closed).toBe(true);
    expect(await pending).toBeInstanceOf(VerbFailure);
  });

  it("reads commands and models from a live session, and Claude Code's defaults from one probe", async () => {
    await start();
    lastRun().applied = { model: "claude-haiku-5-5", effort: "low" };
    const { defaults } = await verb<Defaults>("commands", { projectId: "p1" });
    // A live session's own may differ (/model, /effort in its chat): the probe's stand.
    expect(defaults).toEqual({ model: "claude-sonnet-5-5", effort: "high" });
    expect(fake.runs).toHaveLength(2);
    await verb("commands", { projectId: "p1" });
    expect(fake.runs).toHaveLength(2);
    await verb("commands", { projectId: "p1", refresh: true });
    expect(fake.runs).toHaveLength(3);
  });

  describe("once the user's claude was updated", () => {
    type Models = { models: { resolvedModel: string | null }[] };
    let version: string | null;
    const models = async () =>
      (await verb<Models>("commands", { projectId: "p1" })).models.map((m) => m.resolvedModel);
    /** What `claude update` does: another version, whose new processes list other models. */
    const update = () => {
      version = "2.1.357";
      fake.settings.version = version;
      fake.settings.models = [{ ...fakeCatalog.models[0]!, resolvedModel: "claude-sonnet-5-6" }];
    };
    beforeEach(() => {
      version = "2.1.351";
      boot({ claudeVersion: async () => version });
      fake.settings.version = version;
    });

    it("lists the new models without a refresh, and probes once per version", async () => {
      expect(await models()).toEqual(["claude-sonnet-5-5", null]);
      update();
      expect(await models()).toEqual(["claude-sonnet-5-6"]);
      expect(await models()).toEqual(["claude-sonnet-5-6"]);
      expect(fake.runs).toHaveLength(2);
      // A version that can't be read says nothing: the list stays.
      version = null;
      await models();
      expect(fake.runs).toHaveLength(2);
    });

    it("lists them beside a session still running on the old version", async () => {
      await start();
      update();
      expect(await models()).toEqual(["claude-sonnet-5-6"]);
    });

    it("moves a running session to the new version when a model is chosen in it", async () => {
      const session = await start();
      await push(sdk.init("c1"), sdk.result());
      const old = lastRun();
      update();
      await verb("configure", { id: session.id, effort: "low" });
      await verb("send", { id: session.id, text: "Same process" });
      await push(sdk.init("c1"), sdk.result("r2"));
      expect(fake.runs).toHaveLength(1);

      await verb("configure", { id: session.id, model: "sonnet" });
      await verb("send", { id: session.id, text: "New process" });
      await settle();
      expect(old.closed).toBe(true);
      expect(lastRun().options).toMatchObject({ resume: "c1", model: "sonnet" });
      const { items } = await verb<{ items: { kind: string; text?: string }[] }>("transcript", {
        id: session.id,
      });
      expect(items.filter((i) => i.kind === "system").map((i) => i.text)).toContainEqual(
        expect.stringContaining("claude 2.1.357"),
      );
    });

    it("does so for the same model chosen again, and for one the old version refuses", async () => {
      for (const model of ["sonnet", "claude-sonnet-5-6"]) {
        boot({ claudeVersion: async () => version });
        version = fake.settings.version = "2.1.351";
        const session = await start({ model: "sonnet" });
        await push(sdk.init("c1"), sdk.result());
        lastRun().refuse.add("setModel");
        update();
        await verb("configure", { id: session.id, model });
        await verb("send", { id: session.id, text: "Go on" });
        await settle();
        expect(fake.runs).toHaveLength(2);
        expect(lastRun().options.model).toBe(model);
      }
    });

    it("probes once for calls at the same time beside a live session", async () => {
      await start();
      await Promise.all([models(), models()]);
      expect(fake.runs).toHaveLength(2);
    });
  });

  type Defaults = { defaults: { model: string | null; effort: string | null } };

  it("reports the model and effort Claude Code applies when a session sets none", async () => {
    const catalog = await verb<Defaults & { models: { resolvedModel: string | null }[] }>(
      "commands",
      { projectId: "p1" },
    );
    expect(catalog.defaults).toEqual({ model: "claude-sonnet-5-5", effort: "high" });
    expect(catalog.models.map((m) => m.resolvedModel)).toEqual(["claude-sonnet-5-5", null]);
  });

  it("reports DEV_HUB_MODEL as the default model, without another model's effort", async () => {
    boot({ model: "haiku" });
    const { defaults } = await verb<Defaults>("commands", { projectId: "p1" });
    expect(defaults).toEqual({ model: "haiku", effort: null });
  });

  it("reports no defaults rather than guessing when Claude Code doesn't say", async () => {
    fake.settings.applied = { model: null, effort: "bogus" };
    const { defaults } = await verb<Defaults>("commands", { projectId: "p1" });
    expect(defaults).toEqual({ model: null, effort: null });
  });
});

describe("sessions.applied", () => {
  const applied = async (id: string) =>
    (
      await verb<{ applied: { model: string | null; effort: string | null } | null }>("applied", {
        id,
      })
    ).applied;

  it("says what a live session's next turn runs on, its own /model included", async () => {
    const session = await start();
    await push(sdk.init("c1"));
    expect(await applied(session.id)).toEqual({ model: "claude-sonnet-5-5", effort: "high" });
    lastRun().applied = { model: "claude-haiku-5-5", effort: null };
    expect(await applied(session.id)).toEqual({ model: "claude-haiku-5-5", effort: null });
  });

  it("is null when the session isn't running or Claude Code doesn't say", async () => {
    const session = await start();
    lastRun().refuse.add("getSettings");
    expect(await applied(session.id)).toBeNull();
    await verb("stop", { id: session.id });
    expect(await applied(session.id)).toBeNull();
  });
});
