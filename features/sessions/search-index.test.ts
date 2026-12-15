// Search over the full-text index, at the verb seam: what it finds, how the
// index keeps up as sessions stream, is deleted and rebuilt, and its scope.

import { migrate, openDatabase, type DatabaseSync, type VerbContext } from "@dev-hub/core";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import type { ChatItem, SessionSummary } from "./chat.ts";
import { createFakeQuery, sdk, type FakeRun } from "./fake-sdk.ts";
import { createSessionsFeature } from "./manifest.ts";
import { likePattern, searchSessions, snippetOf } from "./search-index.ts";
import { createStore } from "./store.ts";

const PROJECTS = [
  { id: "p1", name: "repo", path: "/work/repo", addedAt: "2026-01-01T00:00:00Z" },
  { id: "p2", name: "other", path: "/work/other", addedAt: "2026-01-01T00:00:00Z" },
];

let db: DatabaseSync;
let fake: ReturnType<typeof createFakeQuery>;
let feature: ReturnType<typeof createSessionsFeature>;
let ctx: VerbContext;

beforeEach(() => {
  db = openDatabase(":memory:");
  migrate(db, [createSessionsFeature()]);
  fake = createFakeQuery();
  feature = createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude" });
  ctx = { db, emit: () => {}, call: async () => ({ projects: PROJECTS }) };
});

async function verb<T = Record<string, unknown>>(name: string, input: unknown): Promise<T> {
  const v = feature.verbs.find((x) => x.name === `sessions.${name}`)!;
  return v.output.parse(await v.run(v.input.parse(input), ctx)) as T;
}

type Hit = { session: SessionSummary; snippet: string | null };
const find = async (query: string, projectId?: string) =>
  (await verb<{ results: Hit[] }>("search", { query, projectId })).results;
const ids = async (query: string, projectId?: string) =>
  (await find(query, projectId)).map((h) => h.session.id);

const start = async (prompt = "Fix the bug", projectId = "p1") =>
  (await verb<{ session: SessionSummary }>("start", { projectId, prompt })).session;
const lastRun = (): FakeRun => fake.runs.at(-1)!;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
async function push(...messages: Parameters<FakeRun["push"]>[0][]) {
  for (const m of messages) lastRun().push(m);
  await settle();
}
const indexed = () =>
  (db.prepare("SELECT count(*) AS n FROM sessions_search").get() as { n: number }).n;

describe("sessions.search", () => {
  it("finds titles and message text, case-insensitively, with a snippet", async () => {
    const a = await start("Fix the parser");
    await push(sdk.init("claude-1"), sdk.assistant("m1", [sdk.text("The LEXER was wrong.")]));
    const b = await start("Write docs");

    expect((await find("parser")).map((h) => [h.session.id, h.snippet])).toEqual([
      [a.id, "Fix the parser"],
    ]);
    expect((await find("lexer")).map((h) => [h.session.id, h.snippet])).toEqual([
      [a.id, "The LEXER was wrong."],
    ]);
    expect(await ids("docs")).toEqual([b.id]);
    expect(await find("   ")).toEqual([]);
  });

  it("matches any part of a word, across words, and short queries too", async () => {
    const a = await start("Refactor the tokenizer module");
    expect(await ids("okeniz")).toEqual([a.id]);
    expect(await ids("the tok")).toEqual([a.id]);
    expect(await ids("to")).toEqual([a.id]);
    expect(await ids("e")).toEqual([a.id]);
    expect(await ids("tokenizers")).toEqual([]);
    // A short query finds message text that isn't in the title.
    await push(sdk.init("claude-1"), sdk.assistant("m1", [sdk.text("Done: qz")]));
    expect((await find("qz")).map((h) => [h.session.id, h.snippet])).toEqual([[a.id, "Done: qz"]]);
  });

  it("folds case beyond ASCII in message text", async () => {
    const a = await start("Äpfel und Öl");
    expect(await ids("äpfel")).toEqual([a.id]);
    expect(await ids("öl")).toEqual([]);
  });

  it("takes quotes, % and _ and FTS syntax literally", async () => {
    const a = await start('Say "hi" OR 100% done_now NEAR(x)');
    expect(await ids('"hi" OR')).toEqual([a.id]);
    expect(await ids("100%")).toEqual([a.id]);
    expect(await ids("NEAR(x)")).toEqual([a.id]);
    expect(await ids("0_d")).toEqual([]);
    expect(await ids("0%_")).toEqual([]);
    expect(await ids("*")).toEqual([]);
  });

  it("matches the user's title, with no snippet when only the title matched", async () => {
    const a = await start("Plain");
    await verb("rename", { id: a.id, title: "Renamed by me" });
    expect((await find("renamed")).map((h) => [h.session.id, h.snippet])).toEqual([[a.id, null]]);
    // The first prompt is message text, so it still matches, by snippet.
    expect((await find("Plain")).map((h) => h.snippet)).toEqual(["Plain"]);
  });

  it("puts the most recently changed first and stops at 50", async () => {
    const first = await start("needle one");
    const second = await start("needle two");
    expect(await ids("needle")).toEqual([second.id, first.id]);
    // A change to the older session moves it up (set directly: two writes can share a millisecond).
    db.prepare("UPDATE sessions_sessions SET updated_at = ? WHERE id = ?").run(
      "2999-01-01T00:00:00.000Z",
      first.id,
    );
    expect(await ids("needle")).toEqual([first.id, second.id]);

    for (let i = 0; i < 55; i++) await start(`many ${i}`);
    expect(await find("many")).toHaveLength(50);
  });

  it("snips the first matching message of a session", async () => {
    const a = await start("nothing here");
    await push(
      sdk.init("claude-1"),
      sdk.assistant("m1", [sdk.text("first: needle")]),
      sdk.assistant("m2", [sdk.text("second needle")]),
    );
    expect((await find("needle")).map((h) => [h.session.id, h.snippet])).toEqual([
      [a.id, "first: needle"],
    ]);
  });

  it("ignores tool output and other item kinds", async () => {
    const session = await start("x");
    await push(
      sdk.init("claude-1"),
      sdk.assistant("m1", [sdk.toolUse("toolu_1", "Bash", { command: "grep secretword" })]),
    );
    const items = (await verb<{ items: ChatItem[] }>("transcript", { id: session.id })).items;
    expect(items.some((i) => i.kind === "tool")).toBe(true);
    expect(await find("claude-1")).toEqual([]);
    expect(await find("secretword")).toEqual([]);
  });

  it("keeps to the project asked for, and an agent's tools to their own project", async () => {
    const a = await start("shared word", "p1");
    const b = await start("shared word", "p2");
    expect(await ids("shared", "p1")).toEqual([a.id]);
    expect(await ids("shared", "p2")).toEqual([b.id]);
    expect(await ids("shared")).toEqual([b.id, a.id]);
    const v = feature.verbs.find((x) => x.name === "sessions.search")!;
    expect(v.risk).toBe("read");
    expect(v.scope).toEqual({ project: "projectId" });
  });
});

