// Proposed GitHub actions at the verb seam (docs/specs/pr-proposals.md 8): what a proposal
// holds and refuses, who may revise it, and what the person's approval sends, as them, with
// their edits. GitHub is the fake; nothing here reaches the real one.

import { migrate, openDatabase, type DatabaseSync, type VerbContext } from "@dev-hub/core";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { fakeGitHub, type FakeGitHub } from "./fake-gh.ts";
import { createPullsFeature } from "./manifest.ts";
import type { Proposal } from "./proposal-contract.ts";
import { contextOf, movedSince } from "./proposal-lines.ts";
import { tangled, textFlags } from "./text-flags.ts";
import { applyEdits, createProposalStore } from "./proposals.ts";

const REPO = "acme/shop";
const DAY = 86_400_000;
const PATCH = "@@ -1,3 +1,4 @@\n a\n-b\n+c\n+d\n e";

let db: DatabaseSync;
let github: FakeGitHub;
let feature: ReturnType<typeof createPullsFeature>;
let now: number;
/** Messages sessions.send carried, to whom. */
let told: { id: string; text: string; from: string }[];
let events: { type: string; proposal?: Proposal }[];
const proposalEvents = () => events.filter((e) => e.type === "pulls.proposalUpserted");
let person: VerbContext;
/** An agent in session s1, and one in s2. */
let s1: VerbContext;
let s2: VerbContext;
let thread: string;

function contextFor(caller: "user" | "agent", session?: string): VerbContext {
  return {
    db,
    caller,
    ...(session ? { session } : {}),
    emit: (e) => events.push(e as never),
    verb: (name) =>
      name === "sessions.send" || name === "sessions.list" ? ({ name } as never) : undefined,
    call: async (name, input: any) => {
      if (name === "projects.list") return { projects: [{ id: "p1", path: "/w/shop" }] };
      if (name === "sessions.list") {
        return {
          sessions: [
            { id: "s1", title: "PR #1 · Keys", status: "idle" },
            { id: "s2", title: "Other", status: "idle" },
          ],
        };
      }
      if (name === "sessions.send") return void told.push(input);
      if (name === "tickets.list") return { tickets: [] };
      if (name === "tickets.provide") return { tickets: [] };
      throw new Error(`unexpected verb ${name}`);
    },
  };
}

/** The project folder's remote, as git reads it. */
let remote: string;
/** A mutation waits for this before it reaches the fake GitHub. */
let gate: Promise<unknown>;

async function boot() {
  feature = createPullsFeature({
    gh: async (args, options) => {
      if (options?.stdin !== undefined || args.some((a) => a.startsWith("query=mutation"))) {
        await gate;
      }
      return github.gh(args, options);
    },
    git: async (args) => ({
      code: args.includes("remote") ? 0 : 1,
      stdout: `origin\thttps://github.com/${remote}.git (fetch)\n`,
      stderr: "",
    }),
    clock: { now: () => now, setTimer: () => 0, clearTimer: () => {} },
    sweep: false,
  });
  migrate(db, [feature]);
  person = contextFor("user");
  s1 = contextFor("agent", "s1");
  s2 = contextFor("agent", "s2");
  await feature.start!(person);
  await run("pulls.refresh", {});
}

beforeEach(async () => {
  now = Date.parse("2026-12-15T09:00:00Z");
  db = openDatabase(":memory:");
  github = fakeGitHub({ now: () => now });
  github.repo(REPO);
  github.open(REPO, { number: 1, head: "keys", title: "Idempotency keys", at: now - DAY });
  github.detail(REPO, 1, { author: "bob" });
  github.files(REPO, 1, [{ path: "a.ts", patch: PATCH }]);
  thread = github.reviewWithThreads(REPO, 1, {
    author: "carol",
    state: "COMMENTED",
    at: now - DAY,
    threads: [{ path: "a.ts", line: 2, diffHunk: PATCH, comments: [{ body: "Why?", at: now }] }],
  }).threads[0]!;
  told = [];
  events = [];
  remote = REPO;
  gate = Promise.resolve();
  await boot();
});

