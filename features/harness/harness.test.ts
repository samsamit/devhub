// The harness verbs at the verb seam, over temp folders standing in for
// ~/.claude, the managed policy and a project.

import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createEventBus, openDatabase, VerbFailure, type VerbContext } from "@dev-hub/core";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import type { HarnessFile } from "./files.ts";
import { createHarnessFeature } from "./manifest.ts";
import type { Setting, SettingsFile } from "./settings.ts";

let root: string;
let home: string;
let managed: string;
let project: string;
let ctx: VerbContext;
const feature = createHarnessFeature(() => ({ claudeHome: home, managedDir: managed }));

const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "harness-"));
  home = join(root, "home", ".claude");
  managed = join(root, "managed");
  project = join(root, "work", "repo");
  mkdirSync(project, { recursive: true });
  ctx = {
    db: openDatabase(":memory:"),
    emit: createEventBus().emit,
    call: async (name) => {
      if (name !== "projects.list") throw new Error(`unexpected verb ${name}`);
      return { projects: [{ id: "p1", name: "repo", path: project, addedAt: "" }] };
    },
  };
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

async function verb<T>(name: string, input: unknown): Promise<T> {
  const v = feature.verbs.find((x) => x.name === `harness.${name}`)!;
  return v.output.parse(await v.run(v.input.parse(input), ctx)) as T;
}

const list = async () => (await verb<{ files: HarnessFile[] }>("list", { projectId: "p1" })).files;
const settings = () =>
  verb<{ files: SettingsFile[]; settings: Setting[] }>("settings", { projectId: "p1" });

