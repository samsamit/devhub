// pages at the verb seam (docs/specs/pages.md 3): writing, changing, reading,
// linking and deleting pages, and what happens when a ticket or project goes.

import {
  agentAnswer,
  migrate,
  openDatabase,
  VerbFailure,
  type HubEvent,
  type Verb,
  type VerbContext,
} from "@dev-hub/core";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { HTML_MAX, type Page } from "./contract.ts";
import { GUIDE } from "./guide.ts";
import { createPagesFeature } from "./manifest.ts";
import { GUIDE_CLASSES, PAGE_BASE_CSS } from "./template.ts";

const TICKETS = [
  { id: "t-uuid-1", key: "T-1" },
  { id: "t-uuid-2", key: "T-2" },
];

/** The sessions linked to each ticket: s-1 works on T-1 alone, s-3 on both. */
const TICKET_SESSIONS: Record<string, string[]> = {
  "t-uuid-1": ["s-1", "s-3"],
  "t-uuid-2": ["s-2", "s-3"],
};

function harness(options: { tickets?: boolean } = {}) {
  const tickets = options.tickets ?? true;
  let clock = Date.parse("2026-12-03T09:00:00Z");
  let ids = 0;
  const feature = createPagesFeature({
    now: () => new Date((clock += 1000)),
    newId: () => `page-${++ids}`,
  });
  const db = openDatabase(":memory:");
  migrate(db, [feature]);
  const events: HubEvent[] = [];
  const verbs = new Map(feature.verbs.map((v) => [v.name, v]));
  const ctx: VerbContext = {
    db,
    emit: (e) => events.push(e),
    verb: (name) =>
      verbs.get(name) ?? (tickets && name.startsWith("tickets.") ? ({} as Verb) : undefined),
    call: async (name, input) => {
      const i = input as Record<string, string>;
      if (name === "projects.list") return { projects: [{ id: "p1" }, { id: "p2" }] };
      if (name === "tickets.get" && tickets) {
        const t = TICKETS.find((x) => x.id === i.ticketId || x.key === i.ticketId.toUpperCase());
        if (!t || i.projectId !== "p1") throw new VerbFailure(`no ticket "${i.ticketId}"`);
        return { ticket: t };
      }
      if (name === "tickets.list" && tickets) {
        const all = i.projectId === "p1" ? TICKETS : [];
        return { tickets: all.map((t) => ({ ...t, sessionIds: TICKET_SESSIONS[t.id] })) };
      }
      throw new VerbFailure(`no verb "${name}"`);
    },
  };
  const run = async (name: string, input: unknown, as: Partial<VerbContext> = {}) => {
    const verb = verbs.get(name)!;
    return verb.output.parse(await verb.run(verb.input.parse(input), { ...ctx, ...as })) as {
      page: Page;
      pages: (Omit<Page, "html"> & { size: number })[];
      id: string;
      guide: string;
    };
  };
  const create = (input: Record<string, unknown> = {}, as: Partial<VerbContext> = {}) =>
    run("pages.create", { projectId: "p1", title: "Plan", html: "<p>one</p>", ...input }, as);
  return { feature, db, ctx, events, run, create, verb: (n: string) => verbs.get(n)! };
}

let h: ReturnType<typeof harness>;
beforeEach(() => {
  h = harness();
});

