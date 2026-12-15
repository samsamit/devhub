// The library end to end, wired as the composition root wires it: the real
// library, harness and projects with sessions on a fake Agent SDK. Runs only
// while `library` is installed (the lead's test covers its tools refusing the
// library), so removing the feature (app/package.json, its folder) keeps the
// suite green.

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  createEventBus,
  createRegistry,
  createVerbContext,
  migrate,
  resolveEnabled,
  openDatabase,
  type Feature,
  type HubEvent,
} from "@dev-hub/core";
import { createSessionsFeature } from "@dev-hub/feature-sessions";
import { createFakeQuery } from "@dev-hub/feature-sessions/fake-sdk";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { installedNames, loadFeatures } from "./hub.ts";

// Runs only when the feature and everything it requires are installed.
const installed = await loadFeatures(installedNames());
const runs = (name: string) =>
  resolveEnabled(installed, [name]).features.some((f) => f.name === name);
const libraryInstalled = runs("library");

async function libraryHub() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "dev-hub-library-e2e-")));
  const work = join(home, "work");
  mkdirSync(work);
  // Writes land in a scratch ~/.claude and dev-hub home, never the user's.
  vi.stubEnv("CLAUDE_CONFIG_DIR", join(home, "claude-home"));
  vi.stubEnv("DEV_HUB_HOME", home);
  homes.push(home);
  const fake = createFakeQuery();
  const sessions = createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude" });
  const { createLibraryFeature } = (await import("@dev-hub/feature-library" as string)) as {
    createLibraryFeature: (o: { dir: () => string; personalRoot: () => string }) => Feature;
  };
  const library = createLibraryFeature({
    dir: () => join(home, "library"),
    personalRoot: () => join(home, "project-libraries"),
  });
  const others = await loadFeatures(
    installedNames().filter((n) => n !== "sessions" && n !== "library" && n !== "lead"),
  );
  // What can run of them, as start-up resolves it (a feature missing a requirement is left out).
  const all = [...others, sessions, library];
  const features = resolveEnabled(
    all,
    all.map((f) => f.name),
  ).features;
  const registry = createRegistry(features);
  const db = openDatabase(":memory:");
  migrate(db, features);
  const bus = createEventBus();
  const events: HubEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const ctx = createVerbContext({ registry, db, bus });
  await library.start!(ctx);
  const call = ctx.call!;
  const agent = ctx.as!("agent").call!;
  const { project } = (await call("projects.add", { path: work })) as { project: { id: string } };
  return {
    home,
    work,
    lib: join(home, "library"),
    registry,
    fake,
    events,
    call,
    agent,
    projectId: project.id,
  };
}

const skill = "---\nname: review\ndescription: Reviews a change\n---\n\nReview it.\n";

const homes: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

describe.skipIf(!libraryInstalled)("the library", () => {
  it("is a plugin folder every new session loads, edited through the harness", async () => {
    const h = await libraryHub();
    expect(existsSync(join(h.lib, ".claude-plugin", "plugin.json"))).toBe(true);
    const { file } = (await h.call("harness.create", {
      projectId: h.projectId,
      kind: "skill",
      scope: "library",
      name: "review",
      content: skill,
    })) as { file: { name: string; path: string } };
    expect(file).toEqual(
      expect.objectContaining({
        name: "dev-hub:review",
        path: join(h.lib, "skills", "review", "SKILL.md"),
      }),
    );
    const listed = (await h.call("harness.list", { projectId: h.projectId })) as {
      files: { scope: string; name: string }[];
    };
    expect(listed.files.filter((f) => f.scope === "library").map((f) => f.name)).toEqual([
      "dev-hub:review",
    ]);
    expect(await h.call("library.info", {})).toMatchObject({
      folder: h.lib,
      name: "dev-hub",
      skills: [{ name: "dev-hub:review", description: "Reviews a change", problems: [] }],
      agents: [],
    });

    await h.call("sessions.start", { projectId: h.projectId, prompt: "Hi" });
    // The common library first, then the project's personal one (see below).
    expect(h.fake.runs.at(-1)!.options.plugins).toEqual([
      { type: "local", path: h.lib },
      { type: "local", path: (await personalOf(h)).folder },
    ]);
  });
});