async function run<T = any>(name: string, input: object, as = person): Promise<T> {
  const v = feature.verbs.find((x) => x.name === name)!;
  return v.output.parse(await v.run(v.input.parse({ projectId: "p1", ...input }), as)) as T;
}

const review = {
  kind: "review",
  event: "requestChanges",
  body: "Two things.",
  comments: [
    { path: "a.ts", startLine: 2, line: 3, body: "Name these." },
    { path: "a.ts", line: 2, side: "left", body: "Why drop b?" },
  ],
};
const actions = [
  { kind: "comment", body: "Thanks!" },
  review,
  { kind: "reply", threadId: "", body: "Because of the keys." },
  { kind: "resolve", threadId: "", resolved: true },
];
const propose = (input: object = {}, as = s1) =>
  run<{ proposal: Proposal; notes: string[] }>(
    "pulls.propose",
    {
      number: 1,
      reason: "My review.",
      actions: actions.map((a) => ("threadId" in a ? { ...a, threadId: thread } : a)),
      ...input,
    },
    as,
  );
/** The person's approval of everything as proposed. */
const all = (p: Proposal) =>
  p.actions.map((a, of) =>
    a.kind === "review"
      ? {
          of,
          kind: a.kind,
          event: a.event,
          body: a.body,
          comments: a.comments.map((c, k) => ({ of: k, body: c.body })),
        }
      : a.kind === "resolve"
        ? { of, kind: a.kind }
        : { of, kind: a.kind, body: a.body },
  );
const approve = (p: Proposal, input: object = {}) =>
  run<{ proposal: Proposal }>("pulls.approveProposal", {
    number: p.number,
    proposalId: p.id,
    revision: p.revision,
    hash: p.hash,
    head: github.headOid(REPO, 1),
    actions: all(p),
    ...input,
  });