describe("pages.create", () => {
  it("saves revision 1, records the calling session and emits pages.saved with the page", async () => {
    const { page } = await h.create({ title: "  Retry plan " }, { session: "s-9" });
    expect(page).toMatchObject({
      id: "page-1",
      projectId: "p1",
      title: "Retry plan",
      html: "<p>one</p>",
      revision: 1,
      ticket: null,
      createdBy: "s-9",
      updatedBy: "s-9",
    });
    expect(h.events).toEqual([{ type: "pages.saved", page }]);
    expect((await h.run("pages.get", { projectId: "p1", id: page.id })).page).toEqual(page);
  });

  it("records no session for the person or the CLI", async () => {
    expect((await h.create()).page.createdBy).toBeNull();
  });

  it("refuses a blank title, a title of two lines and HTML over the cap", async () => {
    await expect(h.create({ title: "  " })).rejects.toThrow("needs a title");
    await expect(h.create({ title: "a\nb" })).rejects.toThrow("one line");
    await expect(h.create({ title: "x".repeat(201) })).rejects.toThrow("at most 200");
    await expect(h.create({ html: "x".repeat(HTML_MAX + 1) })).rejects.toThrow("split it");
    expect(h.events).toEqual([]);
  });

  it("refuses a project dev-hub doesn't list", async () => {
    await expect(h.create({ projectId: "nope" })).rejects.toThrow('no project "nope"');
  });

  it("links a ticket given by key or id, storing its id and key", async () => {
    expect((await h.create({ ticketId: "t-2" })).page.ticket).toEqual(TICKETS[1]);
    expect((await h.create({ ticketId: "t-uuid-1" })).page.ticket).toEqual(TICKETS[0]);
  });

  it("links a ticket session's page to its own ticket when no ticket is given", async () => {
    expect((await h.create({}, { session: "s-1", caller: "agent" })).page.ticket).toEqual(
      TICKETS[0],
    );
    // null asks for no ticket; a given one wins.
    expect((await h.create({ ticketId: null }, { session: "s-1" })).page.ticket).toBeNull();
    expect((await h.create({ ticketId: "T-2" }, { session: "s-1" })).page.ticket).toEqual(
      TICKETS[1],
    );
  });

  it("links no ticket for a session on two tickets, on none, or while tickets is off", async () => {
    expect((await h.create({}, { session: "s-3" })).page.ticket).toBeNull();
    expect((await h.create({}, { session: "s-9" })).page.ticket).toBeNull();
    expect((await h.create({ projectId: "p2" }, { session: "s-1" })).page.ticket).toBeNull();
    const off = harness({ tickets: false });
    expect((await off.create({}, { session: "s-1" })).page.ticket).toBeNull();
  });

  it("refuses an unknown ticket, and any ticket while tickets is off, saving nothing", async () => {
    await expect(h.create({ ticketId: "T-9" })).rejects.toThrow('no ticket "T-9"');
    const off = harness({ tickets: false });
    await expect(off.create({ ticketId: "T-1" })).rejects.toThrow("tickets feature is off");
    expect((await off.run("pages.list", { projectId: "p1" })).pages).toEqual([]);
  });
});

