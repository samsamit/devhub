import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEventBus,
  createRegistry,
  createVerbContext,
  migrate,
  openDatabase,
  type HubEvent,
} from "@dev-hub/core";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { rankFiles, withFolders } from "./files.ts";
import manifest from "./manifest.ts";
import { add } from "./verbs/add.ts";
import { files } from "./verbs/files.ts";
import { list } from "./verbs/list.ts";
import { remove } from "./verbs/remove.ts";
import { setHidden } from "./verbs/set-hidden.ts";
import { update } from "./verbs/update.ts";

let events: HubEvent[];
let ctx: Parameters<typeof add.run>[1];
let dir: string;

beforeEach(() => {
  const db = openDatabase(":memory:");
  migrate(db, [manifest]);
  events = [];
  ctx = { db, emit: (e) => events.push(e) };
  dir = realpathSync(mkdtempSync(join(tmpdir(), "dev-hub-projects-")));
});

const write = (root: string, rel: string, text = "x") => {
  const path = join(root, rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
};

const folder = (name: string) => {
  const path = join(dir, name);
  mkdirSync(path);
  return path;
};

describe("projects.add", () => {
  it("stores the folder under its basename and emits projects.added", async () => {
    const path = folder("my-repo");
    const { project } = await add.run({ path }, ctx);
    expect(project).toMatchObject({ name: "my-repo", path });
    expect(project.id).toBeTruthy();
    expect(Date.parse(project.addedAt)).not.toBeNaN();
    expect(events).toEqual([{ type: "projects.added", project }]);
  });

  it("resolves ~ to the home folder", async () => {
    const { project } = await add.run({ path: "~" }, ctx);
    expect(project.path).toBe(homedir());
  });

  it("rejects a path that does not exist", async () => {
    await expect(add.run({ path: join(dir, "nope") }, ctx)).rejects.toThrow(/no folder at/);
    expect(events).toEqual([]);
  });

  it("rejects a file", async () => {
    const file = join(dir, "notes.txt");
    writeFileSync(file, "hi");
    await expect(add.run({ path: file }, ctx)).rejects.toThrow(/not a folder/);
  });

  it("rejects a relative path", async () => {
    await expect(add.run({ path: "some/repo" }, ctx)).rejects.toThrow(/absolute/);
  });

  it("rejects a folder that is already a project, however it is written", async () => {
    const path = folder("repo");
    await add.run({ path }, ctx);
    await expect(add.run({ path: `${path}/` }, ctx)).rejects.toThrow(/already a project/);
    expect(events).toHaveLength(1);
  });
});

describe("projects.list", () => {
  it("returns no projects at first", async () => {
    expect(await list.run({}, ctx)).toEqual({ projects: [] });
  });

  it("returns every project, oldest first", async () => {
    const a = (await add.run({ path: folder("a") }, ctx)).project;
    const b = (await add.run({ path: folder("b") }, ctx)).project;
    expect(await list.run({}, ctx)).toEqual({ projects: [a, b] });
  });
});

describe("hidden projects", () => {
  it("are left out of projects.list by default and listed with includeHidden", async () => {
    const shown = (await add.run({ path: folder("shown") }, ctx)).project;
    const kept = (await add.run({ path: folder("kept"), hidden: true }, ctx)).project;
    expect(shown.hidden).toBe(false);
    expect(kept.hidden).toBe(true);
    expect(events.at(-1)).toEqual({ type: "projects.added", project: kept });
    expect(await list.run({}, ctx)).toEqual({ projects: [shown] });
    expect(await list.run({ includeHidden: true }, ctx)).toEqual({ projects: [shown, kept] });
  });

  it("still work by id", async () => {
    const path = folder("kept");
    write(path, "notes.md");
    const { project } = await add.run({ path, hidden: true }, ctx);
    const found = await files.run({ id: project.id, limit: 50 }, ctx);
    expect(found.files.map((f) => f.path)).toEqual(["notes.md"]);
  });

  it("projects.setHidden hides and shows one again, emitting projects.updated", async () => {
    const { project } = await add.run({ path: folder("repo") }, ctx);
    const hidden = (await setHidden.run({ id: project.id, hidden: true }, ctx)).project;
    expect(hidden).toEqual({ ...project, hidden: true });
    expect(events.at(-1)).toEqual({ type: "projects.updated", project: hidden });
    expect(await list.run({}, ctx)).toEqual({ projects: [] });
    await setHidden.run({ id: project.id, hidden: false }, ctx);
    expect(await list.run({}, ctx)).toEqual({ projects: [project] });
  });

  it("projects.setHidden rejects an unknown id", async () => {
    await expect(setHidden.run({ id: "missing", hidden: true }, ctx)).rejects.toThrow(
      /no project with id/,
    );
    expect(events).toEqual([]);
  });

  it("can't be set or cleared by an agent", async () => {
    // projects.add refuses agents only `hidden`; projects.setHidden is the user's alone.
    const agent = { ...ctx, caller: "agent" as const };
    await expect(add.run({ path: folder("a"), hidden: true }, agent)).rejects.toThrow(/agents/);
    expect(await list.run({ includeHidden: true }, ctx)).toEqual({ projects: [] });
    expect((await add.run({ path: folder("b") }, agent)).project.hidden).toBe(false);
    expect(setHidden.agents).toBe(false);
    // Refused at the registry too, whichever transport the agent comes through.
    const registry = createRegistry([manifest]);
    const asAgent = createVerbContext({ registry, db: ctx.db, bus: createEventBus() }).as!("agent");
    await expect(asAgent.call!("projects.setHidden", { id: "x", hidden: false })).rejects.toThrow(
      /user/,
    );
  });

  it("is false for projects added before the column existed", () => {
    const db = openDatabase(":memory:");
    const [first, ...rest] = manifest.migrations ?? [];
    migrate(db, [{ ...manifest, migrations: [first!] }]);
    db.prepare("INSERT INTO projects_folders (id, name, path, added_at) VALUES (?, ?, ?, ?)").run(
      "old",
      "old",
      "/old",
      "2026-01-01T00:00:00.000Z",
    );
    migrate(db, [{ ...manifest, migrations: [first!, ...rest] }]);
    const row = db.prepare("SELECT hidden FROM projects_folders WHERE id = 'old'").get();
    expect(row).toEqual({ hidden: 0 });
  });
});

describe("projects.remove", () => {
  it("is the user's call (approve): agents don't remove projects", () => {
    expect(remove.risk).toBe("approve");
  });

  it("removes the project, keeps the folder and emits projects.removed", async () => {
    const path = folder("repo");
    const { project } = await add.run({ path }, ctx);
    expect(await remove.run({ id: project.id }, ctx)).toEqual({ id: project.id });
    expect(await list.run({}, ctx)).toEqual({ projects: [] });
    expect(events.at(-1)).toEqual({ type: "projects.removed", id: project.id });
    // The folder is untouched, so it can be added again.
    await add.run({ path }, ctx);
  });

  it("rejects an unknown id", async () => {
    await expect(remove.run({ id: "missing" }, ctx)).rejects.toThrow(/no project with id/);
    expect(events).toEqual([]);
  });
});

describe("projects.files", () => {
  const find = async (id: string, query?: string, limit = 50) =>
    (await files.run(files.input.parse({ id, query, limit }), ctx)).files.map((f) => f.path);

  it("lists tracked and untracked files in a git repo, leaving out ignored ones", async () => {
    const path = folder("repo");
    execFileSync("git", ["init", "-q"], { cwd: path });
    write(path, ".gitignore", "secret.log\nbuild/\n");
    write(path, "src/parser.ts");
    write(path, "README.md");
    write(path, "secret.log");
    write(path, "build/out.js");
    execFileSync("git", ["add", "src/parser.ts"], { cwd: path });
    const { project } = await add.run({ path }, ctx);
    const all = await find(project.id);
    expect(all).toEqual(expect.arrayContaining(["src/parser.ts", "README.md", "src/"]));
    expect(all).not.toContain("secret.log");
    expect(all.some((p) => p.startsWith("build"))).toBe(false);
  });

  it("walks a folder outside git, skipping node_modules", async () => {
    const path = folder("plain");
    write(path, "a/b/notes.md");
    write(path, "node_modules/pkg/index.js");
    const { project } = await add.run({ path }, ctx);
    expect(await find(project.id)).toEqual(["a/", "a/b/", "a/b/notes.md"]);
  });

  it("ranks name matches before path matches and honours the limit", async () => {
    const path = folder("ranked");
    write(path, "parser/other.ts");
    write(path, "src/parser.ts");
    write(path, "docs/parse-notes.md");
    const { project } = await add.run({ path }, ctx);
    expect(await find(project.id, "PARSER")).toEqual([
      "parser/",
      "src/parser.ts",
      "parser/other.ts",
    ]);
    expect(await find(project.id, "parse", 1)).toEqual(["parser/"]);
  });

  it("rejects an unknown project", async () => {
    await expect(find("missing")).rejects.toThrow(/no project with id/);
  });
});

describe("rankFiles", () => {
  const entries = withFolders(["src/ui/Composer.tsx", "src/compose.ts", "README.md"]);
  it("lists the shallowest entries first for an empty query", () => {
    expect(rankFiles(entries, "", 3).map((e) => e.path)).toEqual(["src/", "README.md", "src/ui/"]);
  });
  it("matches a subsequence when nothing contains the query", () => {
    expect(rankFiles(entries, "uicmp", 5).map((e) => e.path)).toEqual(["src/ui/Composer.tsx"]);
  });
});

describe("projects.update", () => {
  it("renames a project and emits projects.updated", async () => {
    const { project } = await add.run({ path: folder("repo") }, ctx);
    const renamed = (await update.run({ id: project.id, name: "  Billing  " }, ctx)).project;
    expect(renamed).toEqual({ ...project, name: "Billing" });
    expect(events.at(-1)).toEqual({ type: "projects.updated", project: renamed });
    expect(await list.run({}, ctx)).toEqual({ projects: [renamed] });
  });

  /** A context whose `sessions.list` answers with these sessions for the project. */
  const withSessions = (sessions: unknown[]) => ({
    ...ctx,
    call: async (name: string) => {
      if (name !== "sessions.list") throw new Error(`unexpected ${name}`);
      return { sessions };
    },
  });

  it("moves a project with no sessions to another folder, resolved like projects.add's, keeping its id", async () => {
    const { project } = await add.run({ path: folder("old") }, ctx);
    const next = folder("new");
    const moved = (await update.run({ id: project.id, path: `${next}/` }, withSessions([])))
      .project;
    expect(moved).toEqual({ ...project, path: next });
  });

  it("won't move a project that has sessions: Claude Code keeps their transcripts by folder", async () => {
    const { project } = await add.run({ path: folder("busy") }, ctx);
    const before = events.length;
    await expect(
      update.run({ id: project.id, path: folder("elsewhere") }, withSessions([{ id: "s1" }])),
    ).rejects.toThrow(/sessions/);
    // Without a way to ask (sessions off), it doesn't guess.
    await expect(update.run({ id: project.id, path: folder("other") }, ctx)).rejects.toThrow(
      /sessions/,
    );
    // A rename still goes through.
    expect((await update.run({ id: project.id, name: "Busy" }, ctx)).project.name).toBe("Busy");
    expect(events.length).toBe(before + 1);
  });

  it("refuses an empty name, a missing folder and another project's folder", async () => {
    const { project } = await add.run({ path: folder("a") }, ctx);
    const other = folder("b");
    await add.run({ path: other }, ctx);
    const before = events.length;
    await expect(update.run({ id: project.id, name: "  " }, ctx)).rejects.toThrow(/name/);
    await expect(update.run({ id: project.id, path: join(dir, "nope") }, ctx)).rejects.toThrow(
      /no folder/,
    );
    await expect(update.run({ id: project.id, path: other }, withSessions([]))).rejects.toThrow(
      /already a project/,
    );
    await expect(update.run({ id: "missing", name: "x" }, ctx)).rejects.toThrow(
      /no project with id/,
    );
    expect(events.length).toBe(before);
  });

  it("keeps its own folder without complaint", async () => {
    const path = folder("same");
    const { project } = await add.run({ path }, ctx);
    expect((await update.run({ id: project.id, path, name: "Same" }, ctx)).project.path).toBe(path);
  });

  it("is the user's alone, refused to an agent at the registry", async () => {
    expect(update.agents).toBe(false);
    const registry = createRegistry([manifest]);
    const asAgent = createVerbContext({ registry, db: ctx.db, bus: createEventBus() }).as!("agent");
    await expect(asAgent.call!("projects.update", { id: "x", name: "y" })).rejects.toThrow(/user/);
  });
});
