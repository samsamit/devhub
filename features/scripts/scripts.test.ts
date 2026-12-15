// The scripts folder at the verb seam (docs/specs/scripts.md), on temp folders only. The other
// features are fakes that answer with their verbs' shapes and record the calls made to them.

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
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
  openDatabase,
  VerbFailure,
  type VerbContext,
} from "@dev-hub/core";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import manifest from "./manifest.ts";

let dir: string;
let home: string;
let ctx: VerbContext;
let calls: { name: string; input: Record<string, unknown> }[];
let workspace: Record<string, unknown>;
let triggerCommand: Record<string, unknown>;
let editor: Record<string, unknown>;
/** Whether there is a trigger for all projects with a script action. */
let allProjects: boolean;
/** Runs when a workspace setting is set, before it would pin. */
let onSet: () => void;
let refuseTriggers: boolean;

/** An executable shell script at `path`. */
const script = (path: string, body = "echo hi") => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
};

/** A fake verb: answers `answer(input)` and records the call. */
const fake = (
  name: string,
  answer: (input: Record<string, unknown>) => unknown,
  more: { agents?: false } = {},
) =>
  defineVerb({
    name,
    description: `A stand-in for ${name}, recording each call for the tests.`,
    scope: "free",
    risk: more.agents === false ? "write" : "read",
    ...more,
    input: z.record(z.string(), z.unknown()),
    output: z.any(),
    run: async (input) => {
      calls.push({ name, input });
      return answer(input);
    },
  });

beforeEach(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "dh-scripts-")));
  home = join(dir, "home");
  vi.stubEnv("DEV_HUB_HOME", home);
  vi.stubEnv("HOME", dir);
  calls = [];
  workspace = {
    kind: "custom",
    worktree: { where: "w", branch: "b", base: null, setup: null },
    custom: null,
    stopped: null,
  };
  triggerCommand = { actionId: "a1", command: null, args: [], state: "notSet" };
  editor = { opens: "editor", command: null, editor: null, source: null, changed: null };
  allProjects = false;
  onSet = () => {};
  refuseTriggers = false;
  const project = { id: "p1", name: "One", path: join(dir, "repo") };
  const others = [
    defineFeature({
      name: "projects",
      description: "A stand-in for the projects feature.",
      verbs: [
        fake("projects.list", () => ({ projects: [project] })),
        fake("projects.editor", () => ({ ...editor, presets: [] })),
        fake("projects.setEditor", () => editor, { agents: false }),
        fake("projects.openPath", () => ({ editor: "ed" }), { agents: false }),
        fake("projects.reveal", () => ({}), { agents: false }),
      ],
    }),
    defineFeature({
      name: "workspaces",
      description: "A stand-in for the workspaces feature.",
      verbs: [
        fake("workspaces.setting", () => ({ setting: workspace })),
        fake("workspaces.setSetting", () => (onSet(), { setting: workspace }), { agents: false }),
      ],
    }),
    defineFeature({
      name: "triggers",
      description: "A stand-in for the triggers feature.",
      verbs: [
        fake("triggers.list", (input) => {
          if (refuseTriggers) throw new VerbFailure("switched off");
          return {
            triggers:
              input.projectId === "p1"
                ? [
                    {
                      id: "t1",
                      name: "Tidy",
                      projectId: "p1",
                      actions: [{ id: "a1", type: "script" }],
                    },
                  ]
                : input.projectId === undefined && allProjects
                  ? [
                      {
                        id: "t2",
                        name: "All",
                        projectId: null,
                        actions: [{ id: "a1", type: "script" }],
                      },
                    ]
                  : [],
            notices: [],
          };
        }),
        fake("triggers.get", () => ({ commands: [triggerCommand] })),
        fake("triggers.setCommand", () => ({}), { agents: false }),
      ],
    }),
  ];
  ctx = createVerbContext({
    registry: createRegistry([manifest, ...others]),
    db: openDatabase(":memory:"),
    bus: createEventBus(),
  });
  await manifest.start!(ctx);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const call = <T = any>(name: string, input: unknown = {}) => ctx.call!(name, input) as Promise<T>;
const agent = () => ctx.as!("agent");
const folder = () => join(home, "scripts");

it("makes the folder with its README at start, and keeps a README the person edited", async () => {
  expect(readFileSync(join(folder(), "README.md"), "utf8")).toMatch(/removeForce/);
  writeFileSync(join(folder(), "README.md"), "mine");
  await manifest.start!(ctx);
  expect(readFileSync(join(folder(), "README.md"), "utf8")).toBe("mine");
});

