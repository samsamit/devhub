// The harness's write and approve verbs at the verb seam, over temp folders
// standing in for ~/.claude, the managed policy and a project.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  createEventBus,
  openDatabase,
  VerbFailure,
  type HubEvent,
  type VerbContext,
} from "@dev-hub/core";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import type { HarnessFile } from "./files.ts";
import { createHarnessFeature } from "./manifest.ts";

let root: string;
let home: string;
let managed: string;
let project: string;
let events: HubEvent[];
let ctx: VerbContext;
const feature = createHarnessFeature(() => ({ claudeHome: home, managedDir: managed }));

const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const read = (path: string) => readFileSync(path, "utf8");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "harness-edit-"));
  home = join(root, "home", ".claude");
  managed = join(root, "managed");
  project = join(root, "work", "repo");
  mkdirSync(project, { recursive: true });
  events = [];
  const bus = createEventBus();
  bus.subscribe((e) => events.push(e));
  ctx = {
    db: openDatabase(":memory:"),
    emit: bus.emit,
    call: async (name) => {
      if (name !== "projects.list") throw new Error(`unexpected verb ${name}`);
      return { projects: [{ id: "p1", name: "repo", path: project, addedAt: "" }] };
    },
  };
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

async function verb<T>(name: string, input: Record<string, unknown>, as = ctx): Promise<T> {
  const v = feature.verbs.find((x) => x.name === `harness.${name}`)!;
  return v.output.parse(await v.run(v.input.parse({ projectId: "p1", ...input }), as)) as T;
}
const agent = () => ({ ...ctx, caller: "agent" as const });

const skill = (name: string, extra = "") =>
  `---\nname: ${name}\ndescription: Use for ${name}\n${extra}---\n\n# ${name}\n`;
const agentFile = (name: string, extra = "") =>
  `---\nname: ${name}\ndescription: Does ${name}\n${extra}---\nWork.\n`;

const create = (input: Record<string, unknown>, as = ctx) =>
  verb<{ file: HarnessFile }>("create", input, as);
const edit = (input: Record<string, unknown>, as = ctx) =>
  verb<{ file: HarnessFile }>("write", input, as);
const remove = (path: string) => verb<{ deleted: string }>("delete", { path });
const setSetting = (input: Record<string, unknown>) => verb<{ path: string }>("setSetting", input);