const skill = (name: string, description = `Use for ${name}`) =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`;

describe("harness.list", () => {
  it("lists skills, agents and rules from the user, the project and the managed policy", async () => {
    write(join(home, "skills", "commit", "SKILL.md"), skill("commit"));
    write(join(project, ".claude", "skills", "deploy", "SKILL.md"), skill("deploy"));
    write(
      join(project, ".claude", "agents", "reviewer.md"),
      "---\nname: reviewer\ndescription: Reviews code\n---\nReview.",
    );
    write(join(home, "CLAUDE.md"), "Be brief.");
    write(join(project, "CLAUDE.md"), "# Repo rules");
    write(join(project, "CLAUDE.local.md"), "Mine.");
    write(
      join(project, ".claude", "rules", "ui", "tokens.md"),
      "---\npaths: web/**\n---\nUse tokens.",
    );
    write(join(managed, "CLAUDE.md"), "Policy.");
    write(join(root, "work", "CLAUDE.md"), "Above the repo.");

    const files = await list();
    expect(files.map((f) => [f.kind, f.scope, f.name])).toEqual([
      ["skill", "user", "commit"],
      ["skill", "project", "deploy"],
      ["agent", "project", "reviewer"],
      ["rule", "managed", "CLAUDE.md"],
      ["rule", "user", "CLAUDE.md"],
      ["rule", "parent", "work/CLAUDE.md"],
      ["rule", "project", ".claude/rules/ui/tokens.md"],
      ["rule", "project", "CLAUDE.md"],
      ["rule", "local", "CLAUDE.local.md"],
    ]);
    expect(files[1]).toEqual({
      kind: "skill",
      name: "deploy",
      description: "Use for deploy",
      scope: "project",
      path: join(project, ".claude", "skills", "deploy", "SKILL.md"),
      problems: [],
      shadowedBy: null,
    });
    expect(files.find((f) => f.name.endsWith("tokens.md"))?.description).toBe(
      "Applies to files matching web/**",
    );
  });

  it("writes a rule's summary as plain text, without inline markdown", async () => {
    write(
      join(project, "CLAUDE.md"),
      "# Repo\n\nMoney is in `amount_cents`, **never** floats; see [the guide](docs/money.md).\n",
    );
    const rule = (await list()).find((f) => f.name === "CLAUDE.md" && f.scope === "project");
    expect(rule?.description).toBe("Money is in amount_cents, never floats; see the guide.");
  });

  it("keeps globs and names in code as written in a rule's summary", async () => {
    write(
      join(project, "CLAUDE.md"),
      "Applies to `**/*.ts`; keep `__init__.py` empty; see [x](https://e.x/a_(b)) now.\n",
    );
    const rule = (await list()).find((f) => f.name === "CLAUDE.md" && f.scope === "project");
    expect(rule?.description).toBe("Applies to **/*.ts; keep __init__.py empty; see x now.");
  });

  it("names the problems Claude Code would trip on", async () => {
    write(join(home, "skills", "broken", "SKILL.md"), "---\nname: [oops\n---\nbody");
    write(join(home, "skills", "vague", "SKILL.md"), "---\nname: vague\n---\n# Vague\n");
    write(join(home, "skills", "Bad Name", "SKILL.md"), skill("Bad Name"));
    mkdirSync(join(home, "skills", "empty"), { recursive: true });
    write(join(home, "agents", "nameless.md"), "---\ndescription: Does things\n---\n");
    write(join(home, "agents", "bare.md"), "Just text.");
    write(join(project, ".claude", "rules", "odd.md"), "---\npaths: 3\n---\n");
    write(join(project, "CLAUDE.md"), "---\nunclosed: true\n");

    const problems = Object.fromEntries((await list()).map((f) => [f.name, f.problems]));
    expect(problems.broken?.[0]).toMatch(/^frontmatter is not valid YAML/);
    expect(problems.vague).toEqual(["no description, so Claude can't tell when to use it"]);
    expect(problems["Bad Name"]).toEqual([
      "name must be lowercase letters, digits and hyphens (at most 64)",
    ]);
    expect(problems.empty).toEqual(["no SKILL.md in the skill's folder, so Claude doesn't see it"]);
    expect(problems.nameless).toEqual(["no name in the frontmatter"]);
    expect(problems.bare).toEqual(["no frontmatter; an agent needs name and description"]);
    expect(problems[".claude/rules/odd.md"]).toEqual(["paths must be a glob or a list of globs"]);
    expect(problems["CLAUDE.md"]).toEqual(["frontmatter has no closing ---"]);
  });

  it("marks the file another of the same name wins over: user skills, project agents", async () => {
    write(join(home, "skills", "commit", "SKILL.md"), skill("commit"));
    write(join(project, ".claude", "skills", "commit", "SKILL.md"), skill("commit"));
    write(join(home, "agents", "a.md"), "---\nname: tester\ndescription: Tests\n---\n");
    write(
      join(project, ".claude", "agents", "b.md"),
      "---\nname: tester\ndescription: Tests\n---\n",
    );

    const files = await list();
    const at = (kind: string, scope: string) =>
      files.find((f) => f.kind === kind && f.scope === scope)!;
    expect(at("skill", "user").shadowedBy).toBeNull();
    expect(at("skill", "project").shadowedBy).toBe(at("skill", "user").path);
    expect(at("agent", "project").shadowedBy).toBeNull();
    expect(at("agent", "user").shadowedBy).toBe(at("agent", "project").path);
  });

  it("returns nothing for a project without a harness, and refuses an unknown project", async () => {
    expect(await list()).toEqual([]);
    await expect(verb("list", { projectId: "nope" })).rejects.toThrow(VerbFailure);
  });
});