describe("pages.update", () => {
  it("replaces the whole HTML, adds one to the revision and emits the page", async () => {
    const { page } = await h.create();
    const { page: next } = await h.run(
      "pages.update",
      { projectId: "p1", id: page.id, html: "<p>two</p>" },
      { session: "s-2" },
    );
    expect(next).toMatchObject({ html: "<p>two</p>", revision: 2, updatedBy: "s-2" });
    expect(next.updatedAt > page.updatedAt).toBe(true);
    expect(h.events.at(-1)).toEqual({ type: "pages.saved", page: next });
  });

  it("gives agents the id, revision and size, never the HTML back (create too)", async () => {
    const input = { projectId: "p1", title: "Plan", html: "<p>one</p>", ticketId: "T-1" };
    const created = await h.run("pages.create", input);
    expect(agentAnswer(h.verb("pages.create"), created, input)).toEqual({
      id: "page-1",
      revision: 1,
      ticket: "T-1",
    });
    const change = { projectId: "p1", id: "page-1", html: "<p>two!</p>" };
    const updated = await h.run("pages.update", change);
    expect(agentAnswer(h.verb("pages.update"), updated, change)).toEqual({
      id: "page-1",
      revision: 2,
      chars: 11,
    });
  });

  it("applies edits in order, each on the text the one before left", async () => {
    const { page } = await h.create({ html: "<p>a</p><p>b</p>" });
    const edits = [
      { find: "<p>a</p>", replace: "<p>c</p>" },
      { find: "<p>c</p><p>b", replace: "<p>c</p><p>d" },
    ];
    const { page: next } = await h.run("pages.update", { projectId: "p1", id: page.id, edits });
    expect(next.html).toBe("<p>c</p><p>d</p>");
  });

  it("refuses edits whose find text is missing or there twice, and saves nothing", async () => {
    const { page } = await h.create({ html: "<p>a</p><p>a</p><p>b</p>" });
    const update = (edits: { find: string; replace: string }[]) =>
      h.run("pages.update", { projectId: "p1", id: page.id, edits });
    await expect(
      update([
        { find: "b", replace: "x" },
        { find: "zz", replace: "y" },
      ]),
    ).rejects.toThrow("edit 2 of 2: its find text isn't in the page");
    await expect(update([{ find: "<p>a</p>", replace: "" }])).rejects.toThrow("more than once");
    expect((await h.run("pages.get", { projectId: "p1", id: page.id })).page).toEqual(page);
    expect(h.events).toHaveLength(1);
  });

  it("refuses a stale revision and takes the current one", async () => {
    const { page } = await h.create();
    await h.run("pages.update", { projectId: "p1", id: page.id, title: "B", revision: 1 });
    await expect(
      h.run("pages.update", { projectId: "p1", id: page.id, title: "C", revision: 1 }),
    ).rejects.toThrow("revision 2, not 1");
  });

  it("changes the title alone", async () => {
    const { page } = await h.create();
    const { page: next } = await h.run("pages.update", {
      projectId: "p1",
      id: page.id,
      title: "Renamed",
    });
    expect(next).toMatchObject({ title: "Renamed", html: page.html, revision: 2 });
  });

  it("refuses html and edits together, and a call that changes nothing", async () => {
    const { page } = await h.create();
    const base = { projectId: "p1", id: page.id };
    await expect(
      h.run("pages.update", { ...base, html: "x", edits: [{ find: "one", replace: "two" }] }),
    ).rejects.toThrow("not both");
    await expect(h.run("pages.update", base)).rejects.toThrow("nothing to change");
  });

  it("doesn't find another project's page", async () => {
    const { page } = await h.create();
    await expect(
      h.run("pages.update", { projectId: "p2", id: page.id, html: "x" }),
    ).rejects.toThrow("no page");
  });
});

describe("pages.get and pages.list", () => {
  it("lists a project's pages without HTML, the latest change first", async () => {
    const a = (await h.create({ title: "A" })).page;
    const b = (await h.create({ title: "B" })).page;
    await h.create({ projectId: "p2", title: "Other" });
    await h.run("pages.update", { projectId: "p1", id: a.id, html: "<p>longer</p>" });
    const { pages } = await h.run("pages.list", { projectId: "p1" });
    expect(pages.map((p) => p.title)).toEqual(["A", "B"]);
    expect(pages[0]).not.toHaveProperty("html");
    expect(pages[0].size).toBe("<p>longer</p>".length);
    expect(pages[1].id).toBe(b.id);
  });

  it("lists only a ticket's pages, by its key", async () => {
    await h.create({ title: "Linked", ticketId: "T-1" });
    await h.create({ title: "Loose" });
    const { pages } = await h.run("pages.list", { projectId: "p1", ticketId: "t-1" });
    expect(pages.map((p) => p.title)).toEqual(["Linked"]);
  });

  it("doesn't read another project's page", async () => {
    const { page } = await h.create();
    await expect(h.run("pages.get", { projectId: "p2", id: page.id })).rejects.toThrow("no page");
  });
});

describe("pages.link", () => {
  it("links by key, unlinks with null, and emits each change", async () => {
    const { page } = await h.create();
    const linked = (await h.run("pages.link", { projectId: "p1", id: page.id, ticketId: "T-2" }))
      .page;
    expect(linked).toMatchObject({ ticket: TICKETS[1], revision: 2 });
    expect(h.events.at(-1)).toEqual({ type: "pages.saved", page: linked });
    const loose = (await h.run("pages.link", { projectId: "p1", id: page.id, ticketId: null }))
      .page;
    expect(loose.ticket).toBeNull();
    expect(h.events.at(-1)).toEqual({ type: "pages.saved", page: loose });
  });

  it("refuses linking while tickets is off", async () => {
    const off = harness({ tickets: false });
    const { page } = await off.create();
    await expect(
      off.run("pages.link", { projectId: "p1", id: page.id, ticketId: "T-1" }),
    ).rejects.toThrow("tickets feature is off");
  });
});

