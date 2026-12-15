// A session in a workspace (ADR 0005): sessions.start's `directory` runs it
// there, on every start and resume, when it is the project folder or a folder
// inside it that workspaces knows; anything else is refused, for every caller.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate, openDatabase, type HubEvent, type VerbContext } from "@dev-hub/core";
import { beforeEach, expect, it } from "vite-plus/test";
import type { SessionSummary } from "./chat.ts";
import type { SessionFiles } from "./external.ts";
import { createFakeQuery, fakeCatalog, sdk } from "./fake-sdk.ts";
import { createSessionsFeature } from "./manifest.ts";

let root: string;
let workspace: string;
let known: string[];
let withWorkspaces: boolean;
let fake: ReturnType<typeof createFakeQuery>;
let feature: ReturnType<typeof createSessionsFeature>;
let ctx: VerbContext;
let asked: string[];

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "dh-dir-")));
  workspace = join(root, ".claude", "worktrees", "T-1");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(join(root, "other"));
  known = [workspace];
  withWorkspaces = true;
  asked = [];
  const db = openDatabase(":memory:");
  migrate(db, [createSessionsFeature()]);
  const events: HubEvent[] = [];
  fake = createFakeQuery(
    { ...fakeCatalog, claude_code_version: "2.1.332" } as never,
    { email: "dev@example.com", apiKeySource: "none" } as never,
  );
  const files = {
    getSessionInfo: async (_id: string, options?: { dir?: string }) => {
      asked.push(options?.dir ?? "");
      return { sessionId: "c", summary: "s", lastModified: 0, gitBranch: "t-1-fix" };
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
    verb: (name) =>
      (name === "workspaces.get" && withWorkspaces ? ({ name } as never) : undefined) as never,
    call: async (name, input) => {
      if (name === "projects.list") {
        return { projects: [{ id: "p1", name: "repo", path: root, addedAt: "2026-01-01" }] };
      }
      if (name === "workspaces.get") {
        const { path } = input as { path: string };
        return { workspace: known.includes(path) ? { path } : null };
      }
      throw new Error(`unexpected verb ${name}`);
    },
  };
});

async function verb<T>(name: string, input: unknown, as: Partial<VerbContext> = {}): Promise<T> {
  const v = feature.verbs.find((x) => x.name === `sessions.${name}`)!;
  return v.output.parse(await v.run(v.input.parse(input), { ...ctx, ...as })) as T;
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const refusal = (p: Promise<unknown>) =>
  p.then(
    () => "",
    (e: Error) => e.message,
  );

it("runs a session in a workspace the project has, on its start and its resume", async () => {
  const { session } = await verb<{ session: SessionSummary }>(
    "start",
    { projectId: "p1", prompt: "Fix it", directory: workspace },
    { caller: "agent", session: "lead" },
  );
  expect(session.directory).toBe(workspace);
  expect(session.projectId).toBe("p1");
  expect(fake.runs.at(-1)!.options.cwd).toBe(workspace);
  const run = fake.runs.at(-1)!;
  run.push(sdk.init("claude-1"));
  run.push(sdk.assistant("m1", [sdk.text("done")]));
  run.push(sdk.result());
  await settle();
  await settle();
  // Its branch is read from the workspace's transcript.
  expect(asked.at(-1)).toBe(workspace);
  await verb("stop", { id: session.id });
  await settle();
  await verb("send", { id: session.id, text: "Go on" });
  await settle();
  expect(fake.runs.at(-1)!.options.cwd).toBe(workspace);
});

it("runs in the project folder without a directory, or with the project's own", async () => {
  await verb("start", { projectId: "p1", prompt: "Fix it" });
  expect(fake.runs.at(-1)!.options.cwd).toBe(root);
  const { session } = await verb<{ session: SessionSummary }>("start", {
    projectId: "p1",
    prompt: "Fix it",
    directory: root,
  });
  expect(session.directory ?? null).toBeNull();
  expect(fake.runs.at(-1)!.options.cwd).toBe(root);
});

it("refuses any other folder, for the person as for an agent", async () => {
  const start = (directory: string, as: Partial<VerbContext> = {}) =>
    refusal(verb("start", { projectId: "p1", prompt: "x", directory }, as));
  expect(await start(join(root, "other"))).toMatch(/isn't one of the project's workspaces/);
  expect(await start(join(root, "other"), { caller: "agent" })).toMatch(/isn't one of/);
  expect(await start(tmpdir())).toMatch(/isn't inside the project's folder/);
  expect(await start(join(workspace, ".."))).toMatch(/isn't one of/);
  expect(await start("relative/path")).toMatch(/absolute path/);
  expect(await start(join(root, "missing"))).toMatch(/there is no folder/);
  // A known path outside the project is still refused.
  known.push(tmpdir());
  expect(await start(tmpdir())).toMatch(/isn't inside the project's folder/);
  withWorkspaces = false;
  expect(await start(workspace)).toMatch(/workspaces is off/);
  expect(fake.runs).toHaveLength(0);
});

it("doesn't resume a session whose workspace is gone", async () => {
  const { session } = await verb<{ session: SessionSummary }>("start", {
    projectId: "p1",
    prompt: "Fix it",
    directory: workspace,
  });
  fake.runs.at(-1)!.push(sdk.init("claude-1"));
  await settle();
  await verb("stop", { id: session.id });
  await settle();
  rmSync(workspace, { recursive: true });
  expect(await refusal(verb("send", { id: session.id, text: "Go on" }))).toMatch(
    /workspace .* is gone; start a new session/,
  );
});

it("doesn't resume a session whose workspace now leads elsewhere, or that workspaces forgot", async () => {
  const { session } = await verb<{ session: SessionSummary }>("start", {
    projectId: "p1",
    prompt: "Fix it",
    directory: workspace,
  });
  fake.runs.at(-1)!.push(sdk.init("claude-1"));
  await settle();
  await verb("stop", { id: session.id });
  await settle();
  const launches = fake.runs.length;
  // Swapped for a link to a folder outside the project.
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "dh-dir-out-")));
  rmSync(workspace, { recursive: true });
  symlinkSync(outside, workspace);
  expect(await refusal(verb("send", { id: session.id, text: "Go on" }))).toMatch(
    /isn't inside the project's folder/,
  );
  // Back where it was, but no longer a workspace of the project's.
  rmSync(workspace);
  mkdirSync(workspace);
  known = [];
  expect(await refusal(verb("send", { id: session.id, text: "Go on" }))).toMatch(
    /isn't one of the project's workspaces/,
  );
  expect(fake.runs).toHaveLength(launches);
});

it("stores a symlinked spelling as the folder it names", async () => {
  const link = join(root, "ws-link");
  symlinkSync(workspace, link);
  known.push(link);
  const { session } = await verb<{ session: SessionSummary }>("start", {
    projectId: "p1",
    prompt: "Fix it",
    directory: link,
  });
  expect(session.directory).toBe(workspace);
  expect(fake.runs.at(-1)!.options.cwd).toBe(workspace);
});
