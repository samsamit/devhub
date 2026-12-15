// Linear write-back (docs/specs/linear.md, "Slice 2: write-back") end to end,
// on the fake Linear and the real tickets feature: edits made in Linear first,
// the conflict rule, unsent edits kept until they go out or are dropped, the
// agents switch, comments both ways, and the re-attach that keeps local edits.

import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { cleanUp, KEY, linearHub, linearInstalled, MINUTE } from "./connectors-harness.ts";

afterEach(cleanUp);

type Hub = Awaited<ReturnType<typeof linearHub>>;
type Unsent = {
  id: string;
  ticketId: string;
  key: string;
  parts: string[];
  change: {
    title?: string;
    state?: string;
    fields?: Record<string, string | null>;
    comment?: string;
  };
  author: { kind: string };
  before: { title: string; state: string; fields: Record<string, string | null> };
  status: "waiting" | "refused" | "conflict" | "detached";
  reason: string;
};
type Comment = { seq: number; author: { kind: string; name?: string }; text: string };

const writes = (h: Hub) =>
  h.linear.requests.filter((r) => r.operation === "IssueUpdate" || r.operation === "CommentCreate");

const unsent = async (h: Hub, ticketId?: string) =>
  (await h.call<{ unsent: Unsent[] }>("connectors.unsent", { projectId: h.projectId, ticketId }))
    .unsent;

const update = (h: Hub, input: Record<string, unknown>, as: "user" | "agent" = "user") =>
  (as === "agent" ? h.agent : h.ctx).call!("tickets.update", {
    projectId: h.projectId,
    ticketId: "ENG-1",
    ...input,
  }) as Promise<{ ticket: { title: string; state: string; fields: Record<string, string> } }>;

const failure = (p: Promise<unknown>) =>
  p.then(
    () => "",
    (e: Error) => e.message,
  );

/** The project's default structure (todo, doing, done; description and plan) with a thread. */
async function withThread(h: Hub, extra: object[] = []) {
  await h.call("hub.customise", {
    project: h.projectId,
    feature: "tickets",
    name: "structure",
    document: {
      states: [
        { name: "todo", category: "open" },
        { name: "doing", category: "open" },
        { name: "done", category: "done" },
      ],
      fields: [
        { name: "description", label: "Description", type: "markdown", options: "" },
        { name: "plan", label: "Plan", type: "link", options: "" },
        { name: "comments", label: "Comments", type: "comments", options: "" },
        ...extra,
      ],
    },
  });
}

const comments = async (h: Hub, ticketId = "ENG-1") =>
  (
    await h.call<{ comments: Comment[] }>("tickets.comments", {
      projectId: h.projectId,
      ticketId,
    })
  ).comments;

