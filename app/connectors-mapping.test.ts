// A project's Linear field mapping (docs/specs/ticket-integrations.md) end to
// end, on the fake Linear and the real tickets feature: the mapping applied,
// a change re-read at once and undone, and the live test (`linear.test`)
// with its samples, hints, suggestion, preview, problems and warning.

import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { cleanUp, KEY, linearHub, linearInstalled, MINUTE } from "./connectors-harness.ts";

afterEach(cleanUp);

type Hub = Awaited<ReturnType<typeof linearHub>>;
type Doc = Record<string, unknown>;
type Try = {
  error?: { kind: string; message: string; action?: string };
  summary?: string;
  readAt?: string;
  hints?: Record<string, Record<string, { text: string; muted?: boolean }>>;
  suggestions?: Record<string, string[]>;
  proposed?: { summary: string; document: Doc };
  previewTitle?: string;
  preview?: {
    title: string;
    rows: { label: string; value: string; now?: string; tone?: string }[];
    note?: string;
  }[];
  problems?: { message: string; tone: string }[];
  confirm?: { title: string; description: string; action: string };
};

const link = (field: string, from: string, fallback = "") => ({
  field,
  from,
  direction: "read",
  default: fallback,
});
const BASE = [
  link("title", "title"),
  link("state", "state.name"),
  link("field.description", "description"),
];

/** The project's structure with these fields after description and plan, and these states. */
async function structure(
  h: Hub,
  fields: { name: string; label: string; type: string; options?: string }[],
  states = [
    "triage",
    "backlog",
    "todo",
    "in_progress",
    "in_review",
    "done",
    "canceled",
    "duplicate",
  ],
) {
  await h.call("hub.customise", {
    project: h.projectId,
    feature: "tickets",
    name: "structure",
    document: {
      states: states.map((name) => ({
        name,
        category: ["done", "canceled", "duplicate"].includes(name) ? "done" : "open",
      })),
      fields: [
        { name: "description", label: "Description", type: "markdown", options: "" },
        { name: "plan", label: "Plan", type: "link", options: "" },
        ...fields.map((f) => ({ options: "", ...f })),
      ],
    },
  });
}

const mapping = (h: Hub, document: Doc | null, as: "user" | "agent" = "user") =>
  (as === "agent" ? h.agent : h.ctx).call!("hub.customise", {
    project: h.projectId,
    feature: "connectors",
    name: "mapping",
    document,
  });

const test = (h: Hub, input: { document?: Doc; refresh?: boolean } = {}) =>
  h.call<Try>("connectors.test", { project: h.projectId, ...input });

/** Waits until the poller has read the tickets again under the mapping in force. */
async function settled(h: Hub, check: () => Promise<void>) {
  await vi.waitFor(check, { timeout: 2_000 });
}

/** The test's own reads: the latest issues first. */
const sampleRequests = (h: Hub) =>
  h.linear.requests.filter((r) => r.variables.orderBy === "updatedAt").length;

