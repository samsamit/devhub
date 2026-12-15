// The libraries (dev-hub's plugin folders) as the harness sees them: listed
// with scope library (the common one) or personal (the project's own),
// created and edited under the same rules as ~/.claude. The library feature
// is faked here by its one verb, library.plugins.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  createEventBus,
  createRegistry,
  createVerbContext,
  defineFeature,
  defineVerb,
  openDatabase,
  type HubEvent,
  type Verb,
  type VerbContext,
} from "@dev-hub/core";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import type { HarnessFile } from "./files.ts";
import { createHarnessFeature } from "./manifest.ts";

let root: string;
let home: string;
let project: string;
let lib: string;
let personal: string | null;
let events: HubEvent[];
let user: (name: string, input: Record<string, unknown>) => Promise<unknown>;
let agent: (name: string, input: Record<string, unknown>) => Promise<unknown>;

const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const skill = (name: string, extra = "") =>
  `---\nname: ${name}\ndescription: Use for ${name}\n${extra}---\n\n# ${name}\n`;

const fakeProjects = defineFeature({
  name: "projects",
  description: "Projects, faked for these tests.",
  verbs: [
    defineVerb({
      name: "projects.list",
      risk: "read",
      scope: { lists: "projects" },
      description: "Lists the one test project.",
      input: z.object({}),
      output: z.object({ projects: z.array(z.unknown()).describe("The projects.") }),
      run: async () => ({ projects: [{ id: "p1", name: "repo", path: project, addedAt: "" }] }),
    }),
  ],
});

const fakeLibrary = defineFeature({
  name: "library",
  description: "The library, faked by its plugins verb.",
  verbs: [
    defineVerb({
      name: "library.plugins",
      risk: "read",
      scope: { project: "projectId" },
      description: "Names the test library's folder and, given the project, its personal one.",
      input: z.object({ projectId: z.string().optional().describe("The project.") }),
      output: z.object({ plugins: z.array(z.unknown()).describe("The plugin folders.") }),
      run: async ({ projectId }) => ({
        plugins: [
          { name: "dev-hub", path: lib, place: "library" },
          ...(projectId && personal
            ? [{ name: "personal", path: personal, place: "personal" }]
            : []),
        ],
      }),
    }),
  ],
});

let harnessVerbs: readonly Verb[] = [];
let ctxNow: VerbContext;

function hub(withLibrary: boolean) {
  const harness = createHarnessFeature(() => ({
    claudeHome: home,
    managedDir: join(root, "managed"),
  }));
  harnessVerbs = harness.verbs;
  const features = [fakeProjects, harness, ...(withLibrary ? [fakeLibrary] : [])];
  const registry = createRegistry(features);
  const bus = createEventBus();
  bus.subscribe((e) => events.push(e));
  const ctx = createVerbContext({ registry, db: openDatabase(":memory:"), bus });
  ctxNow = ctx;
  user = (name, input) => ctx.call!(name, input);
  agent = (name, input) => ctx.as!("agent").call!(name, input);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "harness-library-"));
  home = join(root, "home", ".claude");
  project = join(root, "work", "repo");
  lib = join(root, "dev-hub", "library");
  personal = join(root, "dev-hub", "project-libraries", "repo-1");
  // library.plugins creates it before naming it.
  write(join(personal, ".claude-plugin", "plugin.json"), '{ "name": "personal" }');
  mkdirSync(project, { recursive: true });
  write(join(lib, ".claude-plugin", "plugin.json"), '{ "name": "dev-hub" }');
  events = [];
  hub(true);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const list = async () =>
  (await user("harness.list", { projectId: "p1" })) as {
    files: HarnessFile[];
    plugins: { name: string; path: string }[];
  };
const create = (input: Record<string, unknown>, as = user) =>
  as("harness.create", { projectId: "p1", scope: "library", ...input }) as Promise<{
    file: HarnessFile;
  }>;