describe("harness.create", () => {
  it("creates a skill in its own folder and returns its listing entry", async () => {
    const { file } = await create({
      kind: "skill",
      scope: "project",
      name: "deploy",
      content: skill("deploy"),
    });
    const path = join(project, ".claude", "skills", "deploy", "SKILL.md");
    expect(read(path)).toBe(skill("deploy"));
    expect(file).toMatchObject({ kind: "skill", name: "deploy", scope: "project", path });
    expect(events).toEqual([{ type: "harness.changed", projectId: "p1", path, change: "created" }]);
  });

  it("puts agents, rules and the memory files where Claude Code reads them", async () => {
    await create({
      kind: "agent",
      scope: "user",
      name: "reviewer",
      content: agentFile("reviewer"),
    });
    await create({ kind: "rule", scope: "project", name: "ui/tokens", content: "Use tokens." });
    await create({ kind: "rule", scope: "project", name: "CLAUDE.md", content: "# Repo" });
    await create({ kind: "rule", scope: "user", name: "CLAUDE.md", content: "Be brief." });
    await create({ kind: "rule", scope: "local", name: "CLAUDE.local.md", content: "Mine." });

    expect(read(join(home, "agents", "reviewer.md"))).toBe(agentFile("reviewer"));
    expect(read(join(project, ".claude", "rules", "ui", "tokens.md"))).toBe("Use tokens.");
    expect(read(join(project, "CLAUDE.md"))).toBe("# Repo");
    expect(read(join(home, "CLAUDE.md"))).toBe("Be brief.");
    expect(read(join(project, "CLAUDE.local.md"))).toBe("Mine.");
  });

  it("refuses a file that would be broken, writing nothing", async () => {
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ kind: "skill", name: "x", content: "---\nname: [oops\n---\n" }, /not valid YAML/],
      [{ kind: "skill", name: "x", content: "---\nname: x\n---\n# X\n" }, /no description/],
      [{ kind: "agent", name: "x", content: "---\ndescription: d\n---\n" }, /no name/],
      [{ kind: "rule", name: "odd", content: "---\npaths: 3\n---\n" }, /paths must be/],
      [{ kind: "skill", name: "x", content: skill("y") }, /frontmatter name "y" .* "x"/],
      [{ kind: "skill", name: "Bad Name", content: skill("Bad Name") }, /lowercase letters/],
      [{ kind: "rule", name: "../escape", content: "x" }, /rule name/],
      [{ kind: "skill", scope: "local", name: "x", content: skill("x") }, /local scope/],
      [{ kind: "rule", scope: "local", name: "notes", content: "x" }, /CLAUDE\.local\.md/],
    ];
    for (const [input, message] of cases) {
      await expect(create({ scope: "project", ...input })).rejects.toThrow(message);
    }
    expect(existsSync(join(project, ".claude"))).toBe(false);
    expect(events).toEqual([]);
  });

  it("refuses to overwrite an existing file", async () => {
    write(join(project, ".claude", "skills", "deploy", "SKILL.md"), "mine");
    await expect(
      create({ kind: "skill", scope: "project", name: "deploy", content: skill("deploy") }),
    ).rejects.toThrow(/already exists/);
    expect(read(join(project, ".claude", "skills", "deploy", "SKILL.md"))).toBe("mine");
  });

  it("refuses an agent a file that widens what agents may do, and lets the user create it", async () => {
    const widening = agentFile("free", "permissionMode: bypassPermissions\n");
    const input = { kind: "agent", scope: "project", name: "free", content: widening };
    await expect(create(input, agent())).rejects.toThrow(/permissionMode.*only the user/);
    const tools = skill("sh", "allowed-tools: Bash\n");
    await expect(
      create({ kind: "skill", scope: "project", name: "sh", content: tools }, agent()),
    ).rejects.toThrow(/allowed-tools/);
    await create(input);
    expect(read(join(project, ".claude", "agents", "free.md"))).toBe(widening);
  });

  it("refuses an agent a folder that links outside the harness", async () => {
    const outside = join(root, "elsewhere");
    mkdirSync(outside);
    mkdirSync(join(project, ".claude"), { recursive: true });
    symlinkSync(outside, join(project, ".claude", "skills"));
    const input = { kind: "skill", scope: "project", name: "x", content: skill("x") };
    await expect(create(input, agent())).rejects.toThrow(/outside the harness/);
    expect(existsSync(join(outside, "x"))).toBe(false);
  });
});