describe.skipIf(!linearInstalled)("linear.mapping: applying a mapping", () => {
  it("re-reads every synced ticket at once when saved: lists, numbers, defaults, state and value maps", async () => {
    const h = await linearHub();
    h.linear.addState("ENG", { name: "QA", type: "started", position: 2 });
    const a = h.linear.addIssue("ENG", {
      title: "Fix login",
      labels: ["bug", "auth"],
      priority: 1,
      estimate: 3,
      state: "In Review",
    });
    const b = h.linear.addIssue("ENG", { title: "Plan sprint", state: "QA", priority: 0 });
    await structure(h, [
      { name: "labels", label: "Labels", type: "text" },
      { name: "priority", label: "Priority", type: "choice", options: "P1, P2, P3" },
      { name: "points", label: "Points", type: "text" },
    ]);
    await h.connect();
    const before = h.linear.requests.length;
    await mapping(h, {
      links: [
        ...BASE,
        link("field.labels", "labels"),
        link("field.priority", "priorityLabel"),
        link("field.points", "estimate", "unsized"),
      ],
      states: [{ from: "QA", to: "in_review" }],
      values: [{ field: "field.priority", from: "Urgent", to: "P1" }],
    });
    await settled(h, async () => {
      expect((await h.ticket(a.identifier)).fields).toMatchObject({
        labels: "bug, auth",
        priority: "P1",
        points: "3",
      });
    });
    const second = await h.ticket(b.identifier);
    expect(second.state).toBe("in_review");
    expect(second.fields.points).toBe("unsized");
    expect(second.fields.priority).toBeUndefined();
    expect((await h.ticket(a.identifier)).source?.owns.fields).toEqual([
      "description",
      "labels",
      "points",
      "priority",
    ]);
    // The followed issues asked by id, not the team's history.
    const asked = h.linear.requests.slice(before).filter((r) => r.operation === "Issues");
    expect(asked[0]!.variables.filter.id.in).toEqual(expect.arrayContaining([a.id, b.id]));
    expect((await h.connection()).missingStates).toEqual([]);
  });

  it("makes a linked field read-only, and an un-linked one dev-hub's again with its value", async () => {
    const h = await linearHub();
    const a = h.linear.addIssue("ENG", { title: "One", labels: ["ui"] });
    await structure(h, [{ name: "labels", label: "Labels", type: "text" }]);
    await h.connect();
    await mapping(h, { links: [...BASE, link("field.labels", "labels")], states: [], values: [] });
    await settled(h, async () => expect((await h.ticket(a.identifier)).fields.labels).toBe("ui"));
    const refused = await h
      .call("tickets.setFields", {
        projectId: h.projectId,
        ticketId: a.identifier,
        fields: { labels: "x" },
      })
      .catch((e: Error) => e.message);
    expect(refused).toMatch(/Linear/);
    await mapping(h, null);
    await settled(h, async () =>
      expect((await h.ticket(a.identifier)).source?.owns.fields).toEqual(["description"]),
    );
    expect((await h.ticket(a.identifier)).fields.labels).toBe("ui");
    await h.call("tickets.setFields", {
      projectId: h.projectId,
      ticketId: a.identifier,
      fields: { labels: "mine" },
    });
    expect((await h.ticket(a.identifier)).fields.labels).toBe("mine");
  });

  it("asks Linear nothing when what applies is the same (a card change, a new unlinked field)", async () => {
    const h = await linearHub();
    h.linear.addIssue("ENG", { title: "One" });
    await h.connect();
    await vi.waitFor(async () => expect((await h.connection()).syncedAt).not.toBeNull());
    const before = h.linear.requests.length;
    await structure(h, [{ name: "notes", label: "Notes", type: "text" }]);
    await h.call("hub.customise", {
      project: h.projectId,
      feature: "tickets",
      name: "card",
      document: null,
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(h.linear.requests.length).toBe(before);
  });

  it("asks Linear nothing when only a linked field's label changes", async () => {
    const h = await linearHub();
    h.linear.addIssue("ENG", { title: "One", labels: ["ui"] });
    await structure(h, [{ name: "labels", label: "Labels", type: "text" }]);
    await h.connect();
    await mapping(h, { links: [...BASE, link("field.labels", "labels")], states: [], values: [] });
    await vi.waitFor(async () => expect((await h.connection()).mappingSet).toBe(true));
    await new Promise((r) => setTimeout(r, 50));
    const before = h.linear.requests.length;
    await structure(h, [{ name: "labels", label: "Tags", type: "text" }]);
    await new Promise((r) => setTimeout(r, 50));
    expect(h.linear.requests.length).toBe(before);
  });

  it("lets an agent save a mapping, like any customisation", async () => {
    const h = await linearHub();
    const a = h.linear.addIssue("ENG", { title: "One", labels: ["ui"] });
    await structure(h, [{ name: "labels", label: "Labels", type: "text" }]);
    await h.connect();
    await mapping(
      h,
      { links: [...BASE, link("field.labels", "labels")], states: [], values: [] },
      "agent",
    );
    await settled(h, async () => expect((await h.ticket(a.identifier)).fields.labels).toBe("ui"));
  });

  it("refuses a mapping without a title or state link, or a state the project lacks", async () => {
    const h = await linearHub();
    await h.connect();
    const fails = (doc: Doc) => mapping(h, doc).catch((e: Error) => e.message);
    expect(await fails({ links: [link("title", "title")], states: [], values: [] })).toMatch(
      /needs at least one with field "state"/,
    );
    expect(await fails({ links: BASE, states: [{ from: "QA", to: "qa" }], values: [] })).toMatch(
      /"qa" is no choice/,
    );
    expect(
      await fails({ links: [...BASE, link("field.nope", "labels")], states: [], values: [] }),
    ).toMatch(/"field.nope" is no choice/);
  });
});

describe.skipIf(!linearInstalled)("connectors.undoMapping", () => {
  it("puts the earlier mapping back and writes back the dev-hub values the change replaced", async () => {
    const h = await linearHub();
    const a = h.linear.addIssue("ENG", { title: "One", assignee: h.bob });
    const b = h.linear.addIssue("ENG", { title: "Two", assignee: h.me });
    await structure(h, [{ name: "owner", label: "Owner", type: "text" }]);
    await h.connect();
    await vi.waitFor(async () => expect((await h.connection()).tickets).toBe(2));
    await h.call("tickets.setFields", {
      projectId: h.projectId,
      ticketId: a.identifier,
      fields: { owner: "Carol (dev-hub)" },
    });
    await mapping(h, {
      links: [...BASE, link("field.owner", "assignee.name")],
      states: [],
      values: [],
    });
    await settled(h, async () =>
      expect((await h.ticket(a.identifier)).fields.owner).toBe("Bob Builder"),
    );
    const { undo } = await h.connection();
    expect(undo).toMatchObject({ fields: ["owner"], replaced: 1 });

    const out = await h.agent.call!("connectors.undoMapping", { projectId: h.projectId });
    expect(out).toEqual({ restored: 2, skipped: 0 });
    const restored = await h.ticket(a.identifier);
    expect(restored.fields.owner).toBe("Carol (dev-hub)");
    expect(restored.source?.owns.fields).toEqual(["description"]);
    expect((await h.ticket(b.identifier)).fields.owner).toBeUndefined();
    const item = (await h.call("hub.customisations", {
      project: h.projectId,
      feature: "connectors",
      name: "mapping",
    })) as { customisations: { set: boolean }[] };
    expect(item.customisations[0]!.set).toBe(false);
  });

  it("keeps the way back when Linear can't be read during the undo, and works once it can", async () => {
    const h = await linearHub();
    const a = h.linear.addIssue("ENG", { title: "One", assignee: h.bob });
    await structure(h, [{ name: "owner", label: "Owner", type: "text" }]);
    await h.connect();
    await h.call("tickets.setFields", {
      projectId: h.projectId,
      ticketId: a.identifier,
      fields: { owner: "Carol" },
    });
    await mapping(h, {
      links: [...BASE, link("field.owner", "assignee.name")],
      states: [],
      values: [],
    });
    await settled(h, async () =>
      expect((await h.ticket(a.identifier)).fields.owner).toBe("Bob Builder"),
    );
    // Both the save's own re-read and the undo's meet it, in whichever order they run.
    h.linear.fail("network", "network");
    const failed = await h
      .call("connectors.undoMapping", { projectId: h.projectId })
      .catch((e: Error) => e.message);
    expect(failed).toMatch(/nothing was undone/);
    // The mapping is the saved one again, and the way back still holds Carol.
    expect((await h.connection()).undo).toMatchObject({ fields: ["owner"], replaced: 1 });
    expect((await h.ticket(a.identifier)).fields.owner).toBe("Bob Builder");
    // A failure left over meets the next try; then it works.
    let out: unknown;
    for (let i = 0; i < 3 && !out; i++)
      out = await h
        .call("connectors.undoMapping", { projectId: h.projectId })
        .catch(() => undefined);
    expect(out).toEqual({ restored: 1, skipped: 0 });
    expect((await h.ticket(a.identifier)).fields.owner).toBe("Carol");
  });

  it("skips only a value its field no longer takes, and can itself be undone", async () => {
    const h = await linearHub();
    const a = h.linear.addIssue("ENG", { title: "One", assignee: h.bob, priority: 2 });
    await structure(h, [
      { name: "owner", label: "Owner", type: "text" },
      { name: "prio", label: "Prio", type: "choice", options: "P1, P2" },
    ]);
    await h.connect();
    await h.call("tickets.setFields", {
      projectId: h.projectId,
      ticketId: a.identifier,
      fields: { owner: "Carol", prio: "P2" },
    });
    await mapping(h, {
      links: [...BASE, link("field.owner", "assignee.name"), link("field.prio", "priorityLabel")],
      states: [],
      values: [{ field: "field.prio", from: "High", to: "P1" }],
    });
    await settled(h, async () => expect((await h.ticket(a.identifier)).fields.prio).toBe("P1"));
    // P2 is no longer an option when the undo writes it back.
    await structure(h, [
      { name: "owner", label: "Owner", type: "text" },
      { name: "prio", label: "Prio", type: "choice", options: "P1" },
    ]);
    expect(await h.call("connectors.undoMapping", { projectId: h.projectId })).toEqual({
      restored: 1,
      skipped: 1,
    });
    expect((await h.ticket(a.identifier)).fields.owner).toBe("Carol");
    // The undo kept its own way back: undoing it makes the fields Linear's again.
    expect((await h.connection()).undo).not.toBeNull();
    await h.call("connectors.undoMapping", { projectId: h.projectId });
    expect((await h.ticket(a.identifier)).fields.owner).toBe("Bob Builder");
  });

  it("is refused when there is nothing to undo, and dropped on disconnect", async () => {
    const h = await linearHub();
    await structure(h, [{ name: "owner", label: "Owner", type: "text" }]);
    h.linear.addIssue("ENG", { title: "One" });
    await h.connect();
    const nothing = await h
      .call("connectors.undoMapping", { projectId: h.projectId })
      .catch((e: Error) => e.message);
    expect(nothing).toMatch(/no mapping change to undo/);
    await mapping(h, {
      links: [...BASE, link("field.owner", "assignee.name")],
      states: [],
      values: [],
    });
    await vi.waitFor(async () => expect((await h.connection()).undo).not.toBeNull());
    await h.call("connectors.unlink", { projectId: h.projectId });
    await h.connect();
    expect((await h.connection()).undo).toBeNull();
  });
});

describe.skipIf(!linearInstalled)("connectors.test", () => {
  it("samples the latest issues the rule takes, cached for ten minutes unless refreshed", async () => {
    const h = await linearHub();
    for (let i = 1; i <= 7; i++) h.linear.addIssue("ENG", { title: `Issue ${i}`, assignee: h.me });
    h.linear.addIssue("ENG", { title: "Someone else's", assignee: h.bob });
    await h.connect({ whose: "me" });
    const first = await test(h);
    expect(first.summary).toBe("Read from 5 of ENG's issues");
    expect(first.preview!.map((p) => p.title)).toEqual([
      "ENG-7 · Issue 7",
      "ENG-6 · Issue 6",
      "ENG-5 · Issue 5",
      "ENG-4 · Issue 4",
      "ENG-3 · Issue 3",
    ]);
    const asked = sampleRequests(h);
    await test(h);
    h.pass(9 * MINUTE);
    await test(h);
    expect(sampleRequests(h)).toBe(asked);
    await test(h, { refresh: true });
    expect(sampleRequests(h)).toBe(asked + 1);
    h.pass(11 * MINUTE);
    await test(h);
    expect(sampleRequests(h)).toBe(asked + 2);
  });

  it("takes the team's latest open issues when none matches the rule, and says so", async () => {
    const h = await linearHub();
    h.linear.addIssue("ENG", { title: "Bob's", assignee: h.bob });
    await h.connect({ whose: "me" });
    const out = await test(h);
    expect(out.preview!.map((p) => p.title)).toEqual(["ENG-1 · Bob's"]);
    expect(out.problems!.map((p) => p.message)).toContain(
      "No issue matches the entry rule now; these are ENG's latest open issues.",
    );
  });

  it("answers each failure in `error`, with what to do, and an unconnected project too", async () => {
    const h = await linearHub();
    expect((await test(h)).error).toMatchObject({ kind: "link" });
    await h.connect();
    const kinds = [];
    for (const failure of ["network", "rate", "refused", "errors"]) {
      h.linear.fail(failure);
      const out = await test(h, { refresh: true });
      kinds.push(out.error?.kind);
      expect(out.error?.action).toBeTruthy();
    }
    expect(kinds).toEqual(["network", "rate", "key", "source"]);
  });

  it("still warns before a save when Linear can't be read, from the board alone", async () => {
    const h = await linearHub();
    const a = h.linear.addIssue("ENG", { title: "One" });
    await structure(h, [{ name: "owner", label: "Owner", type: "text" }]);
    await h.connect();
    await h.call("tickets.setFields", {
      projectId: h.projectId,
      ticketId: a.identifier,
      fields: { owner: "Carol" },
    });
    h.linear.fail("refused");
    const out = await test(h, {
      refresh: true,
      document: { links: [...BASE, link("field.owner", "assignee.name")], states: [], values: [] },
    });
    expect(out.error).toMatchObject({ kind: "key" });
    expect(out.confirm?.description).toMatch(/1 ticket has a dev-hub value there/);
  });

  it("never holds the key, even pasted into an issue", async () => {
    const h = await linearHub();
    h.linear.addIssue("ENG", { title: `Token ${KEY}`, description: `here: ${KEY}` });
    await h.connect();
    h.events.length = 0;
    const out = await test(h, { refresh: true });
    h.linear.fail("errors");
    const failed = await test(h, { refresh: true });
    expect(JSON.stringify(out)).not.toContain(KEY);
    expect(JSON.stringify(failed)).not.toContain(KEY);
    expect(JSON.stringify(h.events)).not.toContain(KEY);
    expect(JSON.stringify(h.logged)).not.toContain(KEY);
    expect(out.preview![0]!.title).toContain("[secret]");
  });

  it("hints each source's real values and what it feeds, muting the empty ones", async () => {
    const h = await linearHub();
    h.linear.addIssue("ENG", { title: "One", assignee: h.bob, labels: ["ui"] });
    h.linear.addIssue("ENG", { title: "Two", assignee: h.me });
    await h.connect();
    const hints = (await test(h)).hints!["links.from"]!;
    expect(hints["assignee.name"]).toEqual({ text: "Ann Example, Bob Builder" });
    expect(hints.title).toEqual({ text: "Two, One · feeds Title" });
    expect(hints.dueDate).toEqual({ text: "empty in these samples", muted: true });
  });

  it("suggests a first mapping by name and label, never a part of a word or an empty value", async () => {
    const h = await linearHub();
    h.linear.addState("ENG", { name: "QA", type: "started", position: 3 });
    h.linear.addIssue("ENG", { title: "One", assignee: h.bob, labels: ["ui"], priority: 2 });
    await structure(
      h,
      [
        { name: "owner", label: "Owner", type: "text" },
        { name: "tags", label: "Labels", type: "text" },
        { name: "prio", label: "Prio", type: "text" },
        { name: "due", label: "Due", type: "text" },
      ],
      [
        "todo",
        "in_progress",
        "in_review",
        "q_a",
        "review",
        "done",
        "canceled",
        "duplicate",
        "triage",
        "backlog",
      ],
    );
    await h.connect();
    const { proposed } = await test(h);
    expect(proposed!.document.links).toEqual([
      ...BASE,
      link("field.owner", "assignee.name"),
      link("field.tags", "labels"),
    ]);
    expect(proposed!.document.states).toEqual([{ from: "QA", to: "q_a" }]);
    expect(proposed!.summary).toBe(
      "Suggested: link Owner to Linear's assignee and Labels to Linear's labels; map QA to q_a.",
    );
    // Saved once, it suggests nothing more.
    await mapping(h, proposed!.document);
    expect((await test(h)).proposed).toBeUndefined();
  });

  it("previews the draft beside what the board shows now, with tones for Unknown and hidden", async () => {
    const h = await linearHub();
    h.linear.addIssue("ENG", { title: "One", priority: 1, labels: ["ui"] });
    await structure(
      h,
      [{ name: "priority", label: "Priority", type: "choice", options: "P1, P2" }],
      ["todo", "done", "canceled", "duplicate"],
    );
    await h.connect();
    const draft = {
      links: [...BASE, link("field.priority", "priorityLabel")],
      states: [],
      values: [],
    };
    const out = await test(h, { document: draft });
    expect(out.previewTitle).toBe("What these issues become");
    const rows = out.preview![0]!.rows;
    expect(rows.find((r) => r.label === "State")).toMatchObject({ value: "todo" });
    expect(rows.find((r) => r.label === "Priority")).toEqual({
      label: "Priority",
      value: "Urgent (not an option, hidden)",
      now: "(empty)",
      tone: "warning",
    });
    expect(out.preview![0]!.note).toBe("Plan stays dev-hub's.");
    const problems = out.problems!.map((p) => p.message);
    expect(problems).toContain(
      "Priority: Urgent isn't one of P1, P2; it would be hidden. Map it in the value maps.",
    );
    expect(problems.some((p) => p.startsWith("ENG's In Progress becomes in_progress"))).toBe(true);
    // With the value map, the row reads the option.
    const mapped = await test(h, {
      document: { ...draft, values: [{ field: "field.priority", from: "Urgent", to: "P1" }] },
    });
    expect(mapped.preview![0]!.rows.find((r) => r.label === "Priority")!.value).toBe("P1");
    expect((await test(h)).previewTitle).toBe("What these issues are now");
  });

  it("warns before a save that replaces dev-hub values, counting them, and not otherwise", async () => {
    const h = await linearHub();
    const a = h.linear.addIssue("ENG", { title: "One", assignee: h.bob });
    h.linear.addIssue("ENG", { title: "Two" });
    await structure(h, [{ name: "owner", label: "Owner", type: "text" }]);
    await h.connect();
    await vi.waitFor(async () => expect((await h.connection()).tickets).toBe(2));
    await h.call("tickets.setFields", {
      projectId: h.projectId,
      ticketId: a.identifier,
      fields: { owner: "Carol" },
    });
    const draft = {
      links: [...BASE, link("field.owner", "assignee.name")],
      states: [],
      values: [],
    };
    const { confirm } = await test(h, { document: draft });
    expect(confirm).toEqual({
      title: "Re-read ENG's synced tickets?",
      description:
        "Saving re-reads ENG's 2 synced tickets now. Owner will be Linear's assignee: 1 ticket " +
        "has a dev-hub value there, which Linear's will replace. You can undo this from the " +
        "project's ticket source settings.",
      action: "Save and re-read",
    });
    expect((await test(h)).confirm).toBeUndefined();
  });
});

describe.skipIf(!linearInstalled)("connectors.detached", () => {
  it("counts the detached tickets a reconnect would bring back, per team", async () => {
    const h = await linearHub();
    h.linear.addIssue("ENG", { title: "One" });
    h.linear.addIssue("ENG", { title: "Two" });
    await h.connect();
    await vi.waitFor(async () => expect((await h.connection()).tickets).toBe(2));
    expect(await h.call("connectors.detached", { projectId: h.projectId })).toEqual({
      targets: {},
    });
    await h.call("connectors.unlink", { projectId: h.projectId });
    expect(await h.call("connectors.detached", { projectId: h.projectId })).toEqual({
      targets: { ENG: 2 },
    });
  });
});
