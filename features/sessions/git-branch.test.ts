// A session's git branch (pr-state.md 6.5): read from Claude Code's transcript after each
// turn, stored, and carried in sessions.upserted. In Claude's own folder through the SDK's
// getSessionInfo; on a provider with a config folder of its own, in that folder (LOCAL-74).

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  migrate,
  openDatabase,
  type DatabaseSync,
  type HubEvent,
  type VerbContext,
} from "@dev-hub/core";
import { beforeEach, expect, it } from "vite-plus/test";
import type { SessionSummary } from "./chat.ts";
import type { SessionFiles } from "./external.ts";
import { createFakeQuery, fakeCatalog, sdk } from "./fake-sdk.ts";
import { createSessionsFeature } from "./manifest.ts";
import { folderSessionInfo } from "./transcript-branch.ts";

const PROJECT = { id: "p1", name: "repo", path: "/work/repo", addedAt: "2026-01-01T00:00:00Z" };

let db: DatabaseSync;
let events: HubEvent[];
let fake: ReturnType<typeof createFakeQuery>;
let feature: ReturnType<typeof createSessionsFeature>;
let ctx: VerbContext;
let branch: string | undefined;
let asked: { id: string; dir: string }[];
/** Transcripts in Claude's own folder, as the SDK's getSessionInfo sees them. */
let own: Set<string>;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db, [createSessionsFeature()]);
  events = [];
  asked = [];
  own = new Set(["claude-1"]);
  branch = "main";
  fake = createFakeQuery(
    { ...fakeCatalog, claude_code_version: "2.1.332" } as never,
    {
      email: "dev@example.com",
      apiKeySource: "none",
    } as never,
  );
  const files = {
    getSessionInfo: async (id: string, options?: { dir?: string }) => {
      asked.push({ id, dir: options?.dir ?? "" });
      if (branch === "gone" || !own.has(id)) return undefined;
      return { sessionId: id, summary: "s", lastModified: 0, gitBranch: branch };
    },
  } as unknown as SessionFiles;
  feature = createSessionsFeature({
    query: fake.query,
    claudePath: () => "/bin/claude",
    sdkVersion: "0.3.332",
    files,
  });
  ctx = {
    db,
    emit: (e) => events.push(e),
    call: async (name) => {
      if (name === "projects.list") return { projects: [PROJECT] };
      throw new Error(`unexpected verb ${name}`);
    },
  };
});

async function verb<T>(name: string, input: unknown): Promise<T> {
  const v = feature.verbs.find((x) => x.name === `sessions.${name}`)!;
  return v.output.parse(await v.run(v.input.parse(input), ctx)) as T;
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const upserted = () =>
  events
    .filter((e) => e.type === "sessions.upserted")
    .map((e) => (e as unknown as { session: SessionSummary }).session);

async function turn() {
  const run = fake.runs.at(-1)!;
  run.push(sdk.assistant("m1", [sdk.text("done")]));
  run.push(sdk.result());
  await settle();
  await settle();
}

it("reads the branch after a turn and carries it in sessions.upserted", async () => {
  const { session } = await verb<{ session: SessionSummary }>("start", {
    projectId: "p1",
    prompt: "Fix it",
  });
  expect(session.gitBranch ?? null).toBeNull();
  fake.runs.at(-1)!.push(sdk.init("claude-1"));
  await settle();
  await turn();
  expect(asked.at(-1)).toEqual({ id: "claude-1", dir: "/work/repo" });
  expect(upserted().at(-1)?.gitBranch).toBe("main");
  const { session: read } = await verb<{ session: SessionSummary }>("transcript", {
    id: session.id,
  });
  expect(read.gitBranch).toBe("main");

  // It entered a worktree: the next turn's branch replaces it.
  branch = "eng-12-fix-login";
  await turn();
  expect(upserted().at(-1)?.gitBranch).toBe("eng-12-fix-login");
});

it("keeps the branch when the transcript can't be read", async () => {
  await verb("start", { projectId: "p1", prompt: "Fix it" });
  fake.runs.at(-1)!.push(sdk.init("claude-1"));
  await turn();
  branch = "gone";
  await turn();
  expect(upserted().at(-1)?.gitBranch).toBe("main");
  branch = undefined; // Read, but not a git folder now.
  await turn();
  expect(upserted().at(-1)?.gitBranch).toBeNull();
});

/** A transcript as Claude Code writes it, in `configDir` for the project folder /work/repo. */
function transcript(configDir: string, claudeId: string, lines: unknown[]) {
  const folder = join(configDir, "projects", "-work-repo");
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, `${claudeId}.jsonl`),
    lines.map((l) => JSON.stringify(l)).join("\n") + "\n",
  );
}

it("reads the branch of a session on a provider with its own config folder there", async () => {
  const folder = mkdtempSync(join(tmpdir(), "dh-branch-"));
  const { provider } = await verb<{ provider: { id: string } }>("addProvider", {
    name: "Work",
    directory: folder,
  });
  await verb("setDefaultProvider", { id: provider.id });
  await verb("start", { projectId: "p1", prompt: "Fix it" });
  const home = fake.runs.at(-1)!.options.env?.CLAUDE_CONFIG_DIR as string;
  // Only the provider's folder has this transcript; Claude's own folder doesn't.
  transcript(home, "claude-w", [
    { type: "user", gitBranch: "next" },
    { type: "assistant", gitBranch: "eng-12-fix-login" },
    { type: "summary" },
  ]);
  fake.runs.at(-1)!.push(sdk.init("claude-w"));
  await settle();
  await turn();
  expect(upserted().at(-1)?.gitBranch).toBe("eng-12-fix-login");
  expect(asked.map((a) => a.id)).not.toContain("claude-w");
});

it("reads a transcript's latest branch from its end, across chunks and cut characters", async () => {
  const folder = mkdtempSync(join(tmpdir(), "dh-branch-"));
  const long = "ä".repeat(70_000); // Longer than one chunk, with characters of two bytes.
  transcript(folder, "c", [
    { gitBranch: "old" },
    { gitBranch: "main", text: long },
    { text: long },
    { type: "summary" },
  ]);
  expect(await folderSessionInfo(folder, "c", { dir: "/work/repo" })).toEqual({
    gitBranch: "main",
  });
  transcript(folder, "none", [{ type: "user" }]);
  expect(await folderSessionInfo(folder, "none", { dir: "/work/repo" })).toEqual({});
  expect(await folderSessionInfo(folder, "missing", { dir: "/work/repo" })).toBeUndefined();
  // A long path's folder carries a hash Claude adds: found by looking in every project folder.
  mkdirSync(join(folder, "projects", "-work-some-long-path-1a2b3c4d"), { recursive: true });
  writeFileSync(
    join(folder, "projects", "-work-some-long-path-1a2b3c4d", "h.jsonl"),
    JSON.stringify({ gitBranch: "t-9" }) + "\n",
  );
  expect(await folderSessionInfo(folder, "h", { dir: "/work/some/long/path" })).toEqual({
    gitBranch: "t-9",
  });
});