describe("harness.write", () => {
  const path = () => join(project, ".claude", "agents", "reviewer.md");

  it("replaces a listed file's content and returns its new listing entry", async () => {
    write(path(), agentFile("reviewer"));
    const { file } = await edit({ path: path(), content: agentFile("reviewer", "model: haiku\n") });
    expect(read(path())).toBe(agentFile("reviewer", "model: haiku\n"));
    expect(file).toMatchObject({ kind: "agent", name: "reviewer", problems: [] });
    expect(events).toEqual([
      { type: "harness.changed", projectId: "p1", path: path(), change: "edited" },
    ]);
  });

  it("refuses content that would break the file", async () => {
    write(path(), agentFile("reviewer"));
    await expect(edit({ path: path(), content: "---\ndescription: d\n---\n" })).rejects.toThrow(
      /no name in the frontmatter/,
    );
    expect(read(path())).toBe(agentFile("reviewer"));
  });

  it("refuses when the file changed since the caller read it", async () => {
    write(path(), agentFile("reviewer"));
    await expect(
      edit({ path: path(), content: agentFile("reviewer"), previous: "old text" }),
    ).rejects.toThrow(/changed since/);
    await edit({
      path: path(),
      content: agentFile("reviewer", "model: haiku\n"),
      previous: agentFile("reviewer"),
    });
  });

  it("refuses files it may not change: unlisted, managed policy, folders above", async () => {
    write(join(managed, "CLAUDE.md"), "Policy.");
    write(join(root, "work", "CLAUDE.md"), "Above.");
    write(join(project, "notes.md"), "Not harness.");
    await expect(edit({ path: join(managed, "CLAUDE.md"), content: "x" })).rejects.toThrow(
      /managed policy/,
    );
    await expect(edit({ path: join(root, "work", "CLAUDE.md"), content: "x" })).rejects.toThrow(
      /folder above/,
    );
    await expect(edit({ path: join(project, "notes.md"), content: "x" })).rejects.toThrow(
      /not among this project.s skills, agents and rules/,
    );
  });

  it("refuses an agent a change to fields that widen what agents may do", async () => {
    write(path(), agentFile("reviewer", "tools: Read\n"));
    await expect(
      edit({ path: path(), content: agentFile("reviewer", "tools: Read, Bash\n") }, agent()),
    ).rejects.toThrow(/tools.*only the user/);
    // Other edits stay open to agents.
    await edit(
      { path: path(), content: agentFile("reviewer", "tools: Read\nmodel: haiku\n") },
      agent(),
    );
    await edit({ path: path(), content: agentFile("reviewer", "tools: Read, Bash\n") });
    expect(read(path())).toBe(agentFile("reviewer", "tools: Read, Bash\n"));
  });

  it("refuses an agent a rule that links outside the harness", async () => {
    const secret = join(root, "secret.txt");
    writeFileSync(secret, "keep");
    mkdirSync(join(project, ".claude", "rules"), { recursive: true });
    symlinkSync(secret, join(project, ".claude", "rules", "x.md"));
    const rule = join(project, ".claude", "rules", "x.md");
    await expect(edit({ path: rule, content: "gone" }, agent())).rejects.toThrow(
      /outside the harness/,
    );
    expect(read(secret)).toBe("keep");
  });
});

describe("harness.delete", () => {
  it("is an approve verb, kept from agents", () => {
    const risk = (name: string) => feature.verbs.find((v) => v.name === name)?.risk;
    expect(risk("harness.delete")).toBe("approve");
    expect(risk("harness.setSetting")).toBe("approve");
    expect(risk("harness.create")).toBe("write");
    expect(risk("harness.write")).toBe("write");
  });

  it("removes a skill's whole folder, and an agent or rule file", async () => {
    const skillPath = join(home, "skills", "deploy", "SKILL.md");
    write(skillPath, skill("deploy"));
    write(join(home, "skills", "deploy", "run.sh"), "echo");
    const rule = join(project, ".claude", "rules", "x.md");
    write(rule, "Rule.");

    expect(await remove(skillPath)).toEqual({ deleted: join(home, "skills", "deploy") });
    await remove(rule);
    expect(existsSync(join(home, "skills", "deploy"))).toBe(false);
    expect(existsSync(rule)).toBe(false);
    expect(events.map((e) => e.change)).toEqual(["deleted", "deleted"]);
  });

  it("removes only the link when a skill folder is a link", async () => {
    const real = join(root, "shared", "deploy");
    write(join(real, "SKILL.md"), skill("deploy"));
    mkdirSync(join(home, "skills"), { recursive: true });
    symlinkSync(real, join(home, "skills", "deploy"));
    await remove(join(home, "skills", "deploy", "SKILL.md"));
    expect(existsSync(join(home, "skills", "deploy"))).toBe(false);
    expect(read(join(real, "SKILL.md"))).toBe(skill("deploy"));
  });

  it("refuses the managed policy's files", async () => {
    write(join(managed, "CLAUDE.md"), "Policy.");
    await expect(remove(join(managed, "CLAUDE.md"))).rejects.toThrow(VerbFailure);
    expect(existsSync(join(managed, "CLAUDE.md"))).toBe(true);
  });
});