describe("the library in harness.list", () => {
  it("lists its skills and agents with scope library, named by the plugin", async () => {
    write(join(lib, "skills", "review", "SKILL.md"), skill("review"));
    write(join(lib, "agents", "scout.md"), "---\nname: scout\ndescription: Scouts\n---\nGo.\n");
    write(join(home, "skills", "review", "SKILL.md"), skill("review"));
    const { files, plugins } = await list();
    expect(plugins).toEqual([
      { name: "dev-hub", path: lib, place: "library" },
      { name: "personal", path: personal, place: "personal" },
    ]);
    expect(files.filter((f) => f.kind !== "rule").map((f) => [f.kind, f.scope, f.name])).toEqual([
      ["skill", "user", "review"],
      ["skill", "library", "dev-hub:review"],
      ["agent", "library", "dev-hub:scout"],
    ]);
    // Namespaced, the library's review overrides nothing and is overridden by nothing.
    expect(files.every((f) => f.shadowedBy === null)).toBe(true);
    const alone = (await user("harness.pluginFiles", {})) as { files: HarnessFile[] };
    expect(alone.files.map((f) => f.name)).toEqual(["dev-hub:review", "dev-hub:scout"]);
  });

  it("lists a plugin folder it is given without asking library.plugins, only a plugin folder", async () => {
    write(join(lib, "skills", "review", "SKILL.md"), skill("review"));
    hub(false);
    const given = (await user("harness.pluginFiles", { plugin: { name: "kit", path: lib } })) as {
      files: HarnessFile[];
    };
    expect(given.files.map((f) => f.name)).toEqual(["kit:review"]);
    const plain = join(root, "plain");
    write(join(plain, "skills", "x", "SKILL.md"), skill("x"));
    await expect(
      user("harness.pluginFiles", { plugin: { name: "x", path: plain } }),
    ).rejects.toThrow(/not a plugin folder/);
    // An agent lists only a folder dev-hub loads.
    const other = join(root, "other-plugin");
    write(join(other, ".claude-plugin", "plugin.json"), '{ "name": "other" }');
    await expect(
      agent("harness.pluginFiles", { plugin: { name: "other", path: other } }),
    ).rejects.toThrow(/not a plugin folder dev-hub loads/);
    hub(true);
    const own = (await agent("harness.pluginFiles", {
      plugin: { name: "dev-hub", path: lib },
    })) as {
      files: HarnessFile[];
    };
    expect(own.files.map((f) => f.name)).toEqual(["dev-hub:review"]);
  });

  it("lists nothing of it when the library is off", async () => {
    write(join(lib, "skills", "review", "SKILL.md"), skill("review"));
    hub(false);
    const { files, plugins } = await list();
    expect(plugins).toEqual([]);
    expect(files.some((f) => f.scope === "library")).toBe(false);
    await expect(create({ kind: "skill", name: "x", content: skill("x") })).rejects.toThrow(
      /library is off/,
    );
  });
});

describe("writing the library", () => {
  it("creates skills and agents in the plugin folder, never a rule", async () => {
    const { file } = await create({ kind: "skill", name: "review", content: skill("review") });
    const path = join(lib, "skills", "review", "SKILL.md");
    expect(file).toMatchObject({ scope: "library", name: "dev-hub:review", path });
    expect(events).toEqual([{ type: "harness.changed", projectId: "p1", path, change: "created" }]);
    const agentText = "---\nname: scout\ndescription: Scouts\n---\nGo.\n";
    await create({ kind: "agent", name: "scout", content: agentText });
    expect(readFileSync(join(lib, "agents", "scout.md"), "utf8")).toBe(agentText);
    await expect(create({ kind: "rule", name: "CLAUDE.md", content: "x" })).rejects.toThrow(
      /skills and agents/,
    );
  });

  it("lets an agent add one named like the user's own: namespaced, it overrides nothing", async () => {
    write(join(home, "skills", "review", "SKILL.md"), skill("review"));
    const { file } = await create(
      { kind: "skill", name: "review", content: skill("review") },
      agent,
    );
    expect(file.name).toBe("dev-hub:review");
  });

  it("lets an agent change content but not allowed-tools, and never delete", async () => {
    const { file } = await create({ kind: "skill", name: "review", content: skill("review") });
    const edit = (content: string) =>
      agent("harness.write", { projectId: "p1", path: file.path, content });
    await edit(skill("review").replace("# review", "# Review carefully"));
    expect(readFileSync(file.path, "utf8")).toContain("Review carefully");
    await expect(edit(skill("review", "allowed-tools: Bash\n"))).rejects.toThrow(
      /allowed-tools .* only the user/,
    );
    await expect(
      create(
        { kind: "skill", name: "wide", content: skill("wide", "allowed-tools: Bash\n") },
        agent,
      ),
    ).rejects.toThrow(/allowed-tools/);
    expect(readFileSync(file.path, "utf8")).not.toContain("allowed-tools");
    // Read back as an agent: the library is part of the harness it may read.
    expect(await agent("harness.read", { projectId: "p1", path: file.path })).toMatchObject({
      file: { scope: "library" },
    });

    const remove = (as: typeof user) => as("harness.delete", { projectId: "p1", path: file.path });
    await expect(remove(agent)).rejects.toThrow(/approv/);
    expect(existsSync(file.path)).toBe(true);
    expect(await remove(user)).toEqual({ deleted: dirname(file.path) });
    expect(existsSync(dirname(file.path))).toBe(false);
    expect(events.map((e) => (e as { change?: string }).change)).toEqual([
      "created",
      "edited",
      "deleted",
    ]);
  });
});

