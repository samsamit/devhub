// Sessions started outside dev-hub, at the verb seam with a fake SDK.

import type { SDKSessionInfo, SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import {
  migrate,
  openDatabase,
  VerbFailure,
  type DatabaseSync,
  type HubEvent,
  type VerbContext,
} from "@dev-hub/core";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { ChatItem, ExternalSession, SessionSummary } from "./chat.ts";
import { mapMessages, userEntry, type SessionFiles } from "./external.ts";
import { createFakeQuery, sdk } from "./fake-sdk.ts";
import { createSessionsFeature } from "./manifest.ts";

const PROJECT = { id: "p1", name: "repo", path: "/work/repo", addedAt: "2026-01-01T00:00:00Z" };

const info = (sessionId: string, lastModified: number, extra: Partial<SDKSessionInfo> = {}) =>
  ({ sessionId, summary: `Summary ${sessionId}`, lastModified, ...extra }) as SDKSessionInfo;

const message = (
  type: SessionMessage["type"],
  uuid: string,
  content: unknown,
  extra: Record<string, unknown> = {},
): SessionMessage =>
  ({
    type,
    uuid,
    session_id: "ext-1",
    message:
      type === "assistant"
        ? { id: `msg-${uuid}`, role: "assistant", content }
        : { role: "user", content },
    parent_tool_use_id: null,
    parent_agent_id: null,
    ...extra,
  }) as SessionMessage;

const history: SessionMessage[] = [
  message("user", "u1", "Fix the parser", { timestamp: "2026-11-19T10:00:00.000Z" }),
  message("assistant", "a1", [
    { type: "thinking", thinking: "Look at parser.ts" },
    { type: "text", text: "Reading it." },
    { type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: "parser.ts" } },
  ]),
  message("user", "u2", [{ type: "tool_result", tool_use_id: "toolu_1", content: "code" }]),
  message("assistant", "a2", [{ type: "text", text: "Fixed." }]),
];

let db: DatabaseSync;
let events: HubEvent[];
let fake: ReturnType<typeof createFakeQuery>;
let files: { [K in keyof SessionFiles]: ReturnType<typeof vi.fn> };
let feature: ReturnType<typeof createSessionsFeature>;
let ctx: VerbContext;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db, [createSessionsFeature()]);
  events = [];
  fake = createFakeQuery();
  files = {
    listSessions: vi.fn(async () => [info("old", 1000), info("new", 3000), info("mid", 2000)]),
    getSessionInfo: vi.fn(async (id: string) =>
      ["old", "mid", "new"].includes(id) ? info(id, 2000, { gitBranch: "main" }) : undefined,
    ),
    getSessionMessages: vi.fn(async () => history),
    forkSession: vi.fn(async () => ({ sessionId: "fork-1" })),
  };
  feature = createSessionsFeature({
    query: fake.query,
    claudePath: () => "/bin/claude",
    files: files as unknown as SessionFiles,
  });
  ctx = { db, emit: (e) => events.push(e), call: async () => ({ projects: [PROJECT] }) };
});

async function verb<T = Record<string, unknown>>(name: string, input: unknown): Promise<T> {
  const v = feature.verbs.find((x) => x.name === `sessions.${name}`)!;
  return v.output.parse(await v.run(v.input.parse(input), ctx)) as T;
}

const external = async (input: Record<string, unknown> = {}) =>
  (await verb<{ sessions: ExternalSession[] }>("external", { projectId: "p1", ...input })).sessions;

