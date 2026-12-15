// pulls.startSession at the verb seam (docs/specs/pr-session.md 3, 5): what it starts, what
// it leaves when a part fails, who it is started as, and how the session is found again from
// its PR. GitHub, git and the other features are fakes.

import {
  migrate,
  openDatabase,
  type DatabaseSync,
  type HubEvent,
  type VerbContext,
} from "@dev-hub/core";
import { beforeEach, expect, it } from "vite-plus/test";
import type { PrDetail } from "./detail-types.ts";
import { fakeGitHub, type FakeGitHub } from "./fake-gh.ts";
import type { FetchHead } from "./fetch.ts";
import { createPullsFeature } from "./manifest.ts";

const REPO = "acme/shop";

let db: DatabaseSync;
let github: FakeGitHub;
let events: HubEvent[];
let calls: { name: string; input: any; caller: string | undefined }[];
let fetched: Parameters<FetchHead>[0][];
let tickets: { id: string; projectId: string; key: string; category: "open" }[];
let on: Set<string>;
/** A verb here fails with these words. */
let broken: Record<string, string>;
/** sessions.start sends the session's event before it returns, on this branch. */
let early: string | null;
/** The sessions sessions.list gives. */
let listed: object[];
let feature: ReturnType<typeof createPullsFeature>;
let ctx: VerbContext;
let stopFeature: () => Promise<void>;

async function boot() {
  feature = createPullsFeature({
    gh: github.gh,
    git: async (args) => ({
      code: args.includes("remote") ? 0 : 1,
      stdout: `origin\thttps://github.com/${REPO}.git (fetch)\n`,
      stderr: "",
    }),
    fetchHead: async (input) => {
      if (broken.fetch) throw new Error(broken.fetch);
      fetched.push(input);
    },
  });
  migrate(db, [feature]);
  const contextFor = (caller: "user" | "agent"): VerbContext => ({
    db,
    caller,
    emit: (e) => events.push(e),
    verb: (name) => (on.has(name) ? ({ name } as never) : undefined),
    call: async (name, input: any) => {
      calls.push({ name, input, caller });
      if (broken[name]) throw new Error(broken[name]);
      if (name === "projects.list") return { projects: [{ id: "p1", path: "/w/shop" }] };
      if (name === "sessions.list") return { sessions: listed };
      if (name === "tickets.list") return { tickets };
      if (name === "tickets.provide") return { tickets: [] };
      if (name === "workspaces.checkout") {
        return { checkout: { id: "c1", path: "/w/shop/.claude/worktrees/pr", ...input } };
      }
      const started = calls.filter((c) => c.name === "sessions.start").length;
      const id = `s${started}`;
      if (name === "sessions.start") {
        // Its event can arrive before the call returns.
        if (early) await session(id, early);
        return { session: { id, title: "…", status: "starting" } };
      }
      if (name === "sessions.rename") {
        return { session: { id, title: input.title, status: "starting" } };
      }
      return {};
    },
  });
  ctx = contextFor("user");
  agent = contextFor("agent");
  await feature.start!(ctx);
  await run("pulls.refresh", {});
  stopFeature = async () => await feature.stop!("switch");
}
let agent: VerbContext;

beforeEach(() => {
  db = openDatabase(":memory:");
  github = fakeGitHub({});
  github.repo(REPO);
  github.open(REPO, { number: 12, head: "fix-total", title: "Fix\nthe total (T-3)" });
  github.open(REPO, { number: 13, head: "main-work", title: "Other" });
  events = [];
  calls = [];
  fetched = [];
  broken = {};
  early = null;
  listed = [];
  tickets = [{ id: "t3", projectId: "p1", key: "T-3", category: "open" }];
  on = new Set([
    "sessions.list",
    "tickets.list",
    "tickets.link",
    "workspaces.checkout",
    "workspaces.holdCheckout",
  ]);
});

