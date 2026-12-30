// pages at the verb seam (docs/specs/pages.md 3): writing, changing, reading,
// linking and deleting pages, and what happens when a ticket or project goes.

import {
  agentAnswer,
  createFileStore,
  migrate,
  openDatabase,
  VerbFailure,
  type HubEvent,
  type Verb,
  type VerbContext,
} from "@dev-hub/core";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { FIND_MAX, HTML_MAX, READ_MAX, type Page } from "./contract.ts";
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
  // The project's folder, a stand-in for the OS's temp folder, and core's file store.
  const folder = mkdtempSync(join(tmpdir(), "acme-"));
  const temp = mkdtempSync(join(tmpdir(), "acme-temp-"));
  const root = mkdtempSync(join(tmpdir(), "files-"));
  made.push(folder, temp, root);
  const feature = createPagesFeature({
    now: () => new Date((clock += 1000)),
    newId: () => `page-${++ids}`,
    tempFolders: [temp],
    caps: { file: 5_000, page: 20_000 },
  });
  const db = openDatabase(":memory:");
  migrate(db, [feature]);
  const files = createFileStore({ root, db });
  const events: HubEvent[] = [];
  const verbs = new Map(feature.verbs.map((v) => [v.name, v]));
  const ctx: VerbContext = {
    db,
    files: files.of("pages"),
    emit: (e) => events.push(e),
    verb: (name) =>
      verbs.get(name) ?? (tickets && name.startsWith("tickets.") ? ({} as Verb) : undefined),
    call: async (name, input) => {
      const i = input as Record<string, string>;
      if (name === "projects.list") {
        return {
          projects: [
            { id: "p1", path: folder },
            { id: "p2", path: "/nowhere" },
          ],
        };
      }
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
      file: Page["files"][number];
    };
  };
  const create = (input: Record<string, unknown> = {}, as: Partial<VerbContext> = {}) =>
    run("pages.create", { projectId: "p1", title: "Plan", html: "<p>one</p>", ...input }, as);
  const advance = (ms: number) => void (clock += ms);
  return {
    feature,
    db,
    ctx,
    events,
    run,
    create,
    folder,
    temp,
    files,
    advance,
    verb: (n: string) => verbs.get(n)!,
  };
}

/** The folders each test made, removed after it. */
const made: string[] = [];
let h: ReturnType<typeof harness>;
beforeEach(() => {
  h = harness();
});
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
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