describe.skipIf(!linearInstalled)("linear write-back: an edit goes to Linear first", () => {
  it("sends the title, state and description, and the ticket shows Linear's answer", async () => {
    const h = await linearHub();
    const issue = h.linear.addIssue("ENG", { title: "Before", description: "Old" });
    await h.connect();
    expect((await h.ticket("ENG-1")).source).toMatchObject({
      writes: ["description", "state", "title"],
      agents: false,
    });
    const { ticket } = await update(h, { title: "After", state: "done" });
    expect(ticket).toMatchObject({ title: "After", state: "done" });
    expect(h.linear.issue(issue.id).title).toBe("After");
    expect(h.linear.team("ENG").states.find((s: any) => s.id === issue.stateId).name).toBe("Done");
    // Only what changed is written, in one mutation.
    expect(writes(h).map((r) => r.variables.input)).toEqual([
      { title: "After", stateId: expect.any(String) },
    ]);
    await h.call("tickets.setFields", {
      projectId: h.projectId,
      ticketId: "ENG-1",
      fields: { description: "New text", plan: "docs/plan.md" },
    });
    expect(h.linear.issue(issue.id).description).toBe("New text");
    expect((await h.ticket("ENG-1")).fields).toEqual({
      description: "New text",
      plan: "docs/plan.md",
    });
    expect(await unsent(h)).toEqual([]);
    expect(JSON.stringify(h.events)).not.toContain(KEY);
  });

  it("refuses a state the team lacks, keeping nothing and sending nothing", async () => {
    const h = await linearHub();
    h.linear.addIssue("ENG", { title: "One" });
    await h.connect();
    expect(await failure(update(h, { state: "doing" }))).toMatch(
      /no state that is doing.*todo.*done/,
    );
    expect(writes(h)).toEqual([]);
    expect(await unsent(h)).toEqual([]);
  });

  it("keeps a part dev-hub can't write read-only, saying where to change it", async () => {
    const h = await linearHub();
    h.linear.addIssue("ENG", { title: "One", assignee: h.me });
    await withThread(h, [{ name: "owner", label: "Owner", type: "text", options: "" }]);
    await h.call("hub.customise", {
      project: h.projectId,
      feature: "connectors",
      name: "mapping",
      document: {
        links: [
          { field: "title", from: "title", direction: "read", default: "" },
          { field: "state", from: "state.name", direction: "read", default: "" },
          { field: "field.owner", from: "assignee.name", direction: "both", default: "" },
        ],
        states: [],
        values: [],
      },
    });
    await h.connect();
    const error = await failure(
      h.call("tickets.setFields", {
        projectId: h.projectId,
        ticketId: "ENG-1",
        fields: { owner: "Bob" },
      }),
    );
    expect(error).toMatch(/owns its owner: change it in Linear/);
    expect(writes(h)).toEqual([]);
    // The live test says so before a save.
    const tried = await h.call<{ problems: { message: string }[] }>("connectors.test", {
      project: h.projectId,
    });
    expect(tried.problems.map((p) => p.message)).toContainEqual(
      expect.stringMatching(/Owner is set to both, but dev-hub can't write Linear's assignee.name/),
    );
  });
});

describe.skipIf(!linearInstalled)("linear write-back: conflicts", () => {
  it("doesn't send a part Linear changed since it was read, keeps it, and sends it anyway when asked", async () => {
    const h = await linearHub();
    const issue = h.linear.addIssue("ENG", { title: "Shared" });
    await h.connect();
    h.linear.edit(issue.id, { title: "Teammate's" });
    const error = await failure(update(h, { title: "Mine" }));
    expect(error).toMatch(/changed in Linear since it was read.*unsent edit/);
    // Linear's last write stands, and the ticket shows it at once.
    expect(h.linear.issue(issue.id).title).toBe("Teammate's");
    expect((await h.ticket("ENG-1")).title).toBe("Teammate's");
    const [kept] = await unsent(h);
    expect(kept).toMatchObject({
      key: "ENG-1",
      parts: ["title"],
      change: { title: "Mine" },
      // Linear's value a Send anyway would replace, shown beside the edit.
      before: { title: "Teammate's" },
      status: "conflict",
      author: { kind: "person" },
    });
    expect(h.events).toContainEqual(
      expect.objectContaining({
        type: "connectors.unsent",
        unsent: [expect.objectContaining({ id: kept!.id })],
      }),
    );
    expect((await h.connection()).unsent).toBe(1);
    // An agent can't send or drop it.
    expect(
      await failure(h.agent.call!("connectors.send", { projectId: h.projectId, id: kept!.id })),
    ).toMatch(/user's|agents can't/);
    await h.call("connectors.send", { projectId: h.projectId, id: kept!.id });
    expect(h.linear.issue(issue.id).title).toBe("Mine");
    expect((await h.ticket("ENG-1")).title).toBe("Mine");
    expect(await unsent(h)).toEqual([]);
    expect((await h.connection()).unsent).toBe(0);
  });

  it("never sees a conflict between different parts", async () => {
    const h = await linearHub();
    const issue = h.linear.addIssue("ENG", { title: "Shared", description: "Old" });
    await h.connect();
    h.linear.edit(issue.id, { description: "Teammate's text" });
    await update(h, { title: "Mine" });
    expect(h.linear.issue(issue.id)).toMatchObject({
      title: "Mine",
      description: "Teammate's text",
    });
    expect((await h.ticket("ENG-1")).fields.description).toBe("Teammate's text");
  });
});