describe("sessions.external", () => {
  it("lists the folder's sessions newest first, leaving out the ones dev-hub runs", async () => {
    const started = (
      await verb<{ session: SessionSummary }>("start", { projectId: "p1", prompt: "Hi" })
    ).session;
    fake.runs.at(-1)!.push(sdk.init("mid"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(started.id).toBeTruthy();

    const sessions = await external({ refresh: true });
    expect(files.listSessions).toHaveBeenCalledWith({ dir: "/work/repo", includeWorktrees: false });
    expect(sessions.map((s) => s.claudeSessionId)).toEqual(["new", "old"]);
    expect(sessions[0]).toEqual({
      claudeSessionId: "new",
      projectId: "p1",
      title: "Summary new",
      updatedAt: new Date(3000).toISOString(),
      gitBranch: null,
    });
    expect(await external({ limit: 1 })).toHaveLength(1);
  });

  it("reads Claude Code's list once within a few seconds", async () => {
    await external();
    await external();
    expect(files.listSessions).toHaveBeenCalledTimes(1);
    await external({ refresh: true });
    expect(files.listSessions).toHaveBeenCalledTimes(2);
  });
});

describe("mapping an outside transcript", () => {
  it("shows prompts, thinking, text and tool calls with their results", () => {
    const items = mapMessages(history, "2026-11-19T11:00:00.000Z");
    expect(items.map((i) => i.kind)).toEqual([
      "user",
      "thinking",
      "assistant",
      "tool",
      "assistant",
    ]);
    expect(items[0]).toMatchObject({ text: "Fix the parser", at: "2026-11-19T10:00:00.000Z" });
    expect(items[1]).toMatchObject({ text: "Look at parser.ts", at: "2026-11-19T11:00:00.000Z" });
    expect(items[3]).toMatchObject({
      name: "Read",
      status: "done",
      result: "code",
      subsessionId: null,
    });
  });

  it("shows commands as typed and leaves out Claude Code's bookkeeping", () => {
    expect(userEntry("Caveat: The messages below were generated by the user")).toBeNull();
    expect(
      userEntry("<command-name>/model</command-name><command-args>haiku</command-args>"),
    ).toEqual({ kind: "user", text: "/model haiku" });
    expect(userEntry("<local-command-stdout>Set model</local-command-stdout>")).toEqual({
      kind: "system",
      text: "Set model",
    });
    expect(userEntry("Hello<system-reminder>internal</system-reminder>")).toEqual({
      kind: "user",
      text: "Hello",
    });
  });
});

describe("sessions.externalTranscript", () => {
  it("returns the session and its items", async () => {
    const result = await verb<{ session: ExternalSession; items: ChatItem[]; truncated: boolean }>(
      "externalTranscript",
      { projectId: "p1", claudeSessionId: "new" },
    );
    expect(files.getSessionMessages).toHaveBeenCalledWith("new", { dir: "/work/repo" });
    expect(result.session).toMatchObject({ claudeSessionId: "new", gitBranch: "main" });
    expect(result.items).toHaveLength(5);
    expect(result.truncated).toBe(false);
  });

  it("refuses a session that isn't in the project's folder", async () => {
    await expect(
      verb("externalTranscript", { projectId: "p1", claudeSessionId: "nope" }),
    ).rejects.toBeInstanceOf(VerbFailure);
  });
});

describe("sessions.adopt", () => {
  it("continues a fork as a dev-hub session with the original's history", async () => {
    const { session } = await verb<{ session: SessionSummary }>("adopt", {
      projectId: "p1",
      claudeSessionId: "new",
    });
    expect(files.forkSession).toHaveBeenCalledWith("new", { dir: "/work/repo" });
    expect(files.getSessionMessages).toHaveBeenCalledWith("fork-1", { dir: "/work/repo" });
    expect(session).toMatchObject({
      claudeSessionId: "fork-1",
      projectId: "p1",
      kind: "session",
      title: "Summary new (continued)",
      forkedFrom: "new",
      status: "idle",
    });
    expect(events).toContainEqual({ type: "sessions.upserted", session });

    const { items } = await verb<{ items: ChatItem[] }>("transcript", { id: session.id });
    expect(items).toHaveLength(6);
    expect(items.at(-1)).toMatchObject({ kind: "system" });
    expect((items.at(-1) as { text: string }).text).toMatch(/copy.*original stays/s);

    // Continued in dev-hub: neither the copy nor its original is listed as outside.
    expect((await external({ refresh: true })).map((s) => s.claudeSessionId)).toEqual([
      "mid",
      "old",
    ]);
    files.listSessions.mockResolvedValueOnce([info("fork-1", 4000), info("new", 3000)]);
    expect(await external({ refresh: true })).toEqual([]);

    // Its first message resumes the fork, never the original.
    await verb("send", { id: session.id, text: "Go on" });
    expect(fake.runs.at(-1)!.options.resume).toBe("fork-1");
  });

  it("refuses a session dev-hub runs itself, or one it already continued", async () => {
    await verb("adopt", { projectId: "p1", claudeSessionId: "new" });
    for (const claudeSessionId of ["fork-1", "new"]) {
      await expect(verb("adopt", { projectId: "p1", claudeSessionId })).rejects.toBeInstanceOf(
        VerbFailure,
      );
    }
    expect(files.forkSession).toHaveBeenCalledTimes(1);
  });

  it("gives the copy the host's model for new sessions, not the process environment's", async () => {
    vi.stubEnv("DEV_HUB_MODEL", "haiku");
    try {
      feature = createSessionsFeature({
        query: fake.query,
        claudePath: () => "/bin/claude",
        files: files as unknown as SessionFiles,
        model: "sonnet",
      });
      const { session } = await verb<{ session: SessionSummary }>("adopt", {
        projectId: "p1",
        claudeSessionId: "new",
      });
      expect(session.model).toBe("sonnet");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