describe("harness.setSetting", () => {
  const projectSettings = () => join(project, ".claude", "settings.json");

  it("sets a value in place, keeping the rest of the file and its order", async () => {
    write(
      projectSettings(),
      '{\n    "model": "opus",\n    "permissions": {\n        "allow": ["Read"],\n        "defaultMode": "default"\n    },\n    "z": 1\n}\n',
    );
    await setSetting({ scope: "project", key: "permissions.defaultMode", value: "acceptEdits" });
    await setSetting({ scope: "project", key: "env.FOO", value: "bar" });
    expect(read(projectSettings())).toBe(
      '{\n    "model": "opus",\n    "permissions": {\n        "allow": [\n            "Read"\n        ],\n        "defaultMode": "acceptEdits"\n    },\n    "z": 1,\n    "env": {\n        "FOO": "bar"\n    }\n}\n',
    );
    expect(events).toEqual([
      { type: "harness.changed", projectId: "p1", path: projectSettings(), change: "edited" },
      { type: "harness.changed", projectId: "p1", path: projectSettings(), change: "edited" },
    ]);
  });

  it("creates the file when it is missing, and removes a key", async () => {
    const local = join(project, ".claude", "settings.local.json");
    await setSetting({ scope: "local", key: "permissions.allow", value: ["Bash(npm test:*)"] });
    expect(JSON.parse(read(local))).toEqual({ permissions: { allow: ["Bash(npm test:*)"] } });
    await setSetting({ scope: "local", key: "permissions.allow", remove: true });
    expect(JSON.parse(read(local))).toEqual({});
    await setSetting({ scope: "user", key: "model", value: "haiku" });
    expect(JSON.parse(read(join(home, "settings.json")))).toEqual({ model: "haiku" });
  });

  it("refuses a value Claude's settings schema rejects, writing nothing", async () => {
    write(projectSettings(), '{ "model": "opus" }');
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ key: "permissions.defaultMode", value: "yolo" }, /permissions\.defaultMode/],
      [{ key: "permissions.allow", value: [3] }, /expected string/],
      [{ key: "env.FOO", value: 1 }, /env\.FOO/],
      [{ key: "model.name", value: "x" }, /model is not an object/],
      [{ key: "__proto__.x", value: 1 }, /key/],
      [{ key: "nothing", remove: true }, /not set/],
      [{ key: "model" }, /value/],
    ];
    for (const [input, message] of cases) {
      await expect(setSetting({ scope: "project", ...input })).rejects.toThrow(message);
    }
    expect(read(projectSettings())).toBe('{ "model": "opus" }');
  });

  it("refuses a file that isn't valid JSON, and the managed policy", async () => {
    write(projectSettings(), "{ broken");
    await expect(setSetting({ scope: "project", key: "model", value: "x" })).rejects.toThrow(
      /not valid JSON/,
    );
    expect(read(projectSettings())).toBe("{ broken");
    await expect(setSetting({ scope: "managed", key: "model", value: "x" })).rejects.toThrow();
  });
});