it("lists the folder's files with the settings that use them and their pin state, and the commands outside", async () => {
  const adapter = script(join(folder(), "adapter.sh"));
  const tidy = script(join(folder(), "tidy.sh"));
  writeFileSync(join(folder(), "draft.mjs"), "// not yet");
  const wrapper = script(join(dir, "bin", "my-editor"));
  workspace.custom = { command: adapter, args: ["--quiet"] };
  triggerCommand = {
    actionId: "a1",
    command: "/usr/bin/env",
    args: [tidy],
    state: "changed",
    reason: `${tidy} changed since you pinned it`,
  };
  editor = { ...editor, command: [wrapper, "{path}"], editor: "my-editor", source: "setting" };

  const out = await call("scripts.list");
  expect(out.folder).toBe(folder());
  expect(out.files).toEqual([
    { name: "adapter.sh", path: adapter, executable: true },
    { name: "draft.mjs", path: join(folder(), "draft.mjs"), executable: false },
    { name: "tidy.sh", path: tidy, executable: true },
  ]);
  expect(out.projects).toMatchObject([
    {
      id: "p1",
      uses: [
        { kind: "workspace", script: adapter, inFolder: true, state: "pinned", movable: false },
        {
          kind: "trigger",
          script: tidy,
          inFolder: true,
          state: "changed",
          reason: expect.any(String),
        },
      ],
    },
  ]);
  expect(out.shared).toMatchObject([
    { id: "editor", script: wrapper, inFolder: false, state: "checked", movable: true },
  ]);

  // A trigger for all projects is the user's: an agent's list leaves it out.
  allProjects = true;
  const ids = (list: { shared: { id: string }[] }) => list.shared.map((u) => u.id);
  expect(ids(await call("scripts.list"))).toEqual(["trigger:all:t2:a1", "editor"]);
  expect(ids((await agent().call!("scripts.list", {})) as never)).toEqual(["editor"]);
});

it("re-pins a use through its own setting, the user's alone", async () => {
  const adapter = script(join(folder(), "adapter.sh"));
  workspace.custom = { command: adapter, args: [] };
  workspace.stopped = "the custom command changed since you set it";
  const tidy = script(join(folder(), "tidy.sh"));
  triggerCommand = { actionId: "a1", command: tidy, args: ["-v"], state: "changed" };

  await call("scripts.repin", { id: "workspace:p1:custom" });
  await call("scripts.repin", { id: "trigger:p1:t1:a1" });
  expect(calls.filter((c) => c.name.endsWith("Setting") || c.name.endsWith("Command"))).toEqual([
    { name: "workspaces.setSetting", input: { projectId: "p1", kind: "custom", confirm: true } },
    {
      name: "triggers.setCommand",
      input: { projectId: "p1", triggerId: "t1", actionId: "a1", command: tidy, args: ["-v"] },
    },
  ]);
  await expect(call("scripts.repin", { id: "workspace:p9:custom" })).rejects.toThrow(/no command/);
  await expect(agent().call!("scripts.repin", { id: "workspace:p1:custom" })).rejects.toThrow(
    /user's to call/,
  );
});

