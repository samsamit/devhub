// sessions.pending: the requests waiting for the user across sessions, read
// from the host without loading any transcript.

import { migrate, openDatabase, type VerbContext } from "@dev-hub/core";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import type { ChatItem, SessionSummary } from "./chat.ts";
import { createFakeQuery, sdk, type FakeRun } from "./fake-sdk.ts";
import { createSessionsFeature } from "./manifest.ts";

const PROJECTS = ["p1", "p2"].map((id) => ({
  id,
  name: id,
  path: `/work/${id}`,
  addedAt: "2026-01-01T00:00:00Z",
}));

type Request = { sessionId: string; item: ChatItem };

let fake: ReturnType<typeof createFakeQuery>;
let feature: ReturnType<typeof createSessionsFeature>;
let ctx: VerbContext;

beforeEach(() => {
  const db = openDatabase(":memory:");
  fake = createFakeQuery();
  feature = createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude" });
  migrate(db, [feature]);
  ctx = {
    db,
    emit: () => {},
    call: async (name) => {
      if (name !== "projects.list") throw new Error(`unexpected verb ${name}`);
      return { projects: PROJECTS };
    },
  };
});

async function verb<T>(name: string, input: unknown): Promise<T> {
  const v = feature.verbs.find((x) => x.name === `sessions.${name}`)!;
  return v.output.parse(await v.run(v.input.parse(input), ctx)) as T;
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 2));
async function start(projectId = "p1"): Promise<{ session: SessionSummary; run: FakeRun }> {
  const { session } = await verb<{ session: SessionSummary }>("start", { projectId, prompt: "Go" });
  const run = fake.runs.at(-1)!;
  run.push(sdk.init(`claude-${fake.runs.length}`));
  await settle();
  return { session, run };
}
const pending = async (input: { projectId?: string } = {}) =>
  (await verb<{ requests: Request[] }>("pending", input)).requests;

const questions = [
  {
    question: "Which database?",
    header: "Database",
    multiSelect: false,
    options: [
      { label: "Postgres", description: "The one in use" },
      { label: "SQLite", description: "A file" },
    ],
  },
];

describe("sessions.pending", () => {
  it("is empty while nothing waits", async () => {
    await start();
    expect(await pending()).toEqual([]);
  });

  it("lists permissions and questions of every session, oldest first, with what is asked", async () => {
    const a = await start();
    const b = await start("p2");
    void b.run.ask("AskUserQuestion", { questions });
    await settle();
    void a.run.ask("Bash", { command: "ls" });
    await settle();
    const requests = await pending();
    expect(requests.map((r) => r.sessionId)).toEqual([b.session.id, a.session.id]);
    expect(requests[0]!.item).toMatchObject({ kind: "question", status: "pending", questions });
    expect(requests[1]!.item).toMatchObject({
      kind: "permission",
      status: "pending",
      toolName: "Bash",
      input: { command: "ls" },
    });
  });

  it("names a subagent's request once, under the subsession", async () => {
    const { session, run } = await start();
    run.push(
      sdk.assistant("m1", [sdk.toolUse("toolu_A", "Agent", { description: "Find config" })]),
    );
    run.push(sdk.userText("Find the config file", "toolu_A"));
    run.push(sdk.assistant("m2", [sdk.text("Looking")], { parent: "toolu_A", agentId: "agent-1" }));
    await settle();
    void run.ask("Bash", { command: "ls" }, { agentID: "agent-1" });
    await settle();
    const { sessions } = await verb<{ sessions: SessionSummary[] }>("list", {});
    const sub = sessions.find((s) => s.parentId === session.id)!;
    expect((await pending()).map((r) => r.sessionId)).toEqual([sub.id]);
  });

  it("drops a request once it is answered", async () => {
    const { session, run } = await start();
    void run.ask("Bash", { command: "ls" });
    await settle();
    const [request] = await pending();
    const requestId = request!.item.kind === "permission" ? request!.item.requestId : "";
    await verb("answer", { id: session.id, requestId, decision: "deny" });
    expect(await pending()).toEqual([]);
  });

  it("keeps to one project when asked", async () => {
    const a = await start("p1");
    const b = await start("p2");
    void a.run.ask("Bash", { command: "ls" });
    void b.run.ask("Bash", { command: "pwd" });
    await settle();
    expect((await pending({ projectId: "p2" })).map((r) => r.sessionId)).toEqual([b.session.id]);
  });
});