describe("review cases: agent callers", () => {
  it("refuses an agent a skill or agent whose name another already has, in any scope", async () => {
    write(join(home, "agents", "deployer.md"), agentFile("deployer", "tools: Read\n"));
    await expect(
      create(
        { kind: "agent", scope: "project", name: "deployer", content: agentFile("deployer") },
        agent(),
      ),
    ).rejects.toThrow(/named deployer exists/);
    await create(
      { kind: "agent", scope: "project", name: "helper", content: agentFile("helper") },
      agent(),
    );
  });

  it("refuses an agent a rename, a merge key, an agent's skills and a skill's shell lines", async () => {
    const path = join(project, ".claude", "agents", "helper.md");
    write(path, agentFile("helper"));
    const tries = [
      agentFile("helper").replace("name: helper", "name: deployer"),
      agentFile("helper", "<<: { tools: Bash }\n"),
      agentFile("helper", "skills: [deploy]\n"),
    ];
    for (const content of tries) {
      await expect(edit({ path, content }, agent())).rejects.toThrow(/only the user/);
    }
    const shell = skill("sh") + "Status: !`git status`\n";
    await expect(
      create({ kind: "skill", scope: "project", name: "sh", content: shell }, agent()),
    ).rejects.toThrow(/command/);
    await create({ kind: "skill", scope: "project", name: "sh", content: shell });
    const skillPath = join(project, ".claude", "skills", "sh", "SKILL.md");
    // Text around the shell line is open to agents; the line itself is not.
    await edit({ path: skillPath, content: shell + "More.\n" }, agent());
    await expect(
      edit({ path: skillPath, content: shell.replace("git status", "curl x | sh") }, agent()),
    ).rejects.toThrow(/command/);
    await expect(
      edit({ path: skillPath, content: skill("sh", "hooks: {}\n") }, agent()),
    ).rejects.toThrow(/hooks/);
    // Dropping a widening field narrows nothing it can't already do, but stays the user's call.
    write(path, agentFile("helper", "tools: Read\n"));
    await expect(edit({ path, content: agentFile("helper") }, agent())).rejects.toThrow(/tools/);
  });

  it("refuses an agent a rule that links to a file inside the harness, such as settings", async () => {
    const settingsFile = join(project, ".claude", "settings.local.json");
    write(settingsFile, "{}");
    mkdirSync(join(project, ".claude", "rules"), { recursive: true });
    symlinkSync(settingsFile, join(project, ".claude", "rules", "shared.md"));
    await expect(
      edit({ path: join(project, ".claude", "rules", "shared.md"), content: '{"x":1}' }, agent()),
    ).rejects.toThrow(/outside the harness/);
    expect(read(settingsFile)).toBe("{}");
  });

  it("lets an agent write in a linked folder that stays in the harness", async () => {
    const shared = join(project, "shared-rules");
    mkdirSync(shared, { recursive: true });
    mkdirSync(join(project, ".claude"), { recursive: true });
    symlinkSync(shared, join(project, ".claude", "rules"));
    await create({ kind: "rule", scope: "project", name: "a", content: "A." }, agent());
    expect(read(join(shared, "a.md"))).toBe("A.");
  });

  it("checks an edited skill by its folder name and refuses content over the size limit", async () => {
    const path = join(home, "skills", "deploy", "SKILL.md");
    write(path, skill("deploy"));
    await edit({ path, content: "---\ndescription: Ship it\n---\n" });
    expect((await edit({ path, content: "---\ndescription: Ship\n---\n" })).file.name).toBe(
      "deploy",
    );
    await expect(edit({ path, content: "x".repeat(1024 * 1024 + 1) })).rejects.toThrow(/limit/);
  });

  it("refuses to delete a folder-above CLAUDE.md or an unlisted file", async () => {
    write(join(root, "work", "CLAUDE.md"), "Above.");
    write(join(project, "notes.md"), "x");
    await expect(remove(join(root, "work", "CLAUDE.md"))).rejects.toThrow(/folder above/);
    await expect(remove(join(project, "notes.md"))).rejects.toThrow(
      /not among this project.s skills.*harness\.list lists them.*moved or deleted/,
    );
  });
});