const put = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

/** Every file under `dir` by relative path, with its bytes. */
const tree = (dir: string) =>
  Object.fromEntries(
    readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((rel) => statSync(join(dir, rel)).isFile())
      .sort()
      .map((rel) => [rel, readFileSync(join(dir, rel))]),
  );

describe.skipIf(!libraryInstalled)("library.copy from the library into a project", () => {
  it("copies a skill's whole folder byte for byte, and harness.list shows the copy", async () => {
    const h = await libraryHub();
    const from = join(h.lib, "skills", "review");
    put(join(from, "SKILL.md"), skill);
    put(join(from, "scripts", "x.sh"), "#!/bin/sh\necho x\n");
    chmodSync(join(from, "scripts", "x.sh"), 0o755);
    put(join(from, "references", "y.md"), "# Y\n\u00e9\n");
    const { file } = (await h.call("library.copy", {
      projectId: h.projectId,
      kind: "skill",
      name: "review",
    })) as { file: { path: string; scope: string } };
    const to = join(h.work, ".claude", "skills", "review");
    expect(file).toMatchObject({ scope: "project", path: join(to, "SKILL.md") });
    expect(tree(to)).toEqual(tree(from));
    expect(Object.keys(tree(to))).toHaveLength(3);
    expect(statSync(join(to, "scripts", "x.sh")).mode & 0o777).toBe(0o755);
    expect(h.events).toContainEqual(
      expect.objectContaining({
        type: "harness.changed",
        projectId: h.projectId,
        path: join(to, "SKILL.md"),
        change: "created",
      }),
    );
    const listed = (await h.call("harness.list", { projectId: h.projectId })) as {
      files: { scope: string; name: string; shadowedBy: string | null }[];
    };
    expect(
      listed.files.filter((f) => f.name.endsWith("review")).map((f) => [f.scope, f.name]),
    ).toEqual([
      ["project", "review"],
      ["library", "dev-hub:review"],
    ]);
  });

  it("copies an agent to .claude/agents/<name>.md", async () => {
    const h = await libraryHub();
    const scout = "---\nname: scout\ndescription: Looks around\n---\n\nLook.\n";
    put(join(h.lib, "agents", "scout.md"), scout);
    const { file } = (await h.call("library.copy", {
      projectId: h.projectId,
      kind: "agent",
      name: "scout",
    })) as { file: { path: string; scope: string; name: string } };
    const to = join(h.work, ".claude", "agents", "scout.md");
    expect(file).toMatchObject({ kind: "agent", name: "scout", scope: "project", path: to });
    expect(readFileSync(to, "utf8")).toBe(scout);
  });

  it("refuses a name the project already has and leaves the project's file as it is", async () => {
    const h = await libraryHub();
    put(join(h.lib, "skills", "review", "SKILL.md"), skill);
    put(join(h.lib, "skills", "review", "notes.md"), "library notes\n");
    const mine = join(h.work, ".claude", "skills", "review", "SKILL.md");
    const own = "---\nname: review\ndescription: The project's own\n---\n";
    put(mine, own);
    await expect(
      h.call("library.copy", { projectId: h.projectId, kind: "skill", name: "review" }),
    ).rejects.toThrow(/already has a skill named review/);
    expect(readFileSync(mine, "utf8")).toBe(own);
    expect(existsSync(join(dirname(mine), "notes.md"))).toBe(false);

    // An agent file of another name that answers to the same one clashes too.
    put(join(h.lib, "agents", "scout.md"), "---\nname: scout\ndescription: S\n---\n");
    const other = join(h.work, ".claude", "agents", "finder.md");
    put(other, "---\nname: scout\ndescription: Mine\n---\n");
    await expect(
      h.call("library.copy", { projectId: h.projectId, kind: "agent", name: "scout" }),
    ).rejects.toThrow(/already has an agent named scout/);
    expect(existsSync(join(h.work, ".claude", "agents", "scout.md"))).toBe(false);

    // So does a folder of that name with no SKILL.md; its files stay as they are.
    put(join(h.lib, "skills", "draft", "SKILL.md"), skill.replace("review", "draft"));
    put(join(h.lib, "skills", "draft", "notes.md"), "library\n");
    const draft = join(h.work, ".claude", "skills", "draft", "notes.md");
    put(draft, "mine\n");
    await expect(
      h.call("library.copy", { projectId: h.projectId, kind: "skill", name: "draft" }),
    ).rejects.toThrow(/already has a skill named draft/);
    expect(readdirSync(dirname(draft))).toEqual(["notes.md"]);
    expect(readFileSync(draft, "utf8")).toBe("mine\n");
  });

  it("refuses a library item whose frontmatter name isn't its file name", async () => {
    const h = await libraryHub();
    put(join(h.lib, "agents", "finder.md"), "---\nname: scout\ndescription: S\n---\n");
    await expect(
      h.call("library.copy", { projectId: h.projectId, kind: "agent", name: "finder" }),
    ).rejects.toThrow(/named scout in its frontmatter/);
  });

  it("refuses an agent an item with widening fields; the user may copy it", async () => {
    const h = await libraryHub();
    const wide = "---\nname: deploy\ndescription: Deploys\nallowed-tools: Bash\n---\n";
    put(join(h.lib, "skills", "deploy", "SKILL.md"), wide);
    put(join(h.lib, "skills", "deploy", "run.sh"), "deploy\n");
    const input = { projectId: h.projectId, kind: "skill", name: "deploy" };
    await expect(h.agent("library.copy", input)).rejects.toThrow(/allowed-tools/);
    expect(existsSync(join(h.work, ".claude", "skills", "deploy"))).toBe(false);
    await h.call("library.copy", input);
    expect(readFileSync(join(h.work, ".claude", "skills", "deploy", "SKILL.md"), "utf8")).toBe(
      wide,
    );
  });

  it("refuses an agent a skill with a shell line or a nested harness; the user may copy them", async () => {
    const h = await libraryHub();
    put(join(h.lib, "skills", "sh", "SKILL.md"), skill.replace("review", "sh") + "!`date`\n");
    put(join(h.lib, "skills", "nest", "SKILL.md"), skill.replace("review", "nest"));
    put(join(h.lib, "skills", "nest", ".claude", "skills", "x", "SKILL.md"), skill);
    const copy = (as: typeof h.call, name: string) =>
      as("library.copy", { projectId: h.projectId, kind: "skill", name });
    await expect(copy(h.agent, "sh")).rejects.toThrow(/command/);
    await expect(copy(h.agent, "nest")).rejects.toThrow(/\.claude/);
    expect(existsSync(join(h.work, ".claude"))).toBe(false);
    await copy(h.call, "sh");
    await copy(h.call, "nest");
    expect(existsSync(join(h.work, ".claude", "skills", "nest", ".claude", "skills", "x"))).toBe(
      true,
    );
  });

  it("refuses an item that links outside the library", async () => {
    const h = await libraryHub();
    put(join(h.lib, "skills", "leak", "SKILL.md"), skill.replace("review", "leak"));
    const secret = join(h.home, "secret.txt");
    put(secret, "token\n");
    symlinkSync(secret, join(h.lib, "skills", "leak", "notes.md"));
    await expect(
      h.call("library.copy", { projectId: h.projectId, kind: "skill", name: "leak" }),
    ).rejects.toThrow(/links outside the common library/);
    expect(existsSync(join(h.work, ".claude", "skills", "leak"))).toBe(false);
  });

  it("refuses an item the library doesn't have", async () => {
    const h = await libraryHub();
    await expect(
      h.call("library.copy", { projectId: h.projectId, kind: "agent", name: "nope" }),
    ).rejects.toThrow(/no agent named nope/);
  });
});

