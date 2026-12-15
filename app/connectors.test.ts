// Linear tickets (docs/specs/linear.md, slice 1a) end to end, on the harness in
// connectors-harness.ts: every behaviour is driven through verbs and the poller's
// timer; nothing reaches the real Linear.

import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  cleanUp,
  DAY,
  KEY,
  linearHub,
  linearInstalled,
  MINUTE,
  type Connection,
} from "./connectors-harness.ts";

afterEach(cleanUp);
describe.skipIf(!linearInstalled)("connectors: the key", () => {
  it("is checked with Linear, kept in the secret store, and never handed back", async () => {
    const h = await linearHub();
    const { connection, targets: teams } = await h.setKey();
    expect(connection).toMatchObject({ label: "Acme", account: "Ann Example", state: "ok" });
    expect(teams.map((t) => t.key)).toEqual(["ENG", "OPS"]);
    expect(await h.secrets.read(`connectors/${connection.id}`)).toBe(KEY);
    const listed = await h.call("connectors.connections", {});
    expect(listed.connections).toHaveLength(1);
    expect(JSON.stringify([listed, connection, teams, h.events])).not.toContain(KEY);
    expect(h.linear.requests.every((r) => r.bare)).toBe(true);
  });

  it("is refused when Linear refuses it, and nothing is kept", async () => {
    const h = await linearHub();
    const error = await h
      .call("connectors.add", { kind: "linear", secret: "lin_api_wrong" })
      .catch((e: Error) => e.message);
    expect(error).toContain("Linear refused the key");
    expect(error).not.toContain("lin_api_wrong");
    expect((await h.call("connectors.connections", {})).connections).toEqual([]);
  });

  it("is the user's alone: an agent can't set or forget it, connect or disconnect", async () => {
    const h = await linearHub();
    const { connection } = await h.setKey();
    for (const [verb, input] of [
      ["connectors.add", { kind: "linear", secret: KEY }],
      ["connectors.remove", { id: connection.id }],
      ["connectors.targets", { connectionId: connection.id }],
      [
        "connectors.link",
        { projectId: h.projectId, connectionId: connection.id, target: "x", rule: { whose: "me" } },
      ],
      ["connectors.configure", { projectId: h.projectId, rule: { whose: "me", label: null } }],
      ["connectors.unlink", { projectId: h.projectId }],
      ["tickets.adopt", { projectId: h.projectId, feature: "connectors", label: "Linear" }],
    ] as const) {
      const error = await h.agent.call!(verb, input).catch((e: Error) => e);
      expect(String(error), verb).toMatch(/user's|agents can't/);
      expect(String(error)).not.toContain(KEY);
    }
    // What agents may: read the connections and workspaces, sync now.
    await expect(h.agent.call!("connectors.connections", {})).resolves.toBeDefined();
  });

  it("is forgotten only when no project syncs through it, and leaves the store", async () => {
    const h = await linearHub();
    const { connection } = await h.setKey();
    await h.connect();
    await expect(h.call("connectors.remove", { id: connection.id })).rejects.toThrow(
      /unlink them first/,
    );
    await h.call("connectors.unlink", { projectId: h.projectId });
    expect(await h.call("connectors.remove", { id: connection.id })).toEqual({
      removed: true,
    });
    expect(await h.secrets.has(`connectors/${connection.id}`)).toBe(false);
    expect(h.events).toContainEqual({ type: "connectors.connectionRemoved", id: connection.id });
  });
});