async function run<T = any>(name: string, input: object, as = ctx): Promise<T> {
  const v = feature.verbs.find((x) => x.name === name)!;
  return v.output.parse(await v.run(v.input.parse({ projectId: "p1", ...input }), as)) as T;
}
const start = (input: object = {}, as = ctx) =>
  run("pulls.startSession", { number: 12, ...input }, as);
const made = (name: string) => calls.filter((c) => c.name === name);
const hear = (event: HubEvent) => feature.on![event.type]!(event, ctx);
const sessionOn = (id: string, gitBranch: string | null) => ({
  id,
  projectId: "p1",
  gitBranch,
  live: true,
  updatedAt: new Date().toISOString(),
});
const session = (id: string, gitBranch: string | null) =>
  hear({ type: "sessions.upserted", session: sessionOn(id, gitBranch) });
const prsOf = async (sessionId: string) =>
  (await run("pulls.forSession", { sessionId })).prs.map((p: { number: number }) => p.number);

it("starts a session in the project folder that has the PR and its code, named and linked", async () => {
  await boot();
  const { pr } = await run<PrDetail>("pulls.pullRequest", { number: 12 });
  const out = await start({
    prompt: "Check rounding",
    model: "opus",
    effort: "high",
    permissionMode: "plan",
  });

  const commit = pr.headOid;
  expect(fetched).toEqual([{ folder: "/w/shop", repo: REPO, number: 12, commit }]);
  expect(made("workspaces.checkout")[0]!.input).toEqual({
    projectId: "p1",
    name: "pr-12",
    label: "#12 Fix the total (T-3)",
    commit,
  });
  const { prompt, briefs, boundVerbs, ...input } = made("sessions.start")[0]!.input;
  // It proposes what to write on its own PR alone (pr-proposals.md 1.11).
  const bind = { projectId: "p1", number: 12 };
  expect(boundVerbs).toEqual([
    { verb: "pulls.propose", bind },
    { verb: "pulls.reviseProposal", bind },
    { verb: "pulls.withdrawProposal", bind },
    { verb: "pulls.proposals", bind },
  ]);
  expect(prompt).toMatch(/propose what to write with pulls_propose/);
  expect(prompt).not.toMatch(/Draft each finding/);
  // No directory: it never runs inside the code under review.
  expect(input).toEqual({
    projectId: "p1",
    model: "opus",
    effort: "high",
    permissionMode: "plan",
  });
  expect(prompt).toContain("Title: Fix the total (T-3)");
  expect(prompt).toContain("/w/shop/.claude/worktrees/pr");
  expect(prompt.endsWith("Check rounding")).toBe(true);
  const { brief } = await run(briefs[0].verb, { ...briefs[0].bind, sessionId: "s1" });
  // The PR's repo as it was read, wherever the project pushes by then.
  const moved = await run(briefs[0].verb, { ...briefs[0].bind, repo: "acme/old" });
  expect(moved.brief).toContain("pull request #12 of acme/old");
  expect(brief).toContain("pull request #12 of acme/shop");
  expect(brief).toContain("/w/shop/.claude/worktrees/pr");
  expect(brief).toMatch(/propose what to write with pulls_propose/);

  expect(made("workspaces.holdCheckout")[0]!.input).toEqual({
    projectId: "p1",
    checkoutId: "c1",
    sessionId: "s1",
  });
  expect(made("tickets.link")[0]!.input).toEqual({
    projectId: "p1",
    sessionId: "s1",
    ticketId: "t3",
  });
  expect(out).toEqual({
    session: { id: "s1", title: "PR #12 · Fix the total (T-3)", status: "starting" },
    checkout: { path: "/w/shop/.claude/worktrees/pr", commit },
    ticket: { id: "t3", key: "T-3" },
  });
});