describe("files on a page (T-98)", () => {
  const PNG = Buffer.concat([Buffer.from([0x89]), Buffer.from("PNG\r\n\u001a\nimage bytes")]);
  const WEBM = Buffer.concat([
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84]),
    Buffer.from("webm"),
    Buffer.alloc(64),
  ]);
  /** A file the session made in the project's folder (a worktree's test output). */
  const make = (name: string, bytes: Buffer, dir = join(h.folder, "test-results")) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), bytes);
    return join(dir, name);
  };
  const attach = (input: Record<string, unknown>, as: Partial<VerbContext> = {}) =>
    h.run("pages.attach", { projectId: "p1", id: "page-1", ...input }, as);

  it("copies a file from the project's folder, lists it on the page and adds a revision", async () => {
    await h.create({ html: '<video controls src="files/demo.webm"></video>' });
    const { page, file } = await attach({ path: make("demo run.webm", WEBM), name: "demo.webm" });
    expect(file).toMatchObject({
      name: "demo.webm",
      type: "video/webm",
      size: WEBM.length,
      used: true,
    });
    expect(file.url).toMatch(/^\/api\/files\/[0-9a-f-]{36}$/);
    expect(page.revision).toBe(2);
    expect(page.files).toEqual([file]);
    expect(h.events.at(-1)).toEqual({ type: "pages.saved", page });
    expect((await h.run("pages.get", { projectId: "p1", id: "page-1" })).page.files).toEqual([
      file,
    ]);
    // The page keeps its copy when the worktree goes.
    expect(h.files.served(file.url.split("/").pop()!)?.size).toBe(WEBM.length);
    expect(agentAnswer(h.verb("pages.attach"), { page, file }, {})).toEqual({
      id: "page-1",
      revision: 2,
      file: { name: "demo.webm", type: "video/webm", size: WEBM.length, used: true },
    });
  });

  it("takes the file's own name made URL-safe, and replaces a file of the same name", async () => {
    await h.create();
    const first = (await attach({ path: make("shot 1 (ä).png", PNG) })).file;
    expect(first).toMatchObject({ name: "shot-1----.png", used: false });
    const again = (await attach({ path: make("shot 1 (ä).png", PNG) })).page;
    expect(again.files.map((f) => f.name)).toEqual(["shot-1----.png"]);
    expect(again.files[0]!.url).not.toBe(first.url);
  });

  it("takes a file from the temp folder too", async () => {
    await h.create();
    expect((await attach({ path: make("shot.png", PNG, h.temp) })).file.type).toBe("image/png");
  });

  it("refuses a path outside the project's and temp folders, a relative path and a missing file", async () => {
    await h.create();
    // A link inside the project is copied from what it points to, when that is inside too.
    symlinkSync(make("a.png", PNG), join(h.folder, "link.png"));
    expect((await attach({ path: join(h.folder, "link.png") })).file.name).toBe("link.png");
    // A link out of the project, and a sibling folder whose name starts like the project's.
    const outside = mkdtempSync(join(tmpdir(), "elsewhere-"));
    made.push(outside, `${h.folder}-x`);
    symlinkSync(make("b.png", PNG, outside), join(h.folder, "out.png"));
    await expect(attach({ path: join(h.folder, "out.png") })).rejects.toThrow(
      /project's folder or the temp folder/,
    );
    await expect(attach({ path: make("c.png", PNG, `${h.folder}-x`) })).rejects.toThrow(
      /project's folder or the temp folder/,
    );
    await expect(attach({ path: "test-results/a.png" })).rejects.toThrow(/absolute/);
    await expect(attach({ path: "/etc/hosts" })).rejects.toThrow(
      /project's folder or the temp folder/,
    );
    await expect(attach({ path: join(h.folder, "missing.png") })).rejects.toThrow(/no file at/);
    // Outside the folders, missing reads the same as present: no telling what exists.
    await expect(attach({ path: "/etc/no-such-file.png" })).rejects.toThrow(
      /project's folder or the temp folder/,
    );
  });

  it("refuses what isn't an image or video, and files past the caps, changing nothing", async () => {
    await h.create();
    const before = h.events.length;
    await expect(attach({ path: make("notes.png", Buffer.from("<svg/>")) })).rejects.toThrow(
      /isn't a PNG/,
    );
    await expect(attach({ path: make("big.webm", Buffer.alloc(5_001)) })).rejects.toThrow(
      /larger than/,
    );
    expect(h.events.length).toBe(before);
    expect((await h.run("pages.get", { projectId: "p1", id: "page-1" })).page).toMatchObject({
      revision: 1,
      files: [],
    });
  });

  it("refuses a file that would take the page past its total", async () => {
    await h.create();
    const big = Buffer.concat([WEBM, Buffer.alloc(4_500 - WEBM.length)]);
    for (const n of [1, 2, 3, 4]) await attach({ path: make(`part${n}.webm`, big) });
    await expect(attach({ path: make("part5.webm", big) })).rejects.toThrow(
      /would pass .* together/,
    );
    // Replacing one counts its new size, not both.
    expect((await attach({ path: make("part4.webm", big) })).page.files).toHaveLength(4);
  });

  it("keeps nothing when the page is deleted while its file is copied", async () => {
    await h.create();
    const path = make("shot.png", PNG);
    // The person deletes the page while attach looks up the project.
    const call = h.ctx.call!;
    const ctx = {
      ...h.ctx,
      call: async (name: string, input: unknown) => {
        if (name === "projects.list")
          await h.run("pages.delete", { projectId: "p1", id: "page-1" });
        return call(name, input);
      },
    };
    await expect(attach({ path }, ctx)).rejects.toThrow(/deleted meanwhile/);
    expect(h.files.of("pages").list("page-1")).toEqual([]);
  });

  it("tells the agent which files/<name> the HTML shows that the page has none of", async () => {
    const html = '<video controls poster="files/poster.png" src="files/demo.webm"></video>';
    const created = await h.create({ html });
    expect(agentAnswer(h.verb("pages.create"), created, {})).toMatchObject({
      missing: ["poster.png", "demo.webm"],
    });
    await attach({ path: make("demo.webm", WEBM) });
    const updated = await h.run("pages.update", {
      projectId: "p1",
      id: "page-1",
      html: `${html}<p>x</p>`,
    });
    expect(agentAnswer(h.verb("pages.update"), updated, {})).toMatchObject({
      missing: ["poster.png"],
    });
    await attach({ path: make("poster.png", PNG) });
    const done = await h.run("pages.update", { projectId: "p1", id: "page-1", html });
    expect(agentAnswer(h.verb("pages.update"), done, {})).not.toHaveProperty("missing");
  });

  it("detaches a file by name", async () => {
    await h.create();
    const { file } = await attach({ path: make("shot.png", PNG) });
    const { page } = await h.run("pages.detach", {
      projectId: "p1",
      id: "page-1",
      name: "shot.png",
    });
    expect(page).toMatchObject({ revision: 3, files: [] });
    expect(h.files.served(file.url.split("/").pop()!)).toBeNull();
    await expect(
      h.run("pages.detach", { projectId: "p1", id: "page-1", name: "shot.png" }),
    ).rejects.toThrow(/no file "shot.png"/);
  });

  it("keeps an unused file for 24 hours after its attach, then drops it at the next save", async () => {
    await h.create();
    const { file } = await attach({ path: make("shot.png", PNG) });
    await attach({ path: make("kept.png", PNG) });
    await attach({ path: make("coded.png", PNG) });
    const update = (html: string) => h.run("pages.update", { projectId: "p1", id: "page-1", html });
    expect(
      (
        await update('<img src="files/kept.png"><img src="files&#x2F;coded&period;png">')
      ).page.files.map((f) => [f.name, f.used]),
    ).toEqual([
      ["shot.png", false],
      ["kept.png", true],
      // Written with character references, as the browser reads it.
      ["coded.png", true],
    ]);
    h.advance(24 * 3600_000 + 1);
    const { page } = await update(
      '<p>now</p><img src="files/kept.png"><img src="files&#x2F;coded&period;png">',
    );
    expect(page.files.map((f) => f.name)).toEqual(["kept.png", "coded.png"]);
    expect(h.files.served(file.url.split("/").pop()!)).toBeNull();
  });

  it("removes a page's files when the page or its project is deleted", async () => {
    await h.create();
    const { file } = await attach({ path: make("shot.png", PNG) });
    await h.run("pages.delete", { projectId: "p1", id: "page-1" });
    expect(h.files.served(file.url.split("/").pop()!)).toBeNull();

    await h.create();
    const second = (
      await attach({
        path: make("shot.png", PNG),
        id: "page-2",
      })
    ).file;
    await h.feature.on!["projects.removed"]!({ type: "projects.removed", id: "p1" }, h.ctx);
    expect(h.files.served(second.url.split("/").pop()!)).toBeNull();
  });
});