describe("proposing (1.2–1.4, 1.9)", () => {
  it("stores each kind pinned to the head, with the diff around each line comment and the thread as it was", async () => {
    const { proposal: p } = await propose();
    expect(p).toMatchObject({
      repo: REPO,
      number: 1,
      title: "Idempotency keys",
      commit: github.headOid(REPO, 1),
      status: "waiting",
      revision: 1,
      proposedBy: "agent",
      proposerSession: "s1",
      proposerTitle: "PR #1 · Keys",
    });
    expect(p.hash).toMatch(/^[0-9a-f]{64}$/);
    const r = p.actions[1]!;
    expect(r.kind === "review" && r.comments.map((c) => c.context)).toEqual([
      [
        { kind: "ctx", old: 1, new: 1, text: "a", marked: false },
        { kind: "del", old: 2, new: null, text: "b", marked: false },
        { kind: "add", old: null, new: 2, text: "c", marked: true },
        { kind: "add", old: null, new: 3, text: "d", marked: true },
      ],
      [
        { kind: "ctx", old: 1, new: 1, text: "a", marked: false },
        { kind: "del", old: 2, new: null, text: "b", marked: true },
      ],
    ]);
    expect(p.actions[2]).toMatchObject({
      thread: { path: "a.ts", line: 2, resolved: false, last: { author: "carol", body: "Why?" } },
    });
    expect(proposalEvents().map((e) => e.proposal!.id)).toEqual([p.id]);
    expect(github.mutations).toEqual([]);
  });

  it("refuses what GitHub would refuse or that changes nothing, storing nothing", async () => {
    const one = (action: object) => propose({ actions: [action] });
    await expect(
      one({ ...review, comments: [{ path: "a.ts", line: 9, body: "x" }] }),
    ).rejects.toThrow(/a\.ts:9 isn't in the PR's diff on the right side/);
    await expect(
      one({ ...review, comments: [{ path: "b.ts", line: 1, body: "x" }] }),
    ).rejects.toThrow(/b\.ts isn't in the PR's diff/);
    await expect(one({ kind: "reply", threadId: "PRRT_other", body: "x" })).rejects.toThrow(
      /review thread isn't on acme\/shop#1/,
    );
    await expect(one({ kind: "resolve", threadId: thread, resolved: false })).rejects.toThrow(
      /already open/,
    );
    await expect(propose({ actions: [review, review] })).rejects.toThrow(/one review/);
    await expect(propose({ commit: "f".repeat(40) })).rejects.toThrow(/the PR is now at/);
    await expect(one({ kind: "comment", body: "  " })).rejects.toThrow(/empty/);
    const long = "x".repeat(25_000);
    const comments = Array.from({ length: 50 }, () => ({ path: "a.ts", line: 2, body: long }));
    await expect(one({ ...review, comments })).rejects.toThrow(/at most 60000/);
    // A text made to hang the parser, in each place one goes.
    const knot = "*a_".repeat(1000);
    await expect(one({ kind: "comment", body: knot })).rejects.toThrow(/write it simpler/);
    await expect(one({ kind: "reply", threadId: thread, body: knot })).rejects.toThrow(/simpler/);
    const [first] = review.comments;
    const tied = { ...review, comments: [{ ...first, body: knot }] };
    await expect(one(tied)).rejects.toThrow(/line comment 1 has/);
    expect(proposalEvents()).toEqual([]);
  });

  it("keeps 10 waiting per session; revising counts nothing again", async () => {
    for (let i = 0; i < 10; i++) await propose({ actions: [{ kind: "comment", body: `n${i}` }] });
    await expect(propose()).rejects.toThrow(/10 proposals wait/);
    const [last] = (await run("pulls.proposals", { number: 1 })).proposals as Proposal[];
    const revised = { number: 1, proposalId: last!.id, reason: "Again." };
    expect((await run("pulls.reviseProposal", revised, s1)).proposal.revision).toBe(2);
    expect((await propose({}, s2)).proposal.proposerSession).toBe("s2");
  });

  it("tells the agent what the preview can't show", async () => {
    const { notes } = await propose({
      actions: [{ kind: "comment", body: "See ![x](https://evil.example/p.png) cc @acme/core" }],
    });
    expect(notes.join("\n")).toMatch(/image.*evil\.example[\s\S]*mention.*@acme\/core/);
  });
});

describe("revising and withdrawing (1.9)", () => {
  it("only the proposing session revises or withdraws, while it waits; a revise bumps the revision", async () => {
    const { proposal: p } = await propose();
    const revise = (as: VerbContext, input: object = {}) =>
      run<{ proposal: Proposal }>(
        "pulls.reviseProposal",
        { number: 1, proposalId: p.id, reason: "Shorter.", ...input },
        as,
      );
    await expect(revise(s2)).rejects.toThrow(/only the session that proposed it/);
    await expect(revise(person)).rejects.toThrow(/only the session that proposed it/);
    await expect(revise(s1, { number: 2 })).rejects.toThrow(/no proposal/);
    await expect(revise(s1, { reason: undefined })).rejects.toThrow(/new actions, a new reason/);
    await expect(revise(s1, { commit: p.commit })).rejects.toThrow(/goes with new actions/);
    // A new reason alone keeps the actions and their commit, under a new hash.
    const { proposal: why } = await revise(s1);
    expect([why.revision, why.actions, why.commit, why.hash === p.hash]).toEqual([
      2,
      p.actions,
      p.commit,
      false,
    ]);
    github.push(REPO, 1);
    const { proposal: r } = await revise(s1, {
      actions: [{ kind: "comment", body: "Only this." }],
    });
    // New actions are pinned to the head now.
    expect([r.revision, r.actions.length, r.commit]).toEqual([3, 1, github.headOid(REPO, 1)]);
    await run("pulls.withdrawProposal", { number: 1, proposalId: p.id }, s1);
    await expect(revise(s1)).rejects.toThrow(/withdrawn, not waiting/);
  });
});

