// The pull request and workspace item kinds, the removeWorkspace action and preset 4
// (docs/specs/triggers.md 2, 6, 15; ADR 0015; slice 6). The stand-ins are in harness.ts.

import { describe, expect, it } from "vite-plus/test";
import { boot, HOUR, MIN } from "./harness.ts";

const FAILING = {
  kind: "pull",
  name: "Failing PRs",
  conditions: [{ on: "checks", is: "failing" }],
  heldForMin: 10,
  actions: [{ type: "notify", text: "{pull.title} #{pull.number} is failing" }],
};
const READY = {
  kind: "workspace",
  name: "Clean up",
  conditions: [
    { on: "ready", is: "yes" },
    { on: "session", is: "none" },
  ],
  heldForMin: 10,
  actions: [
    { type: "removeWorkspace" },
    { type: "comment", text: "Workspace: {workspace.report}" },
  ],
};

describe("the pull request kind", () => {
  it("fires once when a PR's checks have failed for the held-for time, and again after a pass", async () => {
    const h = await boot({ pulls: true });
    const pr = h.pr({ checks: { state: "running" } });
    const t = await h.running(FAILING);
    h.changePr(pr, { checks: { state: "failing" } });
    await h.settle();
    await h.time.advance(9 * MIN);
    expect(await h.runs(t)).toEqual([]);
    await h.time.advance(MIN);
    expect(await h.runs(t)).toMatchObject([
      { itemKind: "pull", itemId: `o/app#${pr.number}`, outcome: "done" },
    ]);
    h.changePr(pr, { title: "renamed" });
    await h.settle();
    await h.time.advance(HOUR);
    expect(await h.runs(t)).toHaveLength(1);
    h.changePr(pr, { checks: { state: "passing" } });
    await h.settle();
    h.changePr(pr, { checks: { state: "failing" } });
    await h.settle();
    await h.time.advance(10 * MIN);
    expect(await h.runs(t)).toHaveLength(2);
    const texts = (await h.call("triggers.list", { projectId: "p1" })).notices.map(
      (n: any) => n.text,
    );
    expect(texts).toHaveLength(2);
    expect(texts.join("|")).toMatch(/renamed #\d+ is failing/);
  });

  it("knows previous.state and the ticket's category only for a single matched ticket", async () => {
    const h = await boot({ pulls: true });
    const solo = h.ticket({ category: "done", state: "done" });
    const a = h.ticket({ category: "done", state: "done" });
    const b = h.ticket({ category: "done", state: "done" });
    const pr1 = h.pr({ state: "open" });
    const pr2 = h.pr({ state: "open" });
    h.w.prMatches.push(
      { projectId: "p1", ticketId: solo.id, prs: [pr1.number] },
      { projectId: "p1", ticketId: a.id, prs: [pr2.number] },
      { projectId: "p1", ticketId: b.id, prs: [pr2.number] },
    );
    const t = await h.running({
      kind: "pull",
      name: "Merged",
      conditions: [
        { on: "previous.state", is: "open" },
        { on: "state", is: "merged" },
        { on: "ticket.category", is: "done" },
      ],
      heldForMin: 0,
      actions: [{ type: "notify", text: "{ticket.key} merged" }],
    });
    h.changePr(pr1, { state: "merged" });
    h.changePr(pr2, { state: "merged" });
    await h.settle();
    expect((await h.runs(t)).map((r) => r.itemId)).toEqual([`o/app#${pr1.number}`]);
    expect((await h.call("triggers.list", { projectId: "p1" })).notices[0].text).toBe(
      `${solo.key} merged`,
    );
  });

  it("comments on its matched ticket and skips with a note without one; moves and stops through the ticket", async () => {
    const h = await boot({ pulls: true });
    const { ticket, session } = h.work("idle");
    const withTicket = h.pr({ attention: "readyToMerge" });
    const alone = h.pr({ attention: "readyToMerge" });
    h.w.prMatches.push({ projectId: "p1", ticketId: ticket.id, prs: [withTicket.number] });
    const t = await h.running({
      kind: "pull",
      name: "Ready",
      conditions: [{ on: "attention", is: "readyToMerge" }],
      heldForMin: 0,
      actions: [
        { type: "comment", text: "PR {pull.number} is ready" },
        { type: "moveTicket", state: "review" },
        { type: "stopSessions" },
      ],
    });
    await h.settle();
    const runs = await h.runs(t);
    expect(runs).toHaveLength(2);
    const mine = runs.find((r) => r.itemId === `o/app#${withTicket.number}`)!;
    expect(mine.actions.map((a: any) => a.outcome)).toEqual(["done", "done", "done"]);
    expect(h.w.comments).toMatchObject([
      { input: { ticketId: ticket.id, text: `PR ${withTicket.number} is ready` } },
    ]);
    expect(h.w.moves).toMatchObject([{ ticketId: ticket.id, state: "review" }]);
    expect(h.w.stops.map((s) => s.id)).toEqual([session.id]);
    const other = runs.find((r) => r.itemId === `o/app#${alone.number}`)!;
    expect(other.actions[0]).toMatchObject({
      outcome: "skipped",
      note: expect.stringMatching(/no ticket/),
    });
  });

  it("leaves what it knew alone when GitHub can't be read", async () => {
    const h = await boot({ pulls: true });
    const pr = h.pr({ checks: { state: "failing" } });
    const t = await h.running({ ...FAILING, heldForMin: 0 });
    await h.settle();
    expect(await h.runs(t)).toHaveLength(1);
    h.w.failPulls = true;
    h.changePr(pr, { title: "x" });
    await h.settle();
    h.w.failPulls = false;
    h.changePr(pr, { title: "y" });
    await h.settle();
    expect(await h.runs(t)).toHaveLength(1);
  });

  it("is in the catalogue with its subjects, and an unknown value is refused", async () => {
    const h = await boot({ pulls: true });
    const cat = await h.call("triggers.catalogue", { projectId: "p1" });
    const pull = cat.kinds.find((k: any) => k.kind === "pull");
    expect(pull.subjects.map((s: any) => s.name)).toEqual([
      "state",
      "checks",
      "review",
      "attention",
      "ticket.category",
      "previous.state",
      "previous.checks",
    ]);
    expect(pull.subjects.find((s: any) => s.name === "attention").values).toEqual([
      "reviewRequested",
      "changesRequested",
      "checksFailing",
      "readyToMerge",
      "none",
    ]);
    await expect(
      h.create({ ...FAILING, conditions: [{ on: "checks", is: "red" }] }),
    ).rejects.toThrow();
  });
});

describe("the workspace kind and removeWorkspace", () => {
  it("removes a ready workspace after the held-for time and comments the report", async () => {
    const h = await boot({ workspaces: true });
    const done = h.ticket({ category: "done", state: "done" });
    const w = h.workspace({ ticketId: done.id });
    const t = await h.running(READY);
    await h.time.advance(9 * MIN);
    expect(h.w.removals).toEqual([]);
    await h.time.advance(MIN);
    expect(h.w.removals).toEqual([{ workspaceId: w.id, requireMerged: true, caller: "user" }]);
    expect(h.w.comments).toMatchObject([
      {
        from: "triggers",
        input: { ticketId: done.id, text: `Workspace: removed worktree ${w.path}` },
      },
    ]);
    expect(await h.runs(t)).toMatchObject([
      {
        outcome: "done",
        itemKind: "workspace",
        actions: [
          { type: "removeWorkspace", note: `removed worktree ${w.path}` },
          { type: "comment" },
        ],
      },
    ]);
  });

  it("leaves a custom workspace alone while worktreeOnly is on; takes it with both options off", async () => {
    const h = await boot({ workspaces: true });
    const w = h.workspace({ kind: "custom", merged: null });
    const t = await h.running({
      ...READY,
      heldForMin: 0,
      actions: [{ type: "removeWorkspace" }],
    });
    await h.settle();
    expect(h.w.removals).toEqual([]);
    expect(await h.runs(t)).toMatchObject([
      {
        outcome: "skipped",
        actions: [{ outcome: "skipped", note: expect.stringMatching(/custom/) }],
      },
    ]);
    const loose = await h.running({
      ...READY,
      name: "Loose",
      heldForMin: 0,
      actions: [{ type: "removeWorkspace", worktreeOnly: false, requireMerged: false }],
    });
    await h.settle();
    expect(h.w.removals).toEqual([{ workspaceId: w.id, requireMerged: false, caller: "user" }]);
    expect(await h.runs(loose)).toMatchObject([{ outcome: "done" }]);
  });

  it("records the verb's refusal as the action's failure and keeps the item", async () => {
    const h = await boot({ workspaces: true });
    h.workspace();
    h.w.refuseRemove = "its branch isn't merged into main";
    const t = await h.running({ ...READY, heldForMin: 0 });
    await h.settle();
    expect(await h.runs(t)).toMatchObject([
      {
        outcome: "failed",
        actions: [
          { outcome: "failed", note: "its branch isn't merged into main" },
          { type: "comment", outcome: "skipped" },
        ],
      },
    ]);
    expect(h.w.workspaces).toHaveLength(1);
  });

  it("is the person's: class yours, in the hash, and an all-projects trigger needs the opt-in", async () => {
    const h = await boot({ workspaces: true });
    const cat = await h.call("triggers.catalogue", { projectId: "p1" });
    expect(cat.actions.find((a: any) => a.type === "removeWorkspace").class).toBe("yours");
    await expect(h.create({ ...READY, projectId: null })).rejects.toThrow(/opt-in/);
    const all = await h.create({ ...READY, projectId: null, allowYoursAll: true });
    expect(all.projectId).toBeNull();
    const t = await h.create(READY);
    expect(t.actions[0]).toMatchObject({ requireMerged: true, worktreeOnly: true });
    const looser = await h.create({
      ...READY,
      name: READY.name,
      actions: [{ type: "removeWorkspace", requireMerged: false }, READY.actions[1]],
    });
    expect(looser.definitionHash).not.toBe(t.definitionHash);
  });

  it("checks the workspaces every 10 minutes while a trigger needs them, and not otherwise", async () => {
    const h = await boot({ workspaces: true });
    const done = h.ticket({ category: "done", state: "done" });
    const w = h.workspace({ ticketId: done.id, merged: false, ready: false });
    await h.time.advance(30 * MIN);
    expect(h.w.workspaceLists).toBe(0);
    const t = await h.running({ ...READY, heldForMin: 0 });
    const before = h.w.workspaceLists;
    // Nothing is emitted when a branch gets merged: the check finds it.
    Object.assign(w, { merged: true, mergeOk: true, ready: true });
    await h.time.advance(10 * MIN + SETTLE);
    expect(h.w.workspaceLists).toBeGreaterThan(before);
    expect(h.w.removals).toHaveLength(1);
    expect(await h.runs(t)).toHaveLength(1);
    await h.call("triggers.setOn", { projectId: "p1", triggerId: t.id, on: false });
    await h.settleQueue();
    const seen = h.w.workspaceLists;
    await h.time.advance(HOUR);
    expect(h.w.workspaceLists).toBe(seen);
  });

  it("writes a cause row for the workspace it removes", async () => {
    const h = await boot({ workspaces: true });
    const w = h.workspace();
    await h.running({ ...READY, heldForMin: 0, actions: [{ type: "removeWorkspace" }] });
    await h.settle();
    const rows = h.db.prepare("SELECT item_kind AS k, item_id AS i FROM triggers_causes").all();
    expect(rows).toContainEqual({ k: "workspace", i: w.id });
  });

  it("a dry run says what it would remove and why it would refuse", async () => {
    const h = await boot({ workspaces: true });
    const merged = h.workspace({ ticketId: h.ticket({ category: "done", state: "done" }).id });
    const unmerged = h.workspace({ merged: false, ready: true });
    const custom = h.workspace({ kind: "custom", merged: null });
    // The plan reads mergeOk, not the pull: a merged PR with mergeOk false still skips.
    const notOk = h.workspace({ merged: false, pull: "merged", mergeOk: false });
    const t = await h.create({ ...READY, actions: [{ type: "removeWorkspace" }] });
    const out = await h.call("triggers.test", { projectId: "p1", triggerId: t.id });
    const said = Object.fromEntries(out.items.map((i: any) => [i.itemId, i.wouldDo[0]]));
    expect(said[merged.id]).toMatch(/^Remove .*stays/);
    expect(said[unmerged.id]).toMatch(/Would skip.*merged/);
    expect(said[custom.id]).toMatch(/Would skip.*custom/);
    expect(said[notOk.id]).toMatch(/Would skip.*merged/);
    const dirty = h.workspace({ changes: 3, ready: false });
    // A trigger that doesn't wait for `ready` meets it (a workspace with changes isn't ready).
    const loose = await h.create({
      ...READY,
      name: "Loose",
      conditions: [{ on: "ticket.category", is: "done" }],
      actions: [{ type: "removeWorkspace" }],
    });
    const again = await h.call("triggers.test", { projectId: "p1", triggerId: loose.id });
    expect(again.items.find((i: any) => i.itemId === dirty.id).wouldDo[0]).toBe(
      "Would ask you first: 3 files have uncommitted changes (Remove anyway or Keep in Needs you)",
    );
  });

  it("asks the person for changes, skips with the note, and skips the actions after it", async () => {
    const h = await boot({ workspaces: true });
    const done = h.ticket({ category: "done", state: "done" });
    const w = h.workspace({ ticketId: done.id, changes: 2, ready: false });
    const t = await h.running({
      ...READY,
      heldForMin: 0,
      conditions: [{ on: "ticket.category", is: "done" }],
    });
    await h.settle();
    expect(h.w.asks).toEqual([{ workspaceId: w.id, askedBy: t.name }]);
    expect(h.w.removals).toEqual([]);
    expect(h.w.comments).toEqual([]);
    expect(await h.runs(t)).toMatchObject([
      {
        outcome: "skipped",
        actions: [
          {
            type: "removeWorkspace",
            outcome: "skipped",
            note: "asked you in Needs you: 2 files with uncommitted changes",
          },
          { type: "comment", outcome: "skipped", note: "the workspace wasn't removed" },
        ],
      },
    ]);
    expect(h.w.workspaces).toHaveLength(1);
    // Asking is no failure: the trigger stays on.
    expect((await h.get(t)).state).toBe("on");
  });

  it("a kept answer is skipped with the verb's report, and nothing is asked again", async () => {
    const h = await boot({ workspaces: true });
    const done = h.ticket({ category: "done", state: "done" });
    h.workspace({ ticketId: done.id, changes: 2, ready: false });
    h.w.keptChanges = true;
    const t = await h.running({
      ...READY,
      heldForMin: 0,
      conditions: [{ on: "ticket.category", is: "done" }],
    });
    await h.settle();
    expect(await h.runs(t)).toMatchObject([
      {
        outcome: "skipped",
        actions: [
          {
            outcome: "skipped",
            note: "you chose to keep its changes; it stays until they differ",
          },
          { type: "comment", outcome: "skipped" },
        ],
      },
    ]);
    expect(h.w.asks).toEqual([]);
  });

  it("fires on the ticket's pull request, and removes a squash-merged workspace", async () => {
    const h = await boot({ workspaces: true });
    const cat = await h.call("triggers.catalogue", { projectId: "p1" });
    const preset = cat.presets.find((p: any) => p.id === "pr-merged-remove-workspace");
    expect(cat.kinds.find((k: any) => k.kind === "workspace").subjects).toContainEqual(
      expect.objectContaining({
        name: "pull",
        values: ["merged", "closed", "open", "draft", "none"],
      }),
    );
    expect(preset.draft.actions[0]).toMatchObject({ requireMerged: true, worktreeOnly: false });
    // Git says unmerged (a squash merge), the PR says merged: mergeOk, not merged, decides.
    const squashed = h.workspace({ merged: false, pull: "merged", ready: false });
    const open = h.workspace({ merged: false, pull: "open", ready: false });
    const unread = h.workspace({ merged: false, pull: null, ready: false });
    // Its ticket is still open (a sliced one): the merged PR alone doesn't take its workspace.
    const sliced = h.workspace({
      ticketId: h.ticket({ category: "open", state: "doing" }).id,
      merged: false,
      pull: "merged",
    });
    const t = await h.running({ ...preset.draft, name: preset.name, heldForMin: 0 });
    await h.settle();
    expect(h.w.removals.map((r: any) => r.workspaceId)).toEqual([squashed.id]);
    expect(await h.runs(t)).toMatchObject([{ itemId: squashed.id, outcome: "done" }]);
    expect([open.pull, unread.pull, sliced.pull]).toEqual(["open", null, "merged"]);
  });

  it("preset 4 is in the catalogue and makes a trigger that is off", async () => {
    const h = await boot({ workspaces: true });
    const cat = await h.call("triggers.catalogue", { projectId: "p1" });
    const preset = cat.presets.find((p: any) => p.id === "merged-remove-workspace");
    expect(preset.draft).toMatchObject({
      kind: "workspace",
      conditions: [
        { on: "ready", is: "yes" },
        { on: "session", is: "none" },
      ],
      heldForMin: 10,
    });
    const t = await h.create({ name: preset.name, ...preset.draft });
    expect(t.state).toBe("off");
    expect(t.actions.map((a: any) => a.type)).toEqual(["removeWorkspace", "comment"]);
  });
});

const SETTLE = 5_000;

describe("pull requests that can't be seen now", () => {
  it("treats a project with no repo as unreadable: nothing is forgotten, nothing fires again", async () => {
    const h = await boot({ pulls: true });
    const pr = h.pr({ checks: { state: "failing" } });
    const t = await h.running({ ...FAILING, heldForMin: 0 });
    await h.settle();
    expect(await h.runs(t)).toHaveLength(1);
    h.w.prRepo = null;
    h.changePr(pr, { title: "x" });
    await h.settle();
    h.w.prRepo = "o/app";
    h.changePr(pr, { title: "y" });
    await h.settle();
    expect(await h.runs(t)).toHaveLength(1);
  });

  it("keeps a PR that left the newest-50 window, and drops it 30 days on or when the repo changes", async () => {
    const h = await boot({ pulls: true });
    const pr = h.pr({ checks: { state: "failing" } });
    const t = await h.running({ ...FAILING, heldForMin: 0 });
    await h.settle();
    const seen = () =>
      h.db.prepare("SELECT item_id AS id FROM triggers_seen WHERE kind = 'pull'").all();
    h.w.prWindow.add(pr.number);
    h.changePr(h.pr(), {});
    await h.settle();
    expect(seen()).toHaveLength(2);
    h.w.prWindow.delete(pr.number);
    h.changePr(pr, { title: "back" });
    await h.settle();
    expect(await h.runs(t)).toHaveLength(1);
    h.w.prWindow.add(pr.number);
    await h.time.advance(31 * 24 * HOUR);
    h.changePr(h.pr(), {});
    await h.settle();
    expect(seen().map((r: any) => r.id)).not.toContain(`o/app#${pr.number}`);
  });

  it("measures the 30 days from when a PR was last in the list, not from its last change", async () => {
    const h = await boot({ pulls: true });
    const pr = h.pr({ checks: { state: "failing" } });
    const t = await h.running({ ...FAILING, heldForMin: 0 });
    await h.settle();
    expect(await h.runs(t)).toHaveLength(1);
    // Unchanged for 40 days, but present at every read.
    for (let day = 0; day < 40; day++) {
      await h.time.advance(24 * HOUR);
      h.changePr(h.pr(), {});
      await h.settle();
    }
    h.w.prWindow.add(pr.number);
    await h.time.advance(24 * HOUR);
    h.changePr(h.pr(), {});
    await h.settle();
    h.w.prWindow.delete(pr.number);
    await h.time.advance(24 * HOUR);
    h.changePr(pr, { title: "back" });
    await h.settle();
    expect(await h.runs(t)).toHaveLength(1);
  });

  it("hears pulls.repo and looks at the project again", async () => {
    const h = await boot({ pulls: true });
    h.pr();
    await h.running(FAILING);
    const before = h.w.pullLists;
    h.bus.emit({ type: "pulls.repo", status: { projectId: "p1", repo: "o/app" } });
    await h.settle();
    expect(h.w.pullLists).toBeGreaterThan(before);
  });

  it("drops the snapshots of a kind no trigger covers, so switching on starts clean", async () => {
    const h = await boot({ pulls: true });
    const pr = h.pr({ checks: { state: "running" } });
    const t = await h.running(FAILING);
    const count = () =>
      (h.db.prepare("SELECT count(*) AS n FROM triggers_seen WHERE kind = 'pull'").get() as any).n;
    expect(count()).toBe(1);
    await h.call("triggers.setOn", { projectId: "p1", triggerId: t.id, on: false });
    h.changePr(pr, { checks: { state: "failing" } });
    await h.settle();
    expect(count()).toBe(0);
  });
});

describe("workspace reads and removal checks", () => {
  const READ = { ...READY, heldForMin: 0, actions: [{ type: "removeWorkspace" }] };

  it("reads workspaces only for what can change them", async () => {
    const h = await boot({ workspaces: true });
    const done = h.ticket({ category: "done", state: "done" });
    h.workspace({ ticketId: done.id, merged: false, ready: false });
    await h.running(READ);
    const n = () => h.w.workspaceLists;
    let before = n();
    // Not a workspace's concern: a room, a customisation, a pull request.
    h.bus.emit({ type: "rooms.upserted", room: { id: "r", projectId: "p1" } });
    h.bus.emit({ type: "pulls.pr", pr: {} });
    await h.settle();
    expect(n()).toBe(before);
    h.change(done, { title: "renamed" });
    await h.settle();
    expect(n()).toBeGreaterThan(before);
    before = n();
    // A session that stays idle doesn't matter; one that turns live does.
    const s = h.session({ status: "idle" });
    await h.settle();
    h.setStatus(s, "idle");
    await h.settle();
    expect(n()).toBe(before);
    h.setStatus(s, "running");
    await h.settle();
    expect(n()).toBeGreaterThan(before);
  });

  it("has a session subject, and preset 4 asks for none", async () => {
    const h = await boot({ workspaces: true });
    const cat = await h.call("triggers.catalogue", { projectId: "p1" });
    const ws = cat.kinds.find((k: any) => k.kind === "workspace");
    expect(ws.subjects.find((s: any) => s.name === "session").values).toEqual(["none", "live"]);
    expect(
      cat.presets.find((p: any) => p.id === "merged-remove-workspace").draft.conditions,
    ).toEqual([
      { on: "ready", is: "yes" },
      { on: "session", is: "none" },
    ]);
  });

  it("skips what it can tell would be refused, with the reason, and doesn't count it toward a pause", async () => {
    const h = await boot({ workspaces: true });
    const t = (name: string, over = {}) => ({
      ...READ,
      name,
      conditions: [{ on: "ticket.category", is: "done" }],
      ...over,
    });
    h.workspace({ merged: false, ready: false });
    h.workspace({ merged: null, commits: null, ready: true });
    h.workspace({ session: { id: "s9", title: "Busy" }, ready: false });
    const trigger = await h.running(t("Any done"));
    await h.settle();
    const notes = (await h.runs(trigger)).map((r: any) => [
      r.outcome,
      r.actions[0].outcome,
      r.actions[0].note,
    ]);
    expect(notes).toHaveLength(3);
    expect(notes.every(([o, a]) => o === "skipped" && a === "skipped")).toBe(true);
    const said = notes.map((n) => n[2] as string);
    expect(said.filter((n) => /isn't merged/.test(n))).toHaveLength(2);
    expect(said.some((n) => /"Busy" runs in it/.test(n))).toBe(true);
    expect(h.w.removals).toEqual([]);
    expect((await h.get(trigger)).state).toBe("on");
  });

  it("a race inside the lock is still the verb's failure", async () => {
    const h = await boot({ workspaces: true });
    h.workspace();
    h.w.refuseRemove = 'the session "X" runs in it; stop it first';
    const t = await h.running(READ);
    await h.settle();
    expect(await h.runs(t)).toMatchObject([{ outcome: "failed" }]);
  });

  it("writes a cause row for the workspace only, not its ticket", async () => {
    const h = await boot({ workspaces: true });
    const w = h.workspace();
    await h.running(READ);
    await h.settle();
    const rows = h.db.prepare("SELECT item_kind AS k, item_id AS i FROM triggers_causes").all();
    expect(rows).toEqual([{ k: "workspace", i: w.id }]);
  });

  it("checks the ticket afresh before the actions after a removal", async () => {
    const h = await boot({ workspaces: true });
    const done = h.ticket({ category: "done", state: "done" });
    h.workspace({ ticketId: done.id });
    h.w.hooks.removed = () => {
      done.category = "open";
      done.state = "todo";
    };
    const t = await h.running({
      ...READY,
      heldForMin: 0,
      conditions: [
        { on: "ready", is: "yes" },
        { on: "ticket.category", is: "done" },
      ],
    });
    await h.settle();
    expect(await h.runs(t)).toMatchObject([
      { actions: [{ outcome: "done" }, { type: "comment", outcome: "skipped" }] },
    ]);
    expect(h.w.comments).toEqual([]);
  });

  it("marks the branch and the report as text an agent can write", async () => {
    const h = await boot({ workspaces: true });
    const cat = await h.call("triggers.catalogue", { projectId: "p1" });
    const ws = cat.kinds.find((k: any) => k.kind === "workspace").placeholders;
    for (const name of ["workspace.branch", "workspace.report"]) {
      expect(ws.find((p: any) => p.name === name).agentWritable).toBe(true);
    }
  });

  it("says in the dry run that ignored files go with the worktree", async () => {
    const h = await boot({ workspaces: true });
    h.workspace();
    const t = await h.create({ ...READY, actions: [{ type: "removeWorkspace" }] });
    const out = await h.call("triggers.test", { projectId: "p1", triggerId: t.id });
    expect(out.items[0].wouldDo[0]).toMatch(/ignored files/);
  });
});