describe("harness.list, files Claude Code can't use", () => {
  it("takes a skill's first paragraph when it has no description, as Claude Code does", async () => {
    write(join(home, "skills", "plain", "SKILL.md"), "# Plain\n\nFormats\nthe output.\n\nMore.");
    const [file] = await list();
    expect(file).toMatchObject({ description: "Formats the output.", problems: [] });
  });

  it("describes a rule by its first paragraph, or by the files it applies to", async () => {
    write(
      join(project, "CLAUDE.md"),
      "@AGENTS.md\n\n<!-- for agents -->\n\n# Repo\n\n```sh\npnpm i\n```\n\nMoney is stored\nin cents.\n\n## More\n",
    );
    write(join(project, ".claude", "rules", "ts.md"), "---\npaths: src/**\n---\n\nUse strict.\n");
    const rules = (await list()).filter((f) => f.kind === "rule");
    expect(Object.fromEntries(rules.map((r) => [r.name, r.description]))).toEqual({
      "CLAUDE.md": "Money is stored in cents.",
      ".claude/rules/ts.md": "Applies to files matching src/**",
    });
  });

  it("lets a broken file win no name: the valid one stays in force", async () => {
    write(join(home, "agents", "reviewer.md"), "---\nname: reviewer\ndescription: Reviews\n---\n");
    write(join(project, ".claude", "agents", "reviewer.md"), "No frontmatter.");
    write(join(home, "skills", "commit", "SKILL.md"), skill("commit"));
    mkdirSync(join(project, ".claude", "skills", "commit"), { recursive: true });
    write(join(project, ".claude", "skills", "x", "SKILL.md"), "---\nname: commit\n: bad\n---\n");

    for (const f of await list()) {
      if (f.scope === "user") expect(f.shadowedBy, f.path).toBeNull();
    }
  });

  it("lists a file too big or unreadable with a problem instead of failing", async () => {
    write(join(project, ".claude", "rules", "big.md"), "x".repeat(1024 * 1024 + 1));
    const locked = join(project, ".claude", "agents", "locked.md");
    write(locked, "---\nname: locked\ndescription: Locked\n---\n");
    chmodSync(locked, 0);
    const problems = Object.fromEntries((await list()).map((f) => [f.name, f.problems]));
    expect(problems[".claude/rules/big.md"]).toEqual(["over 1 MB, so it was not read"]);
    if (process.getuid?.() !== 0) expect(problems.locked).toEqual(["can't be read (EACCES)"]);
    await expect(
      verb("read", { projectId: "p1", path: join(project, ".claude", "rules", "big.md") }),
    ).rejects.toThrow(/over the/);
  });
});