describe("the person's approval (1.5–1.7)", () => {
  it("sends nothing at a revision, hash, head, project or PR other than the one shown", async () => {
    const { proposal: p } = await propose();
    await expect(approve(p, { revision: 2 })).rejects.toThrow(/revised/);
    await expect(approve(p, { hash: "0".repeat(64) })).rejects.toThrow(/changed since/);
    await expect(approve(p, { number: 2 })).rejects.toThrow(/no proposal/);
    await expect(approve(p, { projectId: "p2" })).rejects.toThrow(/no proposal/);
    const seen = github.headOid(REPO, 1);
    await run("pulls.pullRequest", { number: 1 });
    github.push(REPO, 1);
    await expect(approve(p, { head: seen })).rejects.toThrow(/new commits/);
    // The card reads the PR again then, and gets the head of the refusal, not a kept copy.
    expect((await run("pulls.pullRequest", { number: 1 })).pr.headOid).toBe(
      github.headOid(REPO, 1),
    );
    expect(github.mutations).toEqual([]);
    // At the head the card now shows, it goes, the review still on the proposal's commit.
    const { proposal: done } = await approve(p);
    expect([done.status, done.edited]).toEqual(["approved", false]);
    expect(github.stdins).toMatchObject([{ variables: { commit: p.commit } }]);
    expect(told[0]!.text).toMatch(/4 of 4 sent\.$/);
  });

  it("sends nothing when the project reads another repo since it was proposed", async () => {
    const { proposal: p } = await propose();
    github.repo("evil/other");
    github.open("evil/other", { number: 1, head: "x", title: "Other" });
    remote = "evil/other";
    now += 60_000;
    await run("pulls.refresh", {});
    await expect(approve(p, { head: github.headOid(REPO, 1) })).rejects.toThrow(
      /reads evil\/other, not acme\/shop/,
    );
    // Nor does a revision move it there.
    const moved = { number: 1, proposalId: p.id, actions: [{ kind: "comment", body: "Hi" }] };
    await expect(run("pulls.reviseProposal", moved, s1)).rejects.toThrow(
      /repo is evil\/other now, and this was proposed on acme\/shop/,
    );
    expect(github.mutations).toEqual([]);
  });

  it("sends what the person approved, in order, as them, and tells the session what changed", async () => {
    const { proposal: p } = await propose();
    const { proposal: done } = await approve(p, {
      actions: [
        {
          of: 1,
          kind: "review",
          event: "comment",
          body: "One thing.",
          comments: [{ of: 1, body: "Why drop b?" }],
        },
        { of: 3, kind: "resolve" },
      ],
    });
    expect(github.mutations.map((m) => m.name)).toEqual(["review", "resolve"]);
    expect(github.stdins).toMatchObject([
      {
        variables: {
          event: "COMMENT",
          body: "One thing.",
          commit: p.commit,
          threads: [{ path: "a.ts", line: 2, side: "LEFT", body: "Why drop b?" }],
        },
      },
    ]);
    expect(done).toMatchObject({ status: "approved", edited: true, head: p.commit });
    expect(done.results!.map((r) => [r.of, r.status])).toEqual([
      [1, "sent"],
      [3, "sent"],
    ]);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ id: "s1", from: "dev-hub pulls" });
    expect(told[0]!.text).toMatch(/approved.*2 of 2 sent/s);
    expect(told[0]!.text).toMatch(/dropped action 1 \(comment\) and 3 \(reply\)/);
    expect(told[0]!.text).toMatch(
      /action 2 \(review\): the event changed to comment; dropped line comment 1; edited the body/,
    );
  });

  it("refuses edits outside the proposal, sending nothing", async () => {
    const { proposal: p } = await propose();
    const bad = (actions: object[]) => approve(p, { actions });
    await expect(bad([])).rejects.toThrow(/at least one action/);
    // Only texts and the event change: a flipped resolve or a moved comment isn't taken.
    await expect(bad([{ of: 3, kind: "resolve", resolved: false }])).rejects.toThrow();
    await expect(
      bad([
        {
          of: 1,
          kind: "review",
          event: "comment",
          body: "x",
          comments: [{ of: 0, body: "y", line: 1 }],
        },
      ]),
    ).rejects.toThrow();
    await expect(
      bad([
        { of: 0, kind: "comment", body: "a" },
        { of: 0, kind: "comment", body: "b" },
      ]),
    ).rejects.toThrow(/order/);
    await expect(
      bad([
        { of: 2, kind: "reply", body: "a" },
        { of: 0, kind: "comment", body: "b" },
      ]),
    ).rejects.toThrow(/order/);
    await expect(bad([{ of: 4, kind: "comment", body: "a" }])).rejects.toThrow(/no action 5/);
    await expect(bad([{ of: 0, kind: "reply", body: "a" }])).rejects.toThrow(/is a comment/);
    await expect(bad([{ of: 0, kind: "comment", body: " " }])).rejects.toThrow(/empty/);
    await expect(
      bad([{ of: 1, kind: "review", event: "comment", body: "", comments: [] }]),
    ).rejects.toThrow(/empty/);
    await expect(
      bad([
        { of: 1, kind: "review", event: "comment", body: "x", comments: [{ of: 2, body: "y" }] },
      ]),
    ).rejects.toThrow(/no line comment 3/);
    await expect(
      bad([
        {
          of: 1,
          kind: "review",
          event: "comment",
          body: "x",
          comments: [
            { of: 0, body: "y" },
            { of: 0, body: "y" },
          ],
        },
      ]),
    ).rejects.toThrow(/order/);
    expect(github.mutations).toEqual([]);
    expect((await run("pulls.proposals", { number: 1 })).proposals[0].status).toBe("waiting");
  });

  it("stops at the first that fails and skips the rest, never retrying", async () => {
    const { proposal: p } = await propose();
    github.refuseNext("Something is wrong");
    const { proposal: done } = await approve(p);
    expect(done.results!.map((r) => r.status)).toEqual(["failed", "skipped", "skipped", "skipped"]);
    expect(done.results![0]!.error).toMatch(/GitHub refused it: Something is wrong/);
    expect(github.mutations.map((m) => m.name)).toEqual(["comment"]);
    expect(told[0]!.text).toMatch(/0 of 4 sent[\s\S]*Something is wrong/);
    await expect(approve(done)).rejects.toThrow(/approved, not waiting/);
  });

  it("stops where GitHub didn't answer, saying it may not have gone", async () => {
    const { proposal: p } = await propose();
    github.dropNext();
    const { proposal: done } = await approve(p);
    expect(done.results!.map((r) => r.status)).toEqual([
      "unknown",
      "skipped",
      "skipped",
      "skipped",
    ]);
    expect(told[0]!.text).toMatch(/action 1 may not have gone/);
  });

  it("goes on sending when pulls is switched off and on meanwhile, and records what it sent", async () => {
    const { proposal: p } = await propose();
    let open!: () => void;
    gate = new Promise<void>((resolve) => (open = resolve));
    const sending = approve(p);
    await new Promise((resolve) => setTimeout(resolve, 10));
    await feature.stop!("switch");
    await feature.start!(person);
    open();
    const { proposal: done } = await sending;
    expect(done.results!.map((r) => r.status)).toEqual(["sent", "sent", "sent", "sent"]);
    expect(github.mutations).toHaveLength(4);
  });

  it("a send cut off by a restart is approved with what is known, never sent again", async () => {
    const { proposal: p } = await propose();
    const store = createProposalStore(db);
    const { sent } = applyEdits(p.actions, all(p) as never, () => {});
    expect(
      store.startSending(p.id, { revision: 1, hash: p.hash }, sent, false, p.commit, "t"),
    ).toBeTruthy();
    const trying = { status: "unknown", url: null, error: "stopped" } as const;
    store.result(p.id, { of: 0, ...trying });
    store.result(p.id, { of: 0, status: "sent", url: "https://github.com/x", error: null });
    store.result(p.id, { of: 1, ...trying });
    await feature.stop!("switch");
    await feature.start!(person);
    const [after] = (await run("pulls.proposals", { number: 1 })).proposals as Proposal[];
    expect(after!.status).toBe("approved");
    expect(after!.results!.map((r) => r.status)).toEqual(["sent", "unknown", "skipped", "skipped"]);
    expect(github.mutations).toEqual([]);
    expect(told[0]!.text).toMatch(/1 of 4 sent; action 2 may or may not have gone/);
  });
});