describe("reading a page in parts (T-119)", () => {
  /** A long page: an intro, then 30 h2 sections of about 1,600 characters, one with a table. */
  const section = (n: number) =>
    `<h2 id="s${n}">Step ${n}</h2>\n<p style="color: var(--muted)">${"Acme retries. ".repeat(110)}</p>\n` +
    (n === 7 ? `<table><caption>Costs</caption><tr><td>Retry</td><td>3</td></tr></table>\n` : "");
  const LONG = `<h1>Retry plan</h1>\n<p>Intro.</p>\n${Array.from({ length: 30 }, (_, i) => section(i + 1)).join("")}`;
  const get = (input: Record<string, unknown>) =>
    h.run("pages.get", { projectId: "p1", id: "page-1", ...input }) as Promise<Record<string, any>>;
  const asAgent = async (input: Record<string, unknown>) => {
    const full = { projectId: "p1", id: "page-1", ...input };
    return agentAnswer(h.verb("pages.get"), await get(input), full) as Record<string, any>;
  };

  it("gives agents a short page whole, and a long one's outline; the UI and the CLI get it whole", async () => {
    await h.create({ html: "<h2>One</h2><p>x</p>" });
    expect((await asAgent({})).page.html).toBe("<h2>One</h2><p>x</p>");
    await h.run("pages.update", { projectId: "p1", id: "page-1", html: LONG });
    expect(LONG.length).toBeGreaterThan(READ_MAX);
    expect((await get({})).page.html).toBe(LONG);
    const reply = await asAgent({});
    expect(reply.page).not.toHaveProperty("html");
    expect(reply.page.size).toBe(LONG.length);
    expect(reply.note).toContain("section");
    const { sections } = reply.outline;
    expect(sections).toHaveLength(31);
    expect(sections[0]).toMatchObject({ anchor: "s1", kind: "section", title: "Step 1" });
    expect(sections[7]).toMatchObject({ anchor: "costs", kind: "table", in: "s7" });
    expect(LONG.slice(sections[7].from, sections[7].to)).toMatch(/^<table>.*<\/table>$/);
    // The outline at any size, for anyone who asks.
    expect((await get({ outline: true })).outline.sections).toEqual(sections);
    const some = await get({ outline: true, from: sections[6].from, to: sections[8].from });
    expect(some.outline.sections.map((s: { anchor: string }) => s.anchor)).toEqual(["s7", "costs"]);
  });

  it("reads a section or a range as stored HTML or as text, and edits found in a part save", async () => {
    await h.create({ html: LONG });
    const { part } = await asAgent({ section: "s7" });
    expect(part.content).toBe(LONG.slice(part.from, part.to));
    expect(part.content).toMatch(/^<h2 id="s7">Step 7<\/h2>[\s\S]*<\/table>\n$/);
    const text = (await get({ section: "costs", text: true })).part.content;
    expect(text).toBe("Costs\nRetry | 3");
    const intro = (await get({ to: 40, text: true })).part;
    expect(intro).toMatchObject({ from: 0, to: 40, text: true, content: "Retry plan\nIntro." });
    expect((await get({ from: LONG.length + 5 })).part).toMatchObject({ content: "" });
    // An edit copied from the part, with the revision it read.
    const edits = [{ find: "<td>3</td>", replace: "<td>5</td>" }];
    await h.run("pages.update", { projectId: "p1", id: "page-1", edits, revision: 1 });
    expect((await get({ section: "costs", text: true })).part.content).toBe("Costs\nRetry | 5");
  });

  it("cuts a part longer than one read at a tag, saying where the rest starts", async () => {
    await h.create({ html: LONG });
    const { part } = await get({});
    expect(part).toBeUndefined();
    const first = (await get({ from: 0 })).part;
    expect(first.to).toBeLessThanOrEqual(READ_MAX);
    expect(LONG[first.to]).toBe("<");
    expect(first).toMatchObject({ next: first.to, end: LONG.length });
    const rest = (await get({ from: first.next, to: first.end })).part;
    expect(first.content + rest.content).toBe(LONG.slice(0, rest.to));
    // Text is cut by its own length.
    const text = (await get({ text: true })).part;
    expect(text.content.length).toBeLessThanOrEqual(READ_MAX);
    expect(text.next).toBe(text.to);
    expect(text.content).not.toMatch(/<|color/);
  });

  it("finds a text ignoring case, with its place, section and context, and counts past the cap", async () => {
    await h.create({ html: LONG });
    const found = await get({ find: "COSTS" });
    expect(found.total).toBe(1);
    expect(found.matches[0]).toMatchObject({ at: LONG.indexOf("Costs"), section: "costs" });
    expect(found.matches[0].context).toContain("<caption>Costs</caption>");
    // Taken as text, not a pattern.
    const literal = await get({ find: "(--muted)" });
    expect(literal.total).toBe(30);
    expect(literal.matches[0].at).toBe(LONG.indexOf("(--muted)"));
    expect(await get({ find: "step (" })).toMatchObject({ total: 0, matches: [] });
    const all = await get({ find: "Acme" });
    expect(all.total).toBe(30 * 110);
    expect(all.matches).toHaveLength(FIND_MAX);
    expect((await get({ find: "Intro" })).matches[0].section).toBeNull();
  });

  it("refuses two ways at once, text with find, an unknown anchor and a range ending before it starts", async () => {
    await h.create({ html: LONG });
    await expect(get({ section: "s1", find: "x" })).rejects.toThrow("one of");
    await expect(get({ find: "x", outline: true })).rejects.toThrow("one of");
    await expect(get({ find: "x", text: true })).rejects.toThrow("text goes with");
    await expect(get({ section: "nope" })).rejects.toThrow('no section "nope"');
    await expect(get({ from: 9, to: 3 })).rejects.toThrow("to comes after from");
  });
});