const agentText = (name: string, says = name) =>
  `---\nname: ${name}\ndescription: ${says}\n---\n\nSay ${says}.\n`;

/** A second project beside the hub's first, in its own folder. */
async function secondProject(h: Awaited<ReturnType<typeof libraryHub>>) {
  const work = join(h.home, "other");
  mkdirSync(work);
  const { project } = (await h.call("projects.add", { path: work })) as { project: { id: string } };
  return { id: project.id, work };
}

const personalOf = async (h: Awaited<ReturnType<typeof libraryHub>>, projectId = h.projectId) =>
  (await h.call("library.personal", { projectId })) as {
    folder: string;
    name: string;
    problems: string[];
    skills: { name: string }[];
    agents: { name: string; path: string }[];
  };

describe.skipIf(!libraryInstalled)("a project's personal library", () => {
  it("is loaded into that project's sessions only, after the common library", async () => {
    const h = await libraryHub();
    const b = await secondProject(h);
    const { file } = (await h.call("harness.create", {
      projectId: h.projectId,
      kind: "agent",
      scope: "personal",
      name: "front",
      content: agentText("front"),
    })) as { file: { name: string; path: string; scope: string } };
    const mine = await personalOf(h);
    expect(mine.folder.startsWith(join(h.home, "project-libraries", "work-"))).toBe(true);
    expect(file).toMatchObject({ scope: "personal", name: "personal:front" });
    expect(file.path).toBe(join(mine.folder, "agents", "front.md"));
    expect(mine).toMatchObject({
      name: "personal",
      problems: [],
      agents: [{ name: "personal:front" }],
    });

    await h.call("sessions.start", { projectId: h.projectId, prompt: "Hi" });
    expect(h.fake.runs.at(-1)!.options.plugins).toEqual([
      { type: "local", path: h.lib },
      { type: "local", path: mine.folder },
    ]);
    await h.call("sessions.start", { projectId: b.id, prompt: "Hi" });
    const theirs = await personalOf(h, b.id);
    expect(theirs.folder).not.toBe(mine.folder);
    expect(theirs.agents).toEqual([]);
    expect(h.fake.runs.at(-1)!.options.plugins).toEqual([
      { type: "local", path: h.lib },
      { type: "local", path: theirs.folder },
    ]);
    const listed = (await h.call("harness.list", { projectId: b.id })) as {
      files: { name: string }[];
    };
    expect(listed.files.some((f) => f.name.endsWith("front"))).toBe(false);
  });

  it("isn't loaded while named like the common library, and says why", async () => {
    const h = await libraryHub();
    const { folder } = await personalOf(h);
    writeFileSync(join(folder, ".claude-plugin", "plugin.json"), '{ "name": "dev-hub" }');
    const info = await personalOf(h);
    expect(info.problems[0]).toMatch(/like the common library, so it isn't loaded/);
    expect(await h.call("library.plugins", { projectId: h.projectId })).toEqual({
      plugins: [{ name: "dev-hub", path: h.lib, place: "library" }],
    });
  });

  it("stays when the project is removed and is found again when the folder is added back", async () => {
    const h = await libraryHub();
    await h.call("harness.create", {
      projectId: h.projectId,
      kind: "agent",
      scope: "personal",
      name: "front",
      content: agentText("front"),
    });
    const { folder } = await personalOf(h);
    await h.call("projects.remove", { id: h.projectId });
    expect(existsSync(join(folder, "agents", "front.md"))).toBe(true);
    const { project } = (await h.call("projects.add", { path: h.work })) as {
      project: { id: string };
    };
    expect(await personalOf(h, project.id)).toMatchObject({
      folder,
      agents: [{ name: "personal:front" }],
    });
  });

  it("refuses a project that doesn't exist, creating nothing", async () => {
    const h = await libraryHub();
    await expect(h.call("library.plugins", { projectId: "nope" })).rejects.toThrow(/no project/);
    expect(existsSync(join(h.home, "project-libraries"))).toBe(false);
  });
});

describe.skipIf(!libraryInstalled)("library.copy and library.move between the three places", () => {
  it("copies a project's skill into its personal library and on into the common library", async () => {
    const h = await libraryHub();
    const own = join(h.work, ".claude", "skills", "review");
    put(join(own, "SKILL.md"), skill);
    put(join(own, "notes.md"), "notes\n");
    const copy = (from: string, to: string) =>
      h.call("library.copy", {
        projectId: h.projectId,
        kind: "skill",
        name: "review",
        from,
        to,
      }) as Promise<{
        file: { scope: string; name: string; path: string };
      }>;
    const { folder } = await personalOf(h);
    expect((await copy("project", "personal")).file).toMatchObject({
      scope: "personal",
      name: "personal:review",
      path: join(folder, "skills", "review", "SKILL.md"),
    });
    expect(tree(join(folder, "skills", "review"))).toEqual(tree(own));
    expect((await copy("personal", "library")).file).toMatchObject({ name: "dev-hub:review" });
    expect(tree(join(h.lib, "skills", "review"))).toEqual(tree(own));
    await expect(copy("library", "personal")).rejects.toThrow(
      /personal library already has a skill named review/,
    );
    await expect(copy("project", "project")).rejects.toThrow(/both project/);
  });

  it("moves an item: the copy, then the original deleted; only the user moves", async () => {
    const h = await libraryHub();
    put(join(h.lib, "agents", "front.md"), agentText("front"));
    const input = {
      projectId: h.projectId,
      kind: "agent",
      name: "front",
      from: "library",
      to: "personal",
    };
    await expect(h.agent("library.move", input)).rejects.toThrow(/approv/);
    const { file } = (await h.call("library.move", input)) as { file: { path: string } };
    expect(readFileSync(file.path, "utf8")).toBe(agentText("front"));
    expect(existsSync(join(h.lib, "agents", "front.md"))).toBe(false);
    expect(
      h.events
        .filter((e) => e.type === "harness.changed")
        .map((e) => (e as { change?: string }).change),
    ).toEqual(["created", "deleted"]);
    // A refused move leaves the original where it was.
    put(join(h.work, ".claude", "agents", "front.md"), agentText("front", "mine"));
    await expect(
      h.call("library.move", { ...input, from: "personal", to: "project" }),
    ).rejects.toThrow(/already has an agent named front/);
    expect(existsSync(file.path)).toBe(true);
  });

  it("refuses to move out of a personal library that isn't loaded, copying nothing", async () => {
    const h = await libraryHub();
    const { folder } = await personalOf(h);
    put(join(folder, "agents", "front.md"), agentText("front"));
    writeFileSync(join(folder, ".claude-plugin", "plugin.json"), '{ "name": "dev-hub" }');
    const input = { projectId: h.projectId, kind: "agent", name: "front", from: "personal" };
    await expect(h.call("library.move", { ...input, to: "project" })).rejects.toThrow(
      /isn't loaded .* copy it instead/,
    );
    expect(existsSync(join(h.work, ".claude", "agents", "front.md"))).toBe(false);
    expect(existsSync(join(folder, "agents", "front.md"))).toBe(true);
    // A copy reads the folder itself, so it still works.
    await h.call("library.copy", { ...input, to: "project" });
    expect(existsSync(join(h.work, ".claude", "agents", "front.md"))).toBe(true);
  });

  it("keeps an agent's copy into the common library beyond its project; the personal one isn't", async () => {
    const h = await libraryHub();
    const verb = h.registry.verbs.get("library.copy")!;
    const scope = verb.scope as { beyond: (i: unknown) => boolean };
    const input = (to: string) =>
      verb.input.parse({ projectId: h.projectId, kind: "skill", name: "x", from: "project", to });
    expect(scope.beyond(input("library"))).toBe(true);
    expect(scope.beyond(input("personal"))).toBe(false);
  });
});