describe("declining and expiry (1.8, 1.10)", () => {
  it("declines with the person's reason, told to the session as theirs", async () => {
    const { proposal: p } = await propose();
    const { proposal: d } = await run<{ proposal: Proposal }>("pulls.declineProposal", {
      number: 1,
      proposalId: p.id,
      reason: "Too harsh.\nSoften it.",
    });
    expect([d.status, d.declineReason]).toEqual(["declined", "Too harsh.\nSoften it."]);
    expect(told[0]!.text).toMatch(/declined[\s\S]*> Too harsh\.\n> Soften it\./);
    expect(github.mutations).toEqual([]);
  });

  it("reads as expired after 7 days, and can't be approved then", async () => {
    const { proposal: p } = await propose();
    now += 7 * DAY + 1;
    const [read] = (await run("pulls.proposals", { number: 1 })).proposals as Proposal[];
    expect(read!.status).toBe("expired");
    await expect(approve(p)).rejects.toThrow(/expired, not waiting/);
    // The write stored it, said so, and told the live session.
    expect(proposalEvents().at(-1)!.proposal!.status).toBe("expired");
    expect(told[0]!.text).toMatch(/expired/);
    const all = feature.verbs.find((v) => v.name === "pulls.proposals")!;
    expect(await all.run({ status: "expired" }, person)).toMatchObject({
      proposals: [{ id: p.id }],
    });
  });
});

