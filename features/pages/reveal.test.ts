// Show in Finder for a page (T-52): pages live in SQLite, so pages.reveal
// writes the current revision to $DEV_HUB_HOME/pages/<project>/<id>.html and
// reveals that file through projects.reveal. The file stays current on every
// save once written, and goes with its page. The person's alone: core refuses
// an agent here, and projects.reveal refuses it again.

import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEventBus,
  createRegistry,
  createVerbContext,
  defineFeature,
  defineVerb,
  migrate,
  openDatabase,
  type VerbContext,
} from "@dev-hub/core";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import type { Page } from "./contract.ts";
import { createPagesFeature } from "./manifest.ts";

let revealed: string[];
let ctx: VerbContext;
let home: string;
const savedHome = process.env.DEV_HUB_HOME;

/** Stands in for the projects feature: its list and its reveal, the person's alone. */
const projects = defineFeature({
  name: "projects",
  description: "Projects, for the test.",
  verbs: [
    defineVerb({
      name: "projects.list",
      scope: "free",
      risk: "read",
      description: "The projects.",
      input: z.object({}),
      output: z.object({ projects: z.array(z.object({ id: z.string() })) }),
      run: async () => ({ projects: [{ id: "p1" }] }),
    }),
    defineVerb({
      name: "projects.reveal",
      scope: "beyond",
      risk: "write",
      agents: false,
      description: "Reveals a path.",
      input: z.object({ path: z.string() }),
      output: z.object({ path: z.string() }),
      run: async ({ path }) => {
        revealed.push(path);
        return { path };
      },
    }),
  ],
});

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "dev-hub-pages-reveal-"));
  process.env.DEV_HUB_HOME = home;
  revealed = [];
  const pages = createPagesFeature();
  const db = openDatabase(":memory:");
  migrate(db, [projects, pages]);
  ctx = createVerbContext({
    registry: createRegistry([projects, pages]),
    db,
    bus: createEventBus(),
  });
});

afterEach(() => {
  process.env.DEV_HUB_HOME = savedHome;
});

const call = async <T = { page: Page }>(name: string, input: unknown, as = ctx) =>
  (await as.call!(name, input)) as T;
const create = (html = "<p>one</p>") =>
  call("pages.create", { projectId: "p1", title: "Plan <A&B>", html }).then((r) => r.page);
const fileOf = (page: Page) => join(home, "pages", "p1", `${page.id}.html`);

describe("pages.reveal", () => {
  it("writes the current revision as a file under DEV_HUB_HOME and reveals that file", async () => {
    const page = await create();
    expect(existsSync(fileOf(page))).toBe(false);
    const out = await call<{ path: string }>("pages.reveal", { projectId: "p1", id: page.id });
    expect(out.path).toBe(fileOf(page));
    expect(revealed).toEqual([fileOf(page)]);
    const html = readFileSync(fileOf(page), "utf8");
    expect(html).toMatch(/^<!doctype html>/);
    expect(html).toContain("<title>Plan &lt;A&amp;B&gt;</title>");
    expect(html).toContain("<body><p>one</p></body>");
    // Opened from the file browser, it runs no scripts either.
    expect(html).toContain(
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'`,
    );
    expect(html).not.toMatch(/script-src/);
  });

  it("keeps a revealed page's file current on every save, and writes none for the others", async () => {
    const page = await create();
    const other = await create("<p>other</p>");
    await call("pages.reveal", { projectId: "p1", id: page.id });
    await call("pages.update", { projectId: "p1", id: page.id, html: "<p>two</p>" });
    expect(readFileSync(fileOf(page), "utf8")).toContain("<body><p>two</p></body>");
    await call("pages.update", { projectId: "p1", id: other.id, html: "<p>three</p>" });
    expect(existsSync(fileOf(other))).toBe(false);
  });

  it("removes the file with its page", async () => {
    const page = await create();
    await call("pages.reveal", { projectId: "p1", id: page.id });
    await call("pages.delete", { projectId: "p1", id: page.id });
    expect(existsSync(fileOf(page))).toBe(false);
  });

  it("removes the project's files when the project leaves dev-hub", async () => {
    const page = await create();
    await call("pages.reveal", { projectId: "p1", id: page.id });
    await createPagesFeature().on!["projects.removed"]!(
      { type: "projects.removed", id: "p1" },
      ctx,
    );
    expect(existsSync(join(home, "pages", "p1"))).toBe(false);
  });

  it("drops what could leave the file: refresh, base, link (the pane drops them too)", async () => {
    const page = await create(
      '<META HTTP-EQUIV="refresh" content="0;url=https://x.example"><base href="https://x.example/">' +
        '<link rel="dns-prefetch" href="//x.example"><p>kept http-equiv</p>',
    );
    await call("pages.reveal", { projectId: "p1", id: page.id });
    const body = readFileSync(fileOf(page), "utf8").split("<body>")[1]!;
    expect(body).not.toMatch(/<meta|<base|<link|http-equiv=/i);
    expect(body).toContain("<p>kept http-equiv</p>");
  });

  it("replaces a symlink planted at the file instead of writing through it", async () => {
    const page = await create();
    await call("pages.reveal", { projectId: "p1", id: page.id });
    const target = join(home, "elsewhere.txt");
    writeFileSync(target, "mine");
    const { rmSync } = await import("node:fs");
    rmSync(fileOf(page));
    symlinkSync(target, fileOf(page));
    await call("pages.update", { projectId: "p1", id: page.id, html: "<p>two</p>" });
    expect(readFileSync(target, "utf8")).toBe("mine");
    await call("pages.reveal", { projectId: "p1", id: page.id });
    expect(readFileSync(target, "utf8")).toBe("mine");
    expect(readFileSync(fileOf(page), "utf8")).toContain("<p>two</p>");
  });

  it("still saves the page when its file can't be rewritten", async () => {
    const page = await create();
    await call("pages.reveal", { projectId: "p1", id: page.id });
    chmodSync(join(home, "pages", "p1"), 0o500);
    try {
      const { page: next } = await call("pages.update", {
        projectId: "p1",
        id: page.id,
        html: "<p>two</p>",
      });
      expect(next.revision).toBe(2);
    } finally {
      chmodSync(join(home, "pages", "p1"), 0o700);
    }
  });

  it("refuses a page that doesn't exist, revealing nothing", async () => {
    await expect(call("pages.reveal", { projectId: "p1", id: "nope" })).rejects.toThrow();
    expect(revealed).toEqual([]);
  });

  it("is the person's alone: core refuses an agent, writing and revealing nothing", async () => {
    const page = await create();
    const pages = createPagesFeature();
    const verb = pages.verbs.find((v) => v.name === "pages.reveal")!;
    expect(verb.agents).toBe(false);
    await expect(
      call("pages.reveal", { projectId: "p1", id: page.id }, ctx.as!("agent")),
    ).rejects.toThrow(/user's to call/);
    expect(revealed).toEqual([]);
    expect(existsSync(fileOf(page))).toBe(false);
  });
});