describe.skipIf(!linearInstalled)("linear write-back: unsent edits", () => {
  it("keeps an edit made while Linear can't be reached and sends it with the next sync", async () => {
    const h = await linearHub();
    const issue = h.linear.addIssue("ENG", { title: "Before" });
    await h.connect();
    h.linear.fail("network");
    expect(await failure(update(h, { title: "Offline edit" }))).toMatch(
      /didn't go to Linear \(Linear can't be reached\).*next sync/,
    );
    expect((await h.ticket("ENG-1")).title).toBe("Before");
    expect(await unsent(h)).toMatchObject([
      { status: "waiting", change: { title: "Offline edit" } },
    ]);
    await h.poll();
    await vi.waitFor(async () => expect(await unsent(h)).toEqual([]));
    expect(h.linear.issue(issue.id).title).toBe("Offline edit");
    expect((await h.ticket("ENG-1")).title).toBe("Offline edit");
  });

  it("retries a network error on the write once, so a brief drop loses nothing", async () => {
    const h = await linearHub();
    const issue = h.linear.addIssue("ENG", { title: "Before" });
    await h.connect();
    // The read goes through; the first write meets the network, the second lands.
    h.linear.fail(null, "network");
    await update(h, { title: "After" });
    expect(h.linear.issue(issue.id).title).toBe("After");
    expect(writes(h)).toHaveLength(2);
    expect(await unsent(h)).toEqual([]);
  });

  it("keeps a write Linear refuses until the person drops it, and never sends it on its own", async () => {
    const h = await linearHub();
    const issue = h.linear.addIssue("ENG", { title: "Before" });
    await h.connect();
    h.linear.readOnly(KEY);
    expect(await failure(update(h, { title: "Refused" }))).toMatch(
      /Linear refused ENG-1's title: .*read-only.*send again or drop/,
    );
    const [kept] = await unsent(h);
    expect(kept).toMatchObject({ status: "refused" });
    await h.poll();
    expect(writes(h)).toHaveLength(1);
    expect(h.linear.issue(issue.id).title).toBe("Before");
    expect(await h.call("connectors.drop", { projectId: h.projectId, id: kept!.id })).toEqual({
      dropped: true,
    });
    expect(await unsent(h)).toEqual([]);
  });

  it("lets a newer edit of a part replace the unsent one", async () => {
    const h = await linearHub();
    const issue = h.linear.addIssue("ENG", { title: "Before" });
    await h.connect();
    h.linear.fail("network");
    await failure(update(h, { title: "First" }));
    await update(h, { title: "Second" });
    expect(await unsent(h)).toEqual([]);
    expect(h.linear.issue(issue.id).title).toBe("Second");
  });

  it("drops a removed ticket's unsent edits", async () => {
    const h = await linearHub();
    h.linear.addIssue("ENG", { title: "Before" });
    await h.connect();
    h.linear.fail("network");
    await failure(update(h, { title: "Lost with the ticket" }));
    const ticket = await h.ticket("ENG-1");
    await h.call("tickets.delete", { projectId: h.projectId, ticketId: ticket.id });
    await vi.waitFor(async () => expect(await unsent(h)).toEqual([]));
  });
});