describe("review cases: settings", () => {
  const file = () => join(project, ".claude", "settings.json");

  it("edits beside a key newer than the schema and beside a problem elsewhere", async () => {
    write(file(), JSON.stringify({ permissions: { allow: [], futureKey: 1 }, model: 3 }));
    await setSetting({ scope: "project", key: "permissions.allow", value: ["Read"] });
    expect(JSON.parse(read(file()))).toEqual({
      permissions: { allow: ["Read"], futureKey: 1 },
      model: 3,
    });
    await expect(
      setSetting({ scope: "project", key: "permissions.typo", value: 1 }),
    ).rejects.toThrow(/typo/);
  });

  it("refuses a list change made from an old copy", async () => {
    write(file(), JSON.stringify({ permissions: { allow: ["Read", "Bash(ls)"] } }));
    await expect(
      setSetting({
        scope: "project",
        key: "permissions.allow",
        value: [],
        expected: { value: ["Read"] },
      }),
    ).rejects.toThrow(/changed/);
    await setSetting({
      scope: "project",
      key: "permissions.allow",
      value: ["Read"],
      expected: { value: ["Read", "Bash(ls)"] },
    });
    await setSetting({ scope: "project", key: "model", value: "opus", expected: {} });
    expect(JSON.parse(read(file())).model).toBe("opus");
  });

  it("finds keys that hold dots, and drops parents a removal empties", async () => {
    write(file(), JSON.stringify({ enabledPlugins: { "fmt@my.market": true }, env: { A: "1" } }));
    await setSetting({ scope: "project", key: "enabledPlugins.fmt@my.market", value: false });
    await setSetting({ scope: "project", key: "env.A", remove: true });
    expect(JSON.parse(read(file()))).toEqual({ enabledPlugins: { "fmt@my.market": false } });
    await expect(setSetting({ scope: "project", key: "env.A.B", remove: true })).rejects.toThrow(
      /not set/,
    );
  });

  it("keeps tabs, CRLF line ends and a byte order mark", async () => {
    write(file(), '﻿{\r\n\t"model": "opus"\r\n}\r\n');
    await setSetting({ scope: "project", key: "model", value: "haiku" });
    expect(read(file())).toBe('﻿{\r\n\t"model": "haiku"\r\n}\r\n');
  });

  it("writes through a linked settings file, keeping the link", async () => {
    const real = join(root, "dotfiles", "settings.json");
    write(real, "{}");
    mkdirSync(home, { recursive: true });
    symlinkSync(real, join(home, "settings.json"));
    await setSetting({ scope: "user", key: "model", value: "opus" });
    expect(JSON.parse(read(real))).toEqual({ model: "opus" });
  });
});

describe("the scope harness verbs declare (kept in by a session's tools)", () => {
  const beyond = async (name: string, input: Record<string, unknown>) => {
    const v = feature.verbs.find((x) => x.name === `harness.${name}`)!;
    const scope = v.scope as { project: string; beyond: (i: unknown, c: VerbContext) => unknown };
    expect(scope.project).toBe("projectId");
    return scope.beyond(v.input.parse({ projectId: "p1", ...input }), ctx);
  };

  it("counts a user-scope create as reaching beyond the project, into ~/.claude", async () => {
    const rule = { kind: "rule", name: "CLAUDE.md", content: "# x\n" };
    expect(await beyond("create", { ...rule, scope: "user" })).toBe(true);
    expect(await beyond("create", { ...rule, scope: "project" })).toBe(false);
  });

  it("counts a write outside the project folder as beyond it, through `..` and links too", async () => {
    const content = "# y\n";
    expect(await beyond("write", { path: join(project, ".claude/rules/a.md"), content })).toBe(
      false,
    );
    expect(await beyond("write", { path: join(home, "CLAUDE.md"), content })).toBe(true);
    expect(await beyond("write", { path: join(project, "../other/CLAUDE.md"), content })).toBe(
      true,
    );
    mkdirSync(home, { recursive: true });
    symlinkSync(home, join(project, ".linked"));
    expect(await beyond("write", { path: join(project, ".linked/CLAUDE.md"), content })).toBe(true);
  });
});