describe("the search index", () => {
  it("indexes streamed replies as they are stored, and their final text", async () => {
    const a = await start("hello");
    await push(sdk.init("claude-1"), sdk.assistant("m1", [sdk.text("draft wording")]));
    expect(await ids("draft")).toEqual([a.id]);
    // The same item stored again with new text replaces its indexed text.
    await push(sdk.assistant("m1", [sdk.text("final wording")]));
    expect(await ids("final")).toEqual([a.id]);
    expect(await ids("draft")).toEqual([]);
  });

  it("drops an item's text when it is stored again as a kind that isn't searched", async () => {
    const a = await start("kind change");
    const at = "2026-01-01T00:00:00Z";
    const store = createStore(db);
    store.saveItem(a.id, {
      kind: "assistant",
      id: "x1",
      at,
      text: "transient words",
      streaming: false,
    });
    expect(await ids("transient")).toEqual([a.id]);
    store.saveItem(a.id, { kind: "thinking", id: "x1", at, text: "transient words" });
    expect(await ids("transient")).toEqual([]);
  });

  it("forgets a deleted session and its subsessions", async () => {
    const a = await start("forget me");
    await push(
      sdk.init("claude-1"),
      sdk.assistant("m1", [sdk.toolUse("toolu_A", "Agent", { description: "Look around" })]),
      sdk.userText("Look around", "toolu_A"),
      sdk.assistant("s1", [sdk.text("subagent findings")], { parent: "toolu_A", agentId: "ag-1" }),
    );
    expect(await ids("findings")).toHaveLength(1);
    expect(indexed()).toBeGreaterThan(0);
    await verb("remove", { id: a.id });
    expect(await find("forget")).toEqual([]);
    expect(await find("findings")).toEqual([]);
    expect(indexed()).toBe(0);
  });

  it("is built from the stored transcripts when the migration runs", () => {
    // A database from before the index: items stored, then the index migration.
    const old = openDatabase(":memory:");
    const sessions = createSessionsFeature();
    const before = sessions.migrations!.filter((m) => !m.id.includes("search"));
    migrate(old, [{ ...sessions, migrations: before }]);
    const store = createStore(old);
    store.saveSession({
      ...summary("s1"),
      title: "Old one",
    });
    store.saveItem("s1", {
      kind: "user",
      id: "u1",
      at: "2026-01-01T00:00:00Z",
      text: "an old message",
      attachments: [],
    });
    migrate(old, [sessions]);
    expect(searchSessions(old, "OLD MESS").map((h) => [h.session.id, h.snippet])).toEqual([
      ["s1", "an old message"],
    ]);
  });

  it("rebuilds from the stored transcripts", async () => {
    const a = await start("rebuild me");
    await verb("rename", { id: a.id, title: "Renamed" });
    db.exec("DELETE FROM sessions_search");
    expect(await find("rebuild")).toEqual([]);
    const { indexed: n } = await verb<{ indexed: number }>("rebuildSearch", {});
    expect(n).toBe(1);
    expect(await ids("rebuild")).toEqual([a.id]);
    const v = feature.verbs.find((x) => x.name === "sessions.rebuildSearch")!;
    expect(v.risk).toBe("write");
  });

  it("cuts long text to a snippet around the match", () => {
    const text = `${"a ".repeat(100)}needle${" b".repeat(100)}`;
    const snippet = snippetOf(text, "NEEDLE");
    expect(snippet.startsWith("…")).toBe(true);
    expect(snippet.endsWith("…")).toBe(true);
    expect(snippet).toContain("needle");
    expect(snippet.length).toBeLessThanOrEqual(142);
    expect(likePattern("a%b_c\\")).toBe("%a\\%b\\_c\\\\%");
  });
});

function summary(id: string): SessionSummary {
  const at = "2026-01-01T00:00:00Z";
  return {
    id,
    claudeSessionId: null,
    projectId: "p1",
    parentId: null,
    kind: "session",
    title: id,
    agentType: null,
    agentId: null,
    continuation: null,
    status: "idle",
    model: null,
    effort: null,
    permissionMode: "default",
    groupId: null,
    context: null,
    forkedFrom: null,
    hubToolsOnly: false,
    role: null,
    startedBy: null,
    createdAt: at,
    updatedAt: at,
  };
}