it("shows the session on its PR and no other, after a restart too, until it is removed", async () => {
  await boot();
  // The folder may be on the PR's own branch: the PR is the same, that it is a review is news.
  early = "fix-total";
  await start();
  expect(events.filter((e) => e.type === "pulls.matches" && e.id === "s1").at(-1)).toMatchObject({
    prs: [12],
    review: { commit: expect.any(String) },
  });
  // The project folder's branch, which has a PR of its own.
  await session("s1", "main-work");
  await session("s9", "main-work");
  expect(await prsOf("s1")).toEqual([12]);
  expect(await prsOf("s9")).toEqual([13]);
  const { pr } = await run<PrDetail>("pulls.pullRequest", { number: 12 });
  const review = { commit: pr.headOid, startedAt: expect.any(String) };
  expect(events.filter((e) => e.type === "pulls.matches" && e.id === "s1").at(-1)).toMatchObject({
    prs: [12],
    review,
  });
  expect((await run("pulls.forSession", { sessionId: "s1" })).review).toEqual(review);

  await stopFeature();
  listed = [sessionOn("s1", "main-work"), sessionOn("s9", "main-work")];
  await boot();
  const { matches } = await run("pulls.forProject", {});
  expect(matches.filter((m: { on: string }) => m.on === "session")).toEqual([
    { on: "session", id: "s1", prs: [12], review },
    { on: "session", id: "s9", prs: [13], review: null },
  ]);

  await hear({ type: "sessions.removed", id: "s1" });
  await session("s1", "main-work");
  expect(await prsOf("s1")).toEqual([13]);
});

it("forgets a session removed while pulls was off", async () => {
  await boot();
  await start();
  await stopFeature();
  await boot();
  await session("s1", "main-work");
  expect(await prsOf("s1")).toEqual([13]);
});

it("finds the session on a PR opened since the last poll", async () => {
  await boot();
  github.open(REPO, { number: 99, head: "just-now", title: "New" });
  await start({ number: 99 });
  await session("s1", "main-work");
  const { matches } = await run("pulls.forProject", {});
  expect(matches.find((m: { id: string }) => m.id === "s1")).toMatchObject({ prs: [99] });
});

it("starts nothing when the code can't be had, and starts without it when asked", async () => {
  await boot();
  broken.fetch = "no network";
  await expect(start()).rejects.toThrow(/code couldn't be checked out: no network/);
  expect(made("sessions.start")).toEqual([]);
  const out = await start({ checkout: false });
  expect(out.checkout).toBeNull();
  expect(made("sessions.start")[0]!.input.prompt).toContain("isn't checked out");
});

it("starts without the code while workspaces is off, fetching nothing", async () => {
  on.delete("workspaces.checkout");
  await boot();
  expect((await start()).checkout).toBeNull();
  expect(fetched).toEqual([]);
});

it("guesses no ticket when two show the PR, and lives with a refused link or name", async () => {
  github.open(REPO, { number: 14, head: "t-3-and-t-4", title: "Both" });
  tickets.push({ id: "t4", projectId: "p1", key: "T-4", category: "open" });
  await boot();
  expect((await start({ number: 14 })).ticket).toBeNull();
  expect(made("tickets.link")).toEqual([]);

  broken["tickets.link"] = "on another ticket";
  broken["sessions.rename"] = "no";
  broken["workspaces.holdCheckout"] = "no";
  expect(await start()).toMatchObject({ session: { id: "s2" }, ticket: null });
});

it("stays the agent's when an agent starts one: every call as an agent, with no brief", async () => {
  await boot();
  calls = [];
  await start({}, agent);
  const mine = calls.filter((c) => /^(sessions|workspaces|tickets\.link)/.test(c.name));
  expect(mine.length).toBeGreaterThan(3);
  expect(new Set(mine.map((c) => c.caller))).toEqual(new Set(["agent"]));
  // sessions.start refuses a brief or bound verbs from an agent: it drafts, or proposes
  // through its own pulls write switch.
  const { briefs, boundVerbs, prompt } = made("sessions.start")[0]!.input;
  expect([briefs, boundVerbs]).toEqual([undefined, undefined]);
  expect(prompt).toMatch(/Draft each finding/);
  expect(prompt).toMatch(/pulls_propose, when your tools have it/);
});