describe.skipIf(!linearInstalled)("linear write-back: agents (spec 7)", () => {
  it("refuses an agent's write while the switch is off, keeping nothing, and lets it write when on", async () => {
    const h = await linearHub();
    const issue = h.linear.addIssue("ENG", { title: "Before" });
    await withThread(h);
    await h.connect();
    expect(await failure(update(h, { title: "Agent's" }, "agent"))).toMatch(
      /agents may not change them in Linear.*other fields are open/,
    );
    expect(await unsent(h)).toEqual([]);
    // Its own fields stay open to it.
    await h.agent.call!("tickets.setFields", {
      projectId: h.projectId,
      ticketId: "ENG-1",
      fields: { plan: "docs/handoff.md" },
    });
    await h.call("connectors.configure", {
      projectId: h.projectId,
      rule: { whose: "anyone", label: null },
      agentsWrite: true,
    });
    await vi.waitFor(async () => expect((await h.ticket("ENG-1")).source?.agents).toBe(true));
    await update(h, { title: "Agent's" }, "agent");
    expect(h.linear.issue(issue.id).title).toBe("Agent's");
    await h.agent.call!("tickets.comment", {
      projectId: h.projectId,
      ticketId: "ENG-1",
      text: "Done with the parser.",
    });
    expect(h.linear.commentsOf(issue.id)[0]!.body).toBe(
      "*Posted by an agent through dev-hub.*\n\nDone with the parser.",
    );
  });
});

describe.skipIf(!linearInstalled)("linear write-back: comments", () => {
  it("brings an entering issue's comments in, and later ones and edits within the minute", async () => {
    const h = await linearHub();
    const issue = h.linear.addIssue("ENG", { title: "Talked about" });
    h.linear.addComment(issue.id, "First thought", { name: "Bob Builder" });
    h.linear.addComment(issue.id, "From Slack", { kind: "bot", name: "Slack" });
    await withThread(h);
    await h.connect();
    await vi.waitFor(async () => expect(await comments(h)).toHaveLength(2));
    expect((await h.ticket("ENG-1")).source?.owns.comments).toBe(true);
    expect((await comments(h)).map((c) => [c.author, c.text])).toEqual([
      [{ kind: "external", name: "Bob Builder" }, "First thought"],
      [{ kind: "external", name: "Slack" }, "From Slack"],
    ]);
    const later = h.linear.addComment(issue.id, "Another", { name: "Bob Builder" });
    await h.poll();
    expect((await comments(h)).map((c) => c.text)).toEqual([
      "First thought",
      "From Slack",
      "Another",
    ]);
    h.linear.editComment(later.id, "Another, edited");
    await h.poll();
    expect((await comments(h)).at(-1)!.text).toBe("Another, edited");
  });

  it("posts a comment to Linear with dev-hub's id, once, under the person", async () => {
    const h = await linearHub();
    const issue = h.linear.addIssue("ENG", { title: "Talked about" });
    await withThread(h);
    await h.connect();
    await vi.waitFor(async () =>
      expect((await h.ticket("ENG-1")).source?.writes).toContain("comments"),
    );
    await h.call("tickets.comment", { projectId: h.projectId, ticketId: "ENG-1", text: "Mine" });
    const [made] = h.linear.commentsOf(issue.id);
    expect(made).toMatchObject({ body: "Mine", author: { name: "Ann Example" } });
    expect(writes(h).at(-1)!.variables.input.id).toBe(made!.id);
    await h.poll();
    expect((await comments(h)).map((c) => [c.author.kind, c.text])).toEqual([["person", "Mine"]]);
  });

  it("keeps a comment made offline and posts it with the next sync", async () => {
    const h = await linearHub();
    const issue = h.linear.addIssue("ENG", { title: "Talked about" });
    await withThread(h);
    await h.connect();
    await vi.waitFor(async () =>
      expect((await h.ticket("ENG-1")).source?.writes).toContain("comments"),
    );
    h.linear.fail("network");
    expect(
      await failure(
        h.call("tickets.comment", { projectId: h.projectId, ticketId: "ENG-1", text: "Later" }),
      ),
    ).toMatch(/unsent edit/);
    expect(await comments(h)).toEqual([]);
    await h.poll();
    await vi.waitFor(async () => expect(await comments(h)).toHaveLength(1));
    expect(h.linear.commentsOf(issue.id).map((c: any) => c.body)).toEqual(["Later"]);
    expect(await unsent(h)).toEqual([]);
  });
});