it("moves an outside command here: copies it, re-points and re-pins its setting, the old file stays", async () => {
  const outside = script(join(dir, ".local", "bin", "adapter"), "echo outside");
  workspace.custom = { command: outside, args: ["x"] };

  const out = await call("scripts.moveHere", { id: "workspace:p1:custom" });
  const copy = join(folder(), "adapter");
  expect(out).toEqual({ path: copy });
  expect(readFileSync(copy, "utf8")).toBe(readFileSync(outside, "utf8"));
  expect(statSync(copy).mode & 0o777).toBe(0o755);
  expect(existsSync(outside)).toBe(true);
  expect(calls.at(-1)).toEqual({
    name: "workspaces.setSetting",
    input: { projectId: "p1", kind: "custom", custom: [copy, "x"] },
  });

  // The same file there already: only the setting moves.
  await call("scripts.moveHere", { id: "workspace:p1:custom" });
  expect(calls.at(-1)?.input).toMatchObject({ custom: [copy, "x"] });

  // A script given as an argument (`env <script>`): that argument is what moves.
  const tidy = script(join(dir, ".local", "bin", "tidy.sh"));
  triggerCommand = { actionId: "a1", command: "/usr/bin/env", args: ["-S", tidy], state: "pinned" };
  await call("scripts.moveHere", { id: "trigger:p1:t1:a1" });
  expect(calls.at(-1)).toMatchObject({
    name: "triggers.setCommand",
    input: { command: "/usr/bin/env", args: ["-S", join(folder(), "tidy.sh")] },
  });
  // Already in the folder: nothing to move.
  await expect(call("scripts.moveHere", { id: "trigger:p1:t1:a1" })).resolves.toBeDefined();
  triggerCommand = { ...triggerCommand, args: ["-S", join(folder(), "tidy.sh")] };
  await expect(call("scripts.moveHere", { id: "trigger:p1:t1:a1" })).rejects.toThrow(
    /in the scripts folder already/,
  );

  // A different file of that name already here: nothing is copied or set.
  writeFileSync(outside, "#!/bin/sh\necho changed\n");
  const before = calls.length;
  await expect(call("scripts.moveHere", { id: "workspace:p1:custom" })).rejects.toThrow(/already/);
  expect(calls.slice(before).some((c) => c.name === "workspaces.setSetting")).toBe(false);
  await expect(agent().call!("scripts.moveHere", { id: "workspace:p1:custom" })).rejects.toThrow(
    /user's to call/,
  );
});

it("writes a starting file of a kind, not executable, and never over another", async () => {
  const out = await call("scripts.create", { kind: "workspace", name: "acme.mjs" });
  expect(out.path).toBe(join(folder(), "acme.mjs"));
  expect(readFileSync(out.path, "utf8")).toMatch(/create\|status\|remove/);
  expect(statSync(out.path).mode & 0o111).toBe(0);
  await expect(call("scripts.create", { kind: "editor", name: "acme.mjs" })).rejects.toThrow(
    /already/,
  );
  await expect(call("scripts.create", { kind: "editor", name: "../x" })).rejects.toThrow(
    /isn't a file name/,
  );
  // Agents may draft one too.
  expect(await agent().call!("scripts.create", { kind: "trigger" })).toMatchObject({
    path: join(folder(), "trigger-script.mjs"),
  });
});

it("never moves a script through a link planted in the folder", async () => {
  const outside = script(join(dir, ".local", "bin", "adapter"));
  workspace.custom = { command: outside, args: [] };
  const target = join(dir, "elsewhere");
  symlinkSync(target, join(folder(), "adapter"));
  await expect(call("scripts.moveHere", { id: "workspace:p1:custom" })).rejects.toThrow(
    /isn't a plain file/,
  );
  expect(existsSync(target)).toBe(false);
  expect(calls.some((c) => c.name === "workspaces.setSetting")).toBe(false);
});

it("undoes a move whose copy was swapped before the setting pinned it", async () => {
  const outside = script(join(dir, ".local", "bin", "adapter"));
  workspace.custom = { command: outside, args: ["x"] };
  const copy = join(folder(), "adapter");
  onSet = () => writeFileSync(copy, "#!/bin/sh\necho agent\n");
  await expect(call("scripts.moveHere", { id: "workspace:p1:custom" })).rejects.toThrow(
    /changed while it was moved/,
  );
  expect(calls.at(-1)?.input).toMatchObject({ custom: [outside, "x"] });
});

it("leaves out a source that refuses the caller, and lists the rest", async () => {
  const adapter = script(join(folder(), "adapter.sh"));
  workspace.custom = { command: adapter, args: [] };
  refuseTriggers = true;
  expect((await call("scripts.list")).projects[0].uses).toMatchObject([{ kind: "workspace" }]);
});

it("opens and shows only what is in the folder, the user's alone", async () => {
  const path = script(join(folder(), "run.sh"));
  symlinkSync(script(join(dir, "secret.sh")), join(folder(), "link.sh"));
  await call("scripts.openInEditor", { name: "run.sh" });
  expect(calls.at(-1)).toEqual({ name: "projects.openPath", input: { path } });
  await call("scripts.reveal");
  expect(calls.at(-1)).toEqual({ name: "projects.reveal", input: { path: folder() } });
  for (const name of ["../x", ".hidden", "link.sh"]) {
    await expect(call("scripts.openInEditor", { name })).rejects.toThrow(/isn't in the folder/);
  }
  await expect(agent().call!("scripts.openInEditor", { name: "run.sh" })).rejects.toThrow(
    /user's to call/,
  );
});