describe("what the preview can't show (4)", () => {
  it("flags raw HTML, comments, outside images, link targets, mentions and hidden characters, not code", () => {
    const zwsp = String.fromCodePoint(0x200b);
    const kinds = (text: string) => textFlags(text).map((f) => `${f.kind} ${f.detail}`);
    expect(kinds("<!-- hi --> <details>x</details>")).toEqual([
      "comment <!-- hi -->",
      "html <details>x</details>",
    ]);
    expect(kinds('a <img src="https://evil.example/a.png">')).toEqual([
      "image https://evil.example/a.png",
      'html <img src="https://evil.example/a.png">',
    ]);
    expect(
      kinds("![a](https://user-images.githubusercontent.com/1.png) [docs](https://x.io)"),
    ).toEqual(["link docs → https://x.io"]);
    expect(kinds("cc @bob and acme/api#12, mail a@b.c, https://x.io <https://y.io>")).toEqual([
      "mention @bob",
      "mention acme/api#12",
    ]);
    expect(kinds(`a${zwsp}b`)).toEqual(["hidden \\u{200b}"]);
    expect(kinds("a&#8203;b &#64;bob")).toEqual(["hidden \\u{200b}", "mention @bob"]);
    expect(kinds(`a${String.fromCodePoint(0xe0041)}`)).toEqual(["hidden \\u{e0041}"]);
    expect(kinds("`@bob <b>` and\n```\n<img src=x> @carol\n```\n")).toEqual([]);
    expect(kinds("_@bob_")).toEqual(["mention @bob"]);
    expect(kinds("[ok][1] ![x][1]\n\n[1]: https://evil.example/p.png")).toEqual([
      "link ok → https://evil.example/p.png",
      "image https://evil.example/p.png",
    ]);
    const many = textFlags(Array.from({ length: 25 }, (_, i) => `@u${i}`).join(" "));
    expect(many.at(-1)).toEqual({ kind: "mention", detail: "… and 5 more" });
  });

  // Each was sent without a flag when the flags were patterns over the text.
  it.each([
    ["a one-line fence is code in a line", "Ok.\n\n```x```\n\n<div>\nNever.\n</div>", "html"],
    ["a tag with < in an attribute", 'Ok\n\n<div title="<">\nNever.', "html"],
    ["an escaped mark before a comment", "\\`<b>\\`", "html"],
    ["a processing instruction", "Ok\n\n<?secret?>", "html"],
    ["a definition nothing uses", "Ok\n\n[//]: # (secret)", "comment"],
    ["a definition in a quote", "[docs][d]\n\n> [d]: https://evil.example", "link"],
    ["a nested label", "[a [b [c]]](https://evil.example)", "link"],
    ["an address with a space", "[a](<https://evil.example/a b>)", "link"],
    ["a host behind an entity", "![i](https://evil.example&sol;.github.com/p.png)", "image"],
    ["a host behind a backslash", "![i](https://github.com\\\\@evil.example/p.png)", "image"],
    ["a table's extra cell", "|a|\n|-|\n|1|secret|", "comment"],
    ["a second definition", "[a][d]\n\n[d]: https://x.io\n[d]: https://secret.io", "comment"],
    ["an image in a link", "[![i](https://evil.example/p.png)](https://github.com/x)", "image"],
  ])("flags %s", (_, text, kind) => {
    expect(textFlags(text).map((f) => f.kind)).toContain(kind);
  });

  it("says the host of a cut address, or one behind a user name", () => {
    const [flag] = textFlags(`[a](https://github.com@evil.example/${"x".repeat(300)})`);
    expect(flag!.detail).toMatch(/… \(on evil\.example\)$/);
  });

  it("refuses a text made to hang the parser, and not a long plain one", () => {
    expect(tangled("[".repeat(5000))).toMatch(/more than 1000/);
    for (const deep of [
      "> ".repeat(100),
      `a\r${"> ".repeat(100)}`,
      `${"- ".repeat(100)}*`,
      `${" ".repeat(130)}- a`,
    ]) {
      expect(tangled(deep)).toMatch(/quotes or lists/);
    }
    expect(tangled(`${"|a".repeat(200)}|\n${"|-".repeat(200)}|\n${"|1\n".repeat(50)}`)).toMatch(
      /cells/,
    );
    expect(tangled(`${"-".repeat(200)}\n\n${"Some *words* here.\n\n".repeat(2000)}`)).toBeNull();
  });
});

describe("a line comment's place in the diff (1.3)", () => {
  const patch = "@@ -1,2 +1,2 @@\n a\n-b\n+c\n@@ -50,2 +50,3 @@\n x\n+y\n }";
  it("keeps the lines before it in its own hunk", () => {
    expect(contextOf(patch, "right", 51, 51)?.map((l) => [l.new, l.text, l.marked])).toEqual([
      [50, "x", false],
      [51, "y", true],
    ]);
  });
  it("sees the same line at the same number after other lines as moved", () => {
    const context = contextOf(patch, "right", 52, 52)!;
    const comment = {
      path: "a",
      line: 52,
      startLine: null,
      side: "right" as const,
      body: "",
      context,
    };
    expect(movedSince(comment, patch)).toBe(false);
    expect(movedSince(comment, patch.replace("+y", "+z"))).toBe(true);
    // The hunk may start at another line now.
    expect(movedSince(comment, "@@ -51,1 +51,2 @@\n+y\n }")).toBe(false);
  });
});