describe.skipIf(!linearInstalled)("connectors: connecting", () => {
  it("brings the team's open issues the rule takes in as tickets with Linear's keys", async () => {
    const h = await linearHub();
    h.linear.addIssue("ENG", {
      title: "Fix login",
      description: "Steps:\n1. open",
      assignee: h.me,
      labels: ["bug"],
      priority: 2,
      estimate: 3,
    });
    h.linear.addIssue("ENG", { title: "Bob's task", assignee: h.bob });
    h.linear.addIssue("ENG", { title: "Shipped", state: "Done", assignee: h.me });
    h.linear.addIssue("OPS", { title: "Other team", assignee: h.me });
    const { link: connection } = await h.connect({ whose: "me" });
    expect(connection).toMatchObject({ targetKey: "ENG", tickets: 1, detached: 0, error: null });
    const tickets = await h.tickets();
    expect(tickets).toHaveLength(1);
    const ticket = tickets[0]!;
    expect(ticket).toMatchObject({
      key: "ENG-1",
      title: "Fix login",
      state: "todo",
      fields: { description: "Steps:\n1. open" },
    });
    expect(ticket.source).toMatchObject({
      feature: "connectors",
      label: "Linear",
      key: "ENG-1",
      url: "https://linear.app/acme/issue/ENG-1",
      live: true,
      owns: { fields: ["description"], comments: false },
      details: [
        { label: "Assignee", value: "Ann Example" },
        { label: "Priority", value: "High" },
        { label: "Labels", value: "bug" },
        { label: "Estimate", value: "3" },
      ],
    });
    // Found by its Linear key in any tickets verb, any case.
    expect((await h.ticket("eng-1")).id).toBe(ticket.id);
  });

  it("takes a label rule, and reports the team's states the project lacks", async () => {
    const h = await linearHub();
    h.linear.addIssue("ENG", { title: "Labelled", labels: ["Dev-Hub"], state: "In Review" });
    h.linear.addIssue("ENG", { title: "Not labelled" });
    const { link: connection } = await h.connect({ label: "dev-hub" });
    expect((await h.tickets()).map((t) => [t.title, t.state, t.stateKnown])).toEqual([
      ["Labelled", "in_review", false],
    ]);
    expect(connection.missingStates).toEqual([
      "triage",
      "backlog",
      "in_progress",
      "in_review",
      "canceled",
      "duplicate",
    ]);
    // "Use ENG's states": the person's hub.customise call; the connection counts again.
    const { customisations } = await h.call("hub.customisations", {
      project: h.projectId,
      feature: "tickets",
      name: "structure",
    });
    const document = customisations[0].document;
    const states = [
      "triage",
      "backlog",
      "todo",
      "in_progress",
      "in_review",
      "done",
      "canceled",
      "duplicate",
    ];
    await h.call("hub.customise", {
      project: h.projectId,
      feature: "tickets",
      name: "structure",
      document: {
        ...document,
        states: states.map((name) => ({
          name,
          category: ["done", "canceled", "duplicate"].includes(name) ? "done" : "open",
        })),
      },
    });
    await vi.waitFor(async () => expect((await h.connection()).missingStates).toEqual([]));
    expect((await h.ticket("ENG-1")).stateKnown).toBe(true);
  });

  it("refuses a team whose key is T, an unknown project, and a second connection", async () => {
    const h = await linearHub();
    h.linear.addTeam("T", "Tooling");
    const { connection, targets: teams } = await h.setKey();
    const t = teams.find((x) => x.key === "T")!;
    await expect(
      h.call("connectors.link", {
        projectId: h.projectId,
        connectionId: connection.id,
        target: t.id,
        rule: { whose: "anyone" },
      }),
    ).rejects.toThrow(/key is T/);
    await expect(
      h.call("connectors.link", {
        projectId: "nope",
        connectionId: connection.id,
        target: teams[0]!.id,
        rule: { whose: "anyone" },
      }),
    ).rejects.toThrow(/no project/);
    await h.connect();
    await expect(h.connect()).rejects.toThrow(/already has a ticket source/);
  });

  it("keeps a synced ticket's own fields open (its Linear parts: linear-write.test.ts)", async () => {
    const h = await linearHub();
    h.linear.addIssue("ENG", { title: "Read only", description: "From Linear" });
    await h.connect();
    const { ticket } = await h.call("tickets.setFields", {
      projectId: h.projectId,
      ticketId: "ENG-1",
      fields: { plan: "docs/plan.md" },
    });
    expect(ticket.fields).toMatchObject({ plan: "docs/plan.md", description: "From Linear" });
  });

  it("leaves local tickets as they were, numbered from the shared counter", async () => {
    const h = await linearHub();
    const { ticket: local } = await h.call("tickets.create", {
      projectId: h.projectId,
      title: "Local one",
    });
    expect(local).toMatchObject({ key: "T-1", source: null });
    h.linear.addIssue("ENG", { title: "Synced" });
    await h.connect();
    const { ticket: next } = await h.call("tickets.create", {
      projectId: h.projectId,
      title: "Local two",
    });
    expect(next.key).toBe("T-3");
    const { ticket: renamed } = await h.call("tickets.update", {
      projectId: h.projectId,
      ticketId: "T-1",
      title: "Renamed",
      state: "done",
    });
    expect(renamed).toMatchObject({ title: "Renamed", state: "done", source: null });
  });
});