describe.skipIf(!linearInstalled)("linear write-back: a mapped field set to both", () => {
  it("writes a choice field back through its value map, and refuses a value Linear can't take", async () => {
    const h = await linearHub();
    const issue = h.linear.addIssue("ENG", { title: "Prioritised", priority: 3 });
    await withThread(h, [
      { name: "priority", label: "Priority", type: "choice", options: "P1, P2, P3, P4" },
    ]);
    await h.call("hub.customise", {
      project: h.projectId,
      feature: "connectors",
      name: "mapping",
      document: {
        links: [
          { field: "title", from: "title", direction: "read", default: "" },
          { field: "state", from: "state.name", direction: "read", default: "" },
          { field: "field.description", from: "description", direction: "read", default: "" },
          { field: "field.priority", from: "priorityLabel", direction: "both", default: "" },
        ],
        states: [],
        values: [
          { field: "field.priority", from: "Urgent", to: "P1" },
          { field: "field.priority", from: "High", to: "P2" },
          { field: "field.priority", from: "Medium", to: "P3" },
        ],
      },
    });
    await h.connect();
    expect((await h.ticket("ENG-1")).fields.priority).toBe("P3");
    await h.call("tickets.setFields", {
      projectId: h.projectId,
      ticketId: "ENG-1",
      fields: { priority: "P1" },
    });
    expect(h.linear.issue(issue.id).priority).toBe(1);
    expect((await h.ticket("ENG-1")).fields.priority).toBe("P1");
    expect(
      await failure(
        h.call("tickets.setFields", {
          projectId: h.projectId,
          ticketId: "ENG-1",
          fields: { priority: "P4" },
        }),
      ),
    ).toMatch(/Linear's priority takes Urgent, High, Medium, Low or none, not "P4"/);
    expect(await unsent(h)).toEqual([]);
  });

  it("refuses a description shown cut, so Linear's isn't cut", async () => {
    const h = await linearHub();
    h.linear.addIssue("ENG", { title: "Long", description: "x".repeat(40_000) });
    await h.connect();
    const cut = (await h.ticket("ENG-1")).fields.description!;
    expect(
      await failure(
        h.call("tickets.setFields", {
          projectId: h.projectId,
          ticketId: "ENG-1",
          fields: { description: `${cut}\nmore` },
        }),
      ),
    ).toMatch(/cut here/);
  });
});

describe.skipIf(!linearInstalled)("linear write-back: re-attached tickets", () => {
  it("keeps what was edited here while detached as unsent edits instead of overwriting it", async () => {
    const h = await linearHub();
    const issue = h.linear.addIssue("ENG", { title: "Linear's", description: "Linear's text" });
    h.linear.addIssue("ENG", { title: "Untouched" });
    await h.connect();
    await h.call("connectors.unlink", { projectId: h.projectId });
    await update(h, { title: "Edited while detached" });
    // A teammate's change in Linear meanwhile is not an edit made here.
    h.linear.edit("ENG-2", { title: "Teammate's" });
    h.pass(MINUTE);
    await h.connect();
    expect((await h.ticket("ENG-1")).title).toBe("Linear's");
    expect((await h.ticket("ENG-2")).title).toBe("Teammate's");
    const kept = await unsent(h);
    expect(kept).toMatchObject([
      {
        key: "ENG-1",
        status: "detached",
        change: { title: "Edited while detached" },
        reason: expect.stringMatching(/while ENG-1 was detached/),
      },
    ]);
    await h.call("connectors.send", { projectId: h.projectId, id: kept[0]!.id });
    expect(h.linear.issue(issue.id).title).toBe("Edited while detached");
  });

  it("keeps a restored issue's local edits too, made after it was deleted in Linear", async () => {
    const h = await linearHub();
    const issue = h.linear.addIssue("ENG", { title: "Linear's" });
    await h.connect();
    h.linear.trash(issue.id);
    await h.poll();
    expect((await h.ticket("ENG-1")).source?.live).toBe(false);
    await update(h, { title: "Mine" });
    h.linear.restore(issue.id);
    await h.poll();
    expect((await h.ticket("ENG-1")).source?.live).toBe(true);
    expect(await unsent(h)).toMatchObject([{ change: { title: "Mine" }, status: "detached" }]);
  });
});

describe.skipIf(!linearInstalled)("linear write-back: review findings", () => {
  it("takes a Linear comment with control characters, stripped, and keeps syncing", async () => {
    const h = await linearHub();
    const issue = h.linear.addIssue("ENG", { title: "Talked about" });
    await withThread(h);
    await h.connect();
    await vi.waitFor(async () =>
      expect((await h.ticket("ENG-1")).source?.owns.comments).toBe(true),
    );
    h.linear.addComment(issue.id, "Output: \u001b[31mred\u001b[0m", { name: "Bob Builder" });
    await h.poll();
    h.linear.addComment(issue.id, "Next one", { name: "Bob Builder" });
    await h.poll();
    expect((await comments(h)).map((c) => c.text)).toEqual(["Output: [31mred[0m", "Next one"]);
    expect((await h.connection()).error).toBeNull();
  });

  it("keeps a disconnected project's unsent edits as they are, and sends them after a reconnect", async () => {
    const h = await linearHub();
    const issue = h.linear.addIssue("ENG", { title: "Before" });
    await h.connect();
    h.linear.fail("network");
    await failure(update(h, { title: "Kept over a disconnect" }));
    await h.call("connectors.unlink", { projectId: h.projectId });
    const [kept] = await unsent(h);
    expect(kept).toMatchObject({ status: "waiting" });
    expect(
      await failure(h.call("connectors.send", { projectId: h.projectId, id: kept!.id })),
    ).toMatch(/isn't linked.*stays kept/);
    expect(await unsent(h)).toMatchObject([{ status: "waiting" }]);
    h.pass(MINUTE);
    await h.connect();
    await h.poll();
    await vi.waitFor(async () => expect(await unsent(h)).toEqual([]));
    expect(h.linear.issue(issue.id).title).toBe("Kept over a disconnect");
  });

  it("drops the unsent edits of a ticket removed while linear was off, and of a removed project", async () => {
    const h = await linearHub();
    h.linear.addIssue("ENG", { title: "One" });
    h.linear.addIssue("ENG", { title: "Two" });
    await h.connect();
    h.linear.fail("network");
    await failure(update(h, { title: "Lost with the ticket" }));
    // Refused, so no sync sends it on its own.
    h.linear.readOnly(KEY);
    await failure(update(h, { ticketId: "ENG-2", title: "Lost with the project" }));
    await h.runtime.apply(h.features.filter((f) => f.name !== "connectors"));
    await h.call("tickets.delete", { projectId: h.projectId, ticketId: "ENG-1" });
    await h.runtime.apply(h.features);
    await vi.waitFor(async () => expect((await unsent(h)).map((u) => u.key)).toEqual(["ENG-2"]));
    await h.call("connectors.unlink", { projectId: h.projectId });
    await h.call("projects.remove", { id: h.projectId });
    await vi.waitFor(async () => expect(await unsent(h)).toEqual([]));
  });

  it("sends a kept edit whose part Linear already holds (its answer was lost) without a conflict", async () => {
    const h = await linearHub();
    const issue = h.linear.addIssue("ENG", { title: "Before" });
    await h.connect();
    h.linear.fail("network");
    await failure(update(h, { title: "Landed" }));
    // As if the earlier write had reached Linear though its answer never came back.
    h.linear.edit(issue.id, { title: "Landed" });
    await h.poll();
    await vi.waitFor(async () => expect(await unsent(h)).toEqual([]));
    expect((await h.ticket("ENG-1")).title).toBe("Landed");
  });

  it("brings the comments made while an issue was detached when it comes back", async () => {
    const h = await linearHub();
    const issue = h.linear.addIssue("ENG", { title: "Talked about" });
    await withThread(h);
    await h.connect();
    h.linear.trash(issue.id);
    await h.poll();
    h.linear.addComment(issue.id, "Said while it was in the trash", { name: "Bob Builder" });
    await h.poll();
    h.linear.restore(issue.id);
    await h.poll();
    await vi.waitFor(async () =>
      expect((await comments(h)).map((c) => c.text)).toEqual(["Said while it was in the trash"]),
    );
  });
});