describe("pages.delete", () => {
  it("is the user's alone: an approve verb", () => {
    expect(h.verb("pages.delete").risk).toBe("approve");
  });

  it("removes the page and emits pages.removed", async () => {
    const { page } = await h.create();
    expect((await h.run("pages.delete", { projectId: "p1", id: page.id })).id).toBe(page.id);
    expect(h.events.at(-1)).toEqual({ type: "pages.removed", projectId: "p1", id: page.id });
    expect((await h.run("pages.list", { projectId: "p1" })).pages).toEqual([]);
  });

  it("doesn't delete another project's page", async () => {
    const { page } = await h.create();
    await expect(h.run("pages.delete", { projectId: "p2", id: page.id })).rejects.toThrow(
      "no page",
    );
  });
});

describe("pages.guide", () => {
  it("returns the guide, and every class it names is in the base stylesheet", async () => {
    expect((await h.run("pages.guide", { projectId: "p1" })).guide).toBe(GUIDE);
    for (const name of GUIDE_CLASSES) {
      expect(GUIDE, name).toContain(`\`${name}\``);
      expect(PAGE_BASE_CSS, name).toMatch(new RegExp(`\\.${name}(?![\\w-])`));
    }
  });
});

describe("heard events", () => {
  it("unlinks a deleted ticket's pages and emits them", async () => {
    const { page } = await h.create({ ticketId: "T-1" });
    await h.create({ ticketId: "T-2" });
    await h.feature.on!["tickets.removed"]!(
      { type: "tickets.removed", id: "t-uuid-1", projectId: "p1" },
      h.ctx,
    );
    const after = (await h.run("pages.get", { projectId: "p1", id: page.id })).page;
    expect(after.ticket).toBeNull();
    expect(h.events.at(-1)).toEqual({ type: "pages.saved", page: after });
    const { pages } = await h.run("pages.list", { projectId: "p1", ticketId: "T-2" });
    expect(pages).toHaveLength(1);
  });

  it("deletes a removed project's pages and emits each", async () => {
    const { page } = await h.create();
    await h.create({ projectId: "p2" });
    await h.feature.on!["projects.removed"]!({ type: "projects.removed", id: "p1" }, h.ctx);
    expect(h.events.at(-1)).toEqual({ type: "pages.removed", projectId: "p1", id: page.id });
    expect((await h.run("pages.list", { projectId: "p1" })).pages).toEqual([]);
    expect((await h.run("pages.list", { projectId: "p2" })).pages).toHaveLength(1);
  });
});

describe("the page's context provider (context-picker.md 4)", () => {
  const read = (target: string, project: string | undefined, mode: "brief" | "full") =>
    h.feature
      .context!.find((p) => p.kind === "page")!
      .read({ target, params: project ? { project } : {} }, mode, h.ctx);

  it("gives a page's title, ticket and text without markup", async () => {
    const html =
      "<style>.x{color:red}</style><h1>Retry plan</h1><p>Retry &amp; back off.</p>" +
      "<script>alert(1)</script><ul><li>one</li><li>two</li></ul>" +
      `<p>${"long ".repeat(2000)}</p>`;
    const { page } = await h.create({ title: "Retry plan", html, ticketId: "T-1" });
    const brief = (await read(page.id, "p1", "brief"))!;
    expect(brief.title).toBe("Retry plan");
    expect(brief.text).toContain('Page "Retry plan" (revision 1, ticket T-1)');
    expect(brief.text).toContain("Retry & back off.");
    expect(brief.text).toContain("- one\n- two");
    expect(brief.text).not.toMatch(/<|color:red|alert/);
    // Brief and full are the same text; core cuts a brief at its cap.
    expect((await read(page.id, "p1", "full"))!.text).toBe(brief.text);
  });

  it("is null for an unknown page, one of another project, or with no project", async () => {
    const { page } = await h.create();
    expect(await read("nope", "p1", "brief")).toBeNull();
    expect(await read(page.id, "p2", "brief")).toBeNull();
    expect(await read(page.id, undefined, "brief")).toBeNull();
  });
});