describe.skipIf(!linearInstalled)("connectors: polling", () => {
  it("brings a change in Linear within the minute, and new issues the rule takes", async () => {
    const h = await linearHub();
    const issue = h.linear.addIssue("ENG", { title: "Before", assignee: h.me });
    await h.connect({ whose: "me" });
    h.pass(30_000);
    h.linear.edit(issue.id, { title: "After", state: "In Progress", description: "New text" });
    h.linear.addIssue("ENG", { title: "Mine too", assignee: h.me });
    h.linear.addIssue("ENG", { title: "Bob's", assignee: h.bob });
    await h.poll(30_000);
    expect(await h.ticket("ENG-1")).toMatchObject({
      title: "After",
      state: "in_progress",
      fields: { description: "New text" },
    });
    expect((await h.tickets()).map((t) => t.key).toSorted()).toEqual(["ENG-1", "ENG-2"]);
    // Asked with the cursor, archived ones too, not narrowed by the rule.
    const last = h.linear.requests.at(-1)!;
    expect(last.variables).toMatchObject({
      includeArchived: true,
      filter: { updatedAt: { gt: expect.any(String) } },
    });
    expect(last.variables.filter.assignee).toBeUndefined();
  });

  it("follows an issue that stops matching, and shows it done when completed", async () => {
    const h = await linearHub();
    const issue = h.linear.addIssue("ENG", { title: "Followed", assignee: h.me });
    await h.connect({ whose: "me" });
    h.linear.edit(issue.id, { assignee: h.bob });
    await h.poll();
    expect((await h.ticket("ENG-1")).source!.details).toContainEqual({
      label: "Assignee",
      value: "Bob Builder",
    });
    h.linear.edit(issue.id, { state: "Done" });
    await h.poll();
    expect(await h.ticket("ENG-1")).toMatchObject({ state: "done", category: "done" });
    expect((await h.ticket("ENG-1")).source!.live).toBe(true);
  });

  it("emits nothing for an issue that reads as before", async () => {
    const h = await linearHub();
    h.linear.addIssue("ENG", { title: "Still" });
    await h.connect();
    const before = h.events.filter((e) => e.type === "tickets.upserted").length;
    await h.poll();
    await h.poll();
    expect(h.events.filter((e) => e.type === "tickets.upserted")).toHaveLength(before);
  });

  it("stops when the feature stops, leaving no timer", async () => {
    const h = await linearHub();
    await h.connect();
    expect(h.timers()).toBeGreaterThan(0);
    await h.runtime.apply(h.features.filter((f) => f.name !== "connectors"));
    expect(h.timers()).toBe(0);
  });
});