describe("harness.read", () => {
  it("refuses an agent a rule that links outside the harness, and lets the user read it", async () => {
    const secret = join(root, "elsewhere", "credentials");
    write(secret, "token=abc");
    const link = join(project, ".claude", "rules", "notes.md");
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(secret, link);

    await expect(verb("read", { projectId: "p1", path: link })).resolves.toMatchObject({
      content: "token=abc",
    });
    ctx = { ...ctx, caller: "agent" };
    await expect(verb("read", { projectId: "p1", path: link })).rejects.toThrow(
      /outside the harness/,
    );
    const inside = join(project, ".claude", "rules", "inside.md");
    write(join(project, "docs", "rule.md"), "Rule.");
    symlinkSync(join(project, "docs", "rule.md"), inside);
    await expect(verb("read", { projectId: "p1", path: inside })).resolves.toMatchObject({
      content: "Rule.",
    });
  });

  it("returns a listed file's text, frontmatter and body", async () => {
    const path = join(project, ".claude", "skills", "deploy", "SKILL.md");
    write(path, skill("deploy"));
    const read = await verb<{
      file: HarnessFile;
      content: string;
      frontmatter: Record<string, unknown> | null;
      body: string;
    }>("read", { projectId: "p1", path });
    expect(read.file.name).toBe("deploy");
    expect(read.content).toBe(skill("deploy"));
    expect(read.frontmatter).toEqual({ name: "deploy", description: "Use for deploy" });
    expect(read.body).toBe("\n# deploy\n");
  });

  it("refuses a file that isn't one of the project's harness files", async () => {
    write(join(project, "secret.md"), "no");
    write(join(home, "settings.json"), "{}");
    for (const path of [
      join(project, "secret.md"),
      join(home, "settings.json"),
      join(project, ".claude", "skills", "..", "..", "secret.md"),
    ]) {
      await expect(verb("read", { projectId: "p1", path })).rejects.toThrow(VerbFailure);
    }
  });

  it("says a file that is gone may have been moved or deleted, and where the files are listed", async () => {
    const path = join(project, ".claude", "skills", "gone", "SKILL.md");
    const error = await verb("read", { projectId: "p1", path }).catch((e: unknown) => e);
    expect(String(error)).toMatch(/may have been moved or deleted/);
    expect(String(error)).toMatch(/harness\.list lists them/);
  });

  it("refuses a listed skill folder that has no SKILL.md", async () => {
    mkdirSync(join(home, "skills", "empty"), { recursive: true });
    const path = join(home, "skills", "empty", "SKILL.md");
    await expect(verb("read", { projectId: "p1", path })).rejects.toThrow(/doesn't exist/);
  });
});

describe("harness.settings", () => {
  const byKey = (s: Setting[]) => Object.fromEntries(s.map((x) => [x.key, x]));
  const userPath = () => join(home, "settings.json");
  const projectPath = () => join(project, ".claude", "settings.json");
  const localPath = () => join(project, ".claude", "settings.local.json");
  const managedPath = () => join(managed, "managed-settings.json");

  it("names the winning file of each value and the values it overrides", async () => {
    write(userPath(), JSON.stringify({ model: "opus", permissions: { defaultMode: "plan" } }));
    write(projectPath(), JSON.stringify({ model: "sonnet", theme: "dark" }));
    write(localPath(), JSON.stringify({ model: "haiku" }));

    const { files, settings: s } = await settings();
    expect(files.map((f) => [f.scope, f.state])).toEqual([
      ["user", "read"],
      ["project", "read"],
      ["local", "read"],
      ["managed", "missing"],
    ]);
    const keys = byKey(s);
    expect(Object.keys(keys)).toEqual(["model", "permissions.defaultMode", "theme"]);
    expect(keys.model).toEqual({
      key: "model",
      kind: "value",
      value: "haiku",
      from: { scope: "local", path: localPath() },
      overrides: [
        { scope: "project", path: projectPath(), value: "sonnet" },
        { scope: "user", path: userPath(), value: "opus" },
      ],
      entries: [],
      description: expect.stringContaining("Override the default model"),
    });
    expect(keys["permissions.defaultMode"]?.from?.scope).toBe("user");
  });

  it("says what each setting does in Claude's words, without the docs links", async () => {
    write(
      projectPath(),
      JSON.stringify({
        model: "sonnet",
        permissions: { allow: ["Read"] },
        hooks: { PostToolUse: [{ matcher: "Edit", hooks: [{ type: "command", command: "x" }] }] },
        env: { FOO: "1" },
        notASetting: true,
      }),
    );
    const keys = byKey((await settings()).settings);
    expect(keys.model?.description).toMatch(/^Override the default model used by Claude Code\./);
    expect(keys.model?.description).not.toMatch(/See https?:/);
    expect(keys["permissions.allow"]?.description).toBe(
      "List of permission rules for allowed operations",
    );
    expect(keys["hooks.PostToolUse"]?.description).toBe("Hooks that run after tool completion");
    expect(keys["env.FOO"]?.description).toMatch(/environment variable/i);
    expect(keys.notASetting?.description).toBeNull();
  });

  it("keeps a setting's description to what it does, and gives a map's entries the map's", async () => {
    write(
      projectPath(),
      JSON.stringify({
        permissions: { defaultMode: "plan" },
        enabledPlugins: { "formatter@tools": true },
        modelOverrides: { "claude-3.5": "x" },
        statusLine: { type: "command", command: "x", unknownField: 1 },
      }),
    );
    const keys = byKey((await settings()).settings);
    // The schema's first line, not its list of modes or maintainer notes.
    expect(keys["permissions.defaultMode"]?.description).toBe("Default permission mode.");
    expect(keys["enabledPlugins.formatter@tools"]?.description).toMatch(/^Enabled plugins/);
    expect(keys["enabledPlugins.formatter@tools"]?.description).not.toMatch(/Example:/);
    // A model id holds a dot, so the key splits further than the map goes.
    expect(keys["modelOverrides.claude-3.5"]?.description).toBeTruthy();
    expect(keys["statusLine.unknownField"]?.description).toBeNull();
  });

  it("joins permission rules across files, each naming its file, without repeats in force", async () => {
    write(userPath(), JSON.stringify({ permissions: { allow: ["Bash(ls)", "Read"] } }));
    write(projectPath(), JSON.stringify({ permissions: { allow: ["Read", "Edit"] } }));

    const allow = byKey((await settings()).settings)["permissions.allow"]!;
    expect(allow.kind).toBe("list");
    expect(allow.value).toEqual(["Bash(ls)", "Read", "Edit"]);
    expect(allow.entries.map((e) => [e.scope, e.value])).toEqual([
      ["user", "Bash(ls)"],
      ["user", "Read"],
      ["project", "Read"],
      ["project", "Edit"],
    ]);
  });

  it("lets the managed policy win and drop others' rules when it allows only its own", async () => {
    write(projectPath(), JSON.stringify({ model: "opus", permissions: { allow: ["Edit"] } }));
    write(
      managedPath(),
      JSON.stringify({
        model: "sonnet",
        allowManagedPermissionRulesOnly: true,
        permissions: { allow: ["Read"] },
      }),
    );

    const keys = byKey((await settings()).settings);
    expect(keys.model?.from?.scope).toBe("managed");
    expect(keys["permissions.allow"]?.value).toEqual(["Read"]);
    expect(keys["permissions.allow"]?.entries[0]?.ignored).toBe(
      "the managed policy allows only its own permission rules",
    );
  });

  it("shows env values only as set or empty", async () => {
    write(userPath(), JSON.stringify({ env: { TOKEN: "s3cret", EMPTY: "" } }));
    write(localPath(), JSON.stringify({ env: { TOKEN: "other" } }));

    const keys = byKey((await settings()).settings);
    expect(keys["env.TOKEN"]?.value).toBe("(set)");
    expect(keys["env.TOKEN"]?.overrides[0]?.value).toBe("(set)");
    expect(keys["env.EMPTY"]?.value).toBe("(empty)");
    expect(JSON.stringify(keys)).not.toContain("s3cret");
  });

  it("drops others' hooks when the managed policy allows only its own", async () => {
    const hook = (command: string) => [{ hooks: [{ type: "command", command }] }];
    write(userPath(), JSON.stringify({ hooks: { Stop: hook("mine") } }));
    write(
      managedPath(),
      JSON.stringify({ allowManagedHooksOnly: true, hooks: { Stop: hook("org") } }),
    );
    const stop = byKey((await settings()).settings)["hooks.Stop"]!;
    expect(stop.value).toEqual(hook("org"));
    expect(stop.entries.map((e) => [e.scope, e.ignored])).toEqual([
      ["user", "the managed policy allows only its own hooks"],
      ["managed", null],
    ]);
  });

  it("leaves out an empty object, which sets nothing, and masks env values of any type", async () => {
    write(userPath(), JSON.stringify({ env: { PORT: 5280, OFF: null } }));
    write(localPath(), JSON.stringify({ env: {} }));
    const keys = byKey((await settings()).settings);
    expect(Object.keys(keys)).toEqual(["env.OFF", "env.PORT"]);
    expect(keys["env.PORT"]?.value).toBe("(set)");
    expect(keys["env.OFF"]?.value).toBe("(empty)");
  });

  it("reports a file Claude Code ignores and leaves its values out", async () => {
    write(userPath(), "{ not json");
    write(projectPath(), "[1]");
    const { files, settings: s } = await settings();
    expect(files[0]?.state).toBe("invalid");
    expect(files[0]?.problems[0]).toMatch(/^not valid JSON/);
    expect(files[1]).toMatchObject({ state: "invalid", problems: ["not a JSON object"] });
    expect(s).toEqual([]);
  });
});