describe("the project's personal library", () => {
  const verb = (name: string) => harnessVerbs.find((v) => v.name === name)!;
  const beyond = (name: string, input: Record<string, unknown>) => {
    const scope = verb(name).scope as { beyond: (i: unknown, c: unknown) => unknown };
    return scope.beyond(verb(name).input.parse(input), ctxNow);
  };

  it("lists its items with scope personal beside the project's own of the same name", async () => {
    write(join(personal!, "agents", "front.md"), "---\nname: front\ndescription: UI\n---\nGo.\n");
    write(
      join(project, ".claude", "agents", "front.md"),
      "---\nname: front\ndescription: x\n---\n",
    );
    write(join(lib, "agents", "front.md"), "---\nname: front\ndescription: y\n---\n");
    const { files } = await list();
    expect(files.filter((f) => f.kind === "agent").map((f) => [f.scope, f.name])).toEqual([
      ["project", "front"],
      ["library", "dev-hub:front"],
      ["personal", "personal:front"],
    ]);
    // Each is known by its own name, so none overrides another (checked on real Claude Code).
    expect(files.every((f) => f.shadowedBy === null)).toBe(true);
  });

  it("creates and edits items there, as the project's own: not beyond the project", async () => {
    const { file } = await create(
      { kind: "skill", name: "front", content: skill("front"), scope: "personal" },
      agent,
    );
    expect(file).toMatchObject({
      scope: "personal",
      name: "personal:front",
      path: join(personal!, "skills", "front", "SKILL.md"),
    });
    await agent("harness.write", {
      projectId: "p1",
      path: file.path,
      content: skill("front") + "More.\n",
    });
    expect(readFileSync(file.path, "utf8")).toContain("More.");
    expect(
      await beyond("harness.create", {
        projectId: "p1",
        kind: "skill",
        scope: "personal",
        name: "x",
        content: "",
      }),
    ).toBe(false);
    expect(
      await beyond("harness.create", {
        projectId: "p1",
        kind: "skill",
        scope: "library",
        name: "x",
        content: "",
      }),
    ).toBe(true);
    expect(await beyond("harness.write", { projectId: "p1", path: file.path, content: "" })).toBe(
      false,
    );
    expect(
      await beyond("harness.write", {
        projectId: "p1",
        path: join(lib, "agents", "a.md"),
        content: "",
      }),
    ).toBe(true);
    await expect(
      create({ kind: "rule", name: "notes", content: "x", scope: "personal" }),
    ).rejects.toThrow(/skills and agents/);
  });

  it("takes nothing while it isn't loaded", async () => {
    personal = null;
    await expect(
      create({ kind: "skill", name: "x", content: skill("x"), scope: "personal" }),
    ).rejects.toThrow(/personal library isn't loaded/);
  });
});