describe.skipIf(!linearInstalled)("connectors: leaving (spec 8)", () => {
  it("detaches an issue deleted in Linear, and re-attaches it when restored", async () => {
    const h = await linearHub();
    const issue = h.linear.addIssue("ENG", { title: "Doomed" });
    await h.connect();
    h.linear.trash(issue.id);
    await h.poll();
    expect((await h.ticket("ENG-1")).source).toMatchObject({
      live: false,
      note: "Deleted in Linear",
      key: "ENG-1",
    });
    // Detached: edited locally now.
    await h.call("tickets.update", { projectId: h.projectId, ticketId: "ENG-1", title: "Mine" });
    expect((await h.connection()).detached).toBe(1);
    h.linear.restore(issue.id);
    await h.poll();
    expect(await h.ticket("ENG-1")).toMatchObject({ title: "Doomed", source: { live: true } });
  });

  it("detaches an issue moved to another team at the daily check", async () => {
    const h = await linearHub();
    const issue = h.linear.addIssue("ENG", { title: "Wanders" });
    await h.connect();
    h.linear.move(issue.id, "OPS");
    await h.poll();
    expect((await h.ticket("ENG-1")).source!.live).toBe(true);
    await h.poll(DAY);
    expect((await h.ticket("ENG-1")).source).toMatchObject({
      live: false,
      note: "Moved to OPS as OPS-1",
    });
  });

  it("detaches an issue Linear no longer returns, after asking for it once more", async () => {
    const h = await linearHub();
    const gone = h.linear.addIssue("ENG", { title: "Purged" });
    for (let i = 0; i < 4; i++) h.linear.addIssue("ENG", { title: `Stays ${i}` });
    await h.connect();
    h.linear.purge(gone.id);
    await h.poll(DAY);
    expect((await h.ticket("ENG-1")).source).toMatchObject({
      live: false,
      note: "No longer in Linear",
    });
    expect((await h.ticket("ENG-2")).source!.live).toBe(true);
  });

  it("detaches nothing when many issues stop being returned at once", async () => {
    const h = await linearHub();
    const issues = Array.from({ length: 12 }, (_, i) =>
      h.linear.addIssue("ENG", { title: `Issue ${i}` }),
    );
    await h.connect();
    for (const issue of issues) h.linear.purge(issue.id);
    await h.poll(DAY);
    expect((await h.tickets()).every((t) => t.source!.live)).toBe(true);
    expect((await h.connection()).note).toBe(
      "Linear no longer returns 12 issues; check the key's team access",
    );
  });

  it("never brings back a ticket the person removed", async () => {
    const h = await linearHub();
    const issue = h.linear.addIssue("ENG", { title: "Unwanted" });
    await h.connect();
    await h.call("tickets.delete", { projectId: h.projectId, ticketId: "ENG-1" });
    h.linear.edit(issue.id, { title: "Changed" });
    await h.poll();
    expect(await h.tickets()).toEqual([]);
    expect(h.linear.issue(issue.id).title).toBe("Changed");
  });

  it("detaches every synced ticket on disconnect and deletes none", async () => {
    const h = await linearHub();
    h.linear.addIssue("ENG", { title: "One" });
    h.linear.addIssue("ENG", { title: "Two" });
    await h.connect();
    expect(await h.call("connectors.unlink", { projectId: h.projectId })).toEqual({
      unlinked: true,
    });
    const tickets = await h.tickets();
    expect(tickets).toHaveLength(2);
    for (const t of tickets) {
      expect(t.source).toMatchObject({ live: false, note: "Unlinked 2026-11-30" });
    }
    expect(h.events).toContainEqual({ type: "connectors.unlinked", projectId: h.projectId });
    expect((await h.call("connectors.links", {})).links).toEqual([]);
    // Connecting again re-attaches them by the issue's id.
    await h.connect();
    expect((await h.tickets()).every((t) => t.source!.live)).toBe(true);
    expect(await h.tickets()).toHaveLength(2);
  });

  it("drops the connection of a removed project", async () => {
    const h = await linearHub();
    await h.connect();
    await h.call("projects.remove", { id: h.projectId });
    await vi.waitFor(async () => expect((await h.call("connectors.links", {})).links).toEqual([]));
  });
});

describe.skipIf(!linearInstalled)("connectors: backoff (spec 5.2)", () => {
  it("retries a network error after 1, then 2 minutes, and polls every minute again after", async () => {
    const h = await linearHub();
    await h.connect();
    h.linear.fail("network");
    await h.poll();
    let c = await h.connection();
    expect(c).toMatchObject({ errorKind: "network", error: "Linear can't be reached" });
    expect(Date.parse(c.retryAt!) - h.now).toBe(MINUTE);
    h.linear.fail("server");
    await h.poll();
    c = await h.connection();
    expect(c.errorKind).toBe("network");
    expect(Date.parse(c.retryAt!) - h.now).toBe(2 * MINUTE);
    const asked = h.linear.requests.length;
    h.pass(MINUTE);
    expect(h.linear.requests.length).toBe(asked);
    await h.poll(MINUTE);
    expect(await h.connection()).toMatchObject({ error: null, errorKind: null });
  });

  it("waits for Linear's Retry-After on a rate limit", async () => {
    const h = await linearHub();
    await h.connect();
    h.linear.fail("rate");
    await h.poll();
    const c = await h.connection();
    expect(c.errorKind).toBe("rate");
    expect(Date.parse(c.retryAt!) - h.now).toBe(2 * MINUTE);
    const asked = h.linear.requests.length;
    h.pass(MINUTE);
    expect(h.linear.requests.length).toBe(asked);
    await h.poll(MINUTE);
    expect((await h.connection()).error).toBeNull();
  });

  it("polls every 5 minutes while under a fifth of the hour's requests are left", async () => {
    const h = await linearHub();
    await h.connect();
    h.linear.rate.remaining = 100;
    await h.poll();
    const asked = h.linear.requests.length;
    h.pass(MINUTE);
    expect(h.linear.requests.length).toBe(asked);
    await h.poll(4 * MINUTE);
    expect(h.linear.requests.length).toBeGreaterThan(asked);
  });

  it("stops the workspace's connections when Linear refuses the key, until it is given again", async () => {
    const h = await linearHub();
    await h.connect();
    h.linear.revoke(KEY);
    await h.poll();
    expect(await h.connection()).toMatchObject({
      errorKind: "key",
      error: "Linear refused the key",
    });
    expect((await h.call("connectors.connections", {})).connections[0].state).toBe("refused");
    const asked = h.linear.requests.length;
    h.pass(60 * MINUTE);
    expect(h.linear.requests.length).toBe(asked);
    h.linear.addKey(KEY, "Ann Example");
    await h.setKey();
    await vi.waitFor(async () => expect((await h.connection()).error).toBeNull());
    expect((await h.call("connectors.connections", {})).connections[0].state).toBe("ok");
  });

  it("treats errors in a 200 answer as a failed poll that moves no cursor", async () => {
    const h = await linearHub();
    const issue = h.linear.addIssue("ENG", { title: "Kept" });
    await h.connect();
    h.linear.edit(issue.id, { title: "Seen later" });
    h.linear.fail("errors");
    await h.poll();
    expect((await h.connection()).errorKind).toBe("source");
    expect((await h.ticket("ENG-1")).title).toBe("Kept");
    await h.poll();
    expect((await h.ticket("ENG-1")).title).toBe("Seen later");
  });

  it("refuses Sync now right after a sync, and syncs at once otherwise", async () => {
    const h = await linearHub();
    const issue = h.linear.addIssue("ENG", { title: "Now" });
    await h.connect();
    await expect(h.call("connectors.sync", { projectId: h.projectId })).rejects.toThrow(
      /a moment ago/,
    );
    h.pass(10_000);
    h.linear.edit(issue.id, { title: "Synced now" });
    // Open to agents: it only reads from Linear.
    const { link: connection } = (await h.agent.call!("connectors.sync", {
      projectId: h.projectId,
    })) as {
      link: Connection;
    };
    expect(connection.syncedAt).toBe(new Date(h.now).toISOString());
    expect((await h.ticket("ENG-1")).title).toBe("Synced now");
  });
});

describe.skipIf(!linearInstalled)("connectors: the key never leaves the server", () => {
  it("is in no event, verb output, error or log line, whatever fails", async () => {
    const h = await linearHub();
    h.linear.addIssue("ENG", { title: "One" });
    const outputs: unknown[] = [];
    outputs.push(await h.connect());
    // The fake puts the Authorization header in fetch's error and in an error message.
    for (const failure of ["network", "errors", "server", "rate", "refused"] as const) {
      h.linear.fail(failure);
      h.pass(20 * MINUTE);
      outputs.push(
        await h.call("connectors.sync", { projectId: h.projectId }).catch((e: Error) => e.message),
      );
      outputs.push(await h.call("connectors.links", {}));
    }
    outputs.push(await h.call("connectors.connections", {}));
    outputs.push(
      await h
        .call("connectors.targets", { connectionId: `linear-${h.linear.org.id}` })
        .catch(String),
    );
    const everything = JSON.stringify([outputs, h.events]) + h.logged.join("\n");
    expect(everything).not.toContain(KEY);
    expect(everything).not.toContain(KEY.slice(8, 24));
  });
});

describe.skipIf(!linearInstalled)("connectors: review findings", () => {
  it("starts the cursor near now, so old matching issues don't pull the team's history", async () => {
    const h = await linearHub();
    h.linear.addIssue("ENG", { title: "Old", labels: ["x"] });
    h.pass(200 * DAY);
    for (let i = 0; i < 80; i++) h.linear.addIssue("ENG", { title: `Other ${i}` });
    h.pass(DAY);
    await h.connect({ label: "x" });
    const asked = h.linear.requests.length;
    await h.poll();
    const polls = h.linear.requests.slice(asked);
    expect(polls).toHaveLength(1);
    expect(Date.parse(polls[0]!.variables.filter.updatedAt.gt)).toBeGreaterThanOrEqual(
      h.now - 2 * 60 * MINUTE,
    );
  });

  it("pages through the entry query 25 at a time", async () => {
    const h = await linearHub();
    for (let i = 0; i < 60; i++) h.linear.addIssue("ENG", { title: `Issue ${i}` });
    await h.connect();
    expect(await h.tickets()).toHaveLength(60);
    const entry = h.linear.requests.filter((r) => r.variables.first === 25);
    expect(entry).toHaveLength(3);
  });

  it("detaches nothing when the key no longer lists the team, however few are followed", async () => {
    const h = await linearHub();
    for (const i of [1, 2, 3]) h.linear.addIssue("ENG", { title: `Issue ${i}` });
    await h.connect();
    h.linear.hideTeam("ENG");
    await h.poll(DAY);
    expect((await h.tickets()).every((t) => t.source!.live)).toBe(true);
    expect((await h.connection()).note).toMatch(/no longer lists ENG/);
  });

  it("re-attaches every ticket on reconnect, completed ones too, and keeps removed ones away", async () => {
    const h = await linearHub();
    const done = h.linear.addIssue("ENG", { title: "Will finish" });
    const removed = h.linear.addIssue("ENG", { title: "Removed" });
    h.linear.addIssue("ENG", { title: "Open" });
    await h.connect();
    await h.call("tickets.delete", { projectId: h.projectId, ticketId: "ENG-2" });
    await h.call("connectors.unlink", { projectId: h.projectId });
    h.linear.edit(done.id, { state: "Done" });
    h.linear.edit(removed.id, { title: "Still removed" });
    await h.connect();
    const tickets = await h.tickets();
    expect(
      tickets
        .map((t) => [t.key, t.state, t.source!.live])
        .toSorted((a, b) => (a[0]! < b[0]! ? -1 : 1)),
    ).toEqual([
      ["ENG-1", "done", true],
      ["ENG-3", "todo", true],
    ]);
  });

  it("widens the rule with linear.configure, and a narrower rule removes nothing", async () => {
    const h = await linearHub();
    h.linear.addIssue("ENG", { title: "Mine", assignee: h.me });
    h.linear.addIssue("ENG", { title: "Bob's", assignee: h.bob });
    await h.connect({ whose: "me" });
    expect(await h.tickets()).toHaveLength(1);
    h.pass(10_000);
    await h.call("connectors.configure", {
      projectId: h.projectId,
      rule: { whose: "anyone", label: null },
    });
    expect(await h.tickets()).toHaveLength(2);
    await h.call("connectors.configure", {
      projectId: h.projectId,
      rule: { whose: "me", label: "none" },
    });
    expect(await h.tickets()).toHaveLength(2);
  });

  it("stops polling a workspace whose key can't be read, and says so", async () => {
    const h = await linearHub();
    const { link: connection } = await h.connect();
    expect(connection.error).toBeNull();
    await h.secrets.delete(`connectors/linear-${h.linear.org.id}`);
    await h.poll();
    expect(await h.connection()).toMatchObject({ errorKind: "key" });
    expect((await h.call("connectors.connections", {})).connections[0].state).toBe("unreadable");
    const asked = h.linear.requests.length;
    h.pass(60 * MINUTE);
    expect(h.linear.requests.length).toBe(asked);
  });

  it("starts again after a stop, and remembers a ticket removed while it was off", async () => {
    const h = await linearHub();
    const issue = h.linear.addIssue("ENG", { title: "Kept" });
    h.linear.addIssue("ENG", { title: "Removed while off" });
    await h.connect();
    const others = h.features.filter((f) => f.name !== "connectors");
    await h.runtime.apply(others);
    await h.call("tickets.delete", { projectId: h.projectId, ticketId: "ENG-2" });
    h.linear.edit(issue.id, { title: "Changed while off" });
    h.linear.edit("ENG-2", { title: "Changed too" });
    await h.runtime.apply(h.features);
    await vi.waitFor(async () => expect((await h.ticket("ENG-1")).title).toBe("Changed while off"));
    expect((await h.tickets()).map((t) => t.key)).toEqual(["ENG-1"]);
    await h.poll();
    expect((await h.tickets()).map((t) => t.key)).toEqual(["ENG-1"]);
  });

  it("runs Sync now after a timer poll under way, never beside it", async () => {
    const h = await linearHub();
    h.linear.addIssue("ENG", { title: "One" });
    await h.connect();
    h.linear.load.latency = 5;
    h.linear.load.most = 0;
    const asked = h.linear.requests.length;
    h.pass(MINUTE);
    await h.call("connectors.sync", { projectId: h.projectId });
    expect(h.linear.requests.length).toBeGreaterThanOrEqual(asked + 2);
    expect(h.linear.load.most).toBe(1);
  });

  it("leaves the cursor where it was when tickets refuses an item mid-poll", async () => {
    const h = await linearHub();
    const issue = h.linear.addIssue("ENG", { title: "Fine" });
    await h.connect();
    // A key that reads as a local key is refused by tickets.adopt.
    h.linear.edit(issue.id, { title: "x".repeat(10) });
    h.linear.issue(issue.id).identifier = "T-99";
    await h.poll();
    expect((await h.connection()).errorKind).toBe("source");
    h.linear.issue(issue.id).identifier = "ENG-1";
    h.linear.edit(issue.id, { title: "Back" });
    await h.poll(MINUTE);
    expect((await h.ticket("ENG-1")).title).toBe("Back");
  });

  it("keeps away tickets removed while linear was off, in a disconnected project too", async () => {
    const h = await linearHub();
    h.linear.addIssue("ENG", { title: "Kept" });
    h.linear.addIssue("ENG", { title: "Removed while off" });
    await h.connect();
    await h.call("connectors.unlink", { projectId: h.projectId });
    const others = h.features.filter((f) => f.name !== "connectors");
    await h.runtime.apply(others);
    await h.call("tickets.delete", { projectId: h.projectId, ticketId: "ENG-2" });
    await h.runtime.apply(h.features);
    await h.connect();
    expect((await h.tickets()).map((t) => [t.key, t.source!.live])).toEqual([["ENG-1", true]]);
  });

  it("drops the connection of a project removed while linear was off", async () => {
    const h = await linearHub();
    await h.connect();
    await h.runtime.apply(h.features.filter((f) => f.name !== "connectors"));
    await h.call("projects.remove", { id: h.projectId });
    await h.runtime.apply(h.features);
    await vi.waitFor(async () => expect((await h.call("connectors.links", {})).links).toEqual([]));
  });
});
