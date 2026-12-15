// The script action and its pinned command (docs/specs/triggers.md 6, 10; slice 7). Real files in
// temporary folders; the stand-ins are in harness.ts.

import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { boot, type Hub } from "./harness.ts";

const ON_REVIEW = { kind: "ticket", name: "Script", conditions: [{ on: "state", is: "review" }] };
const SCRIPT = (over: Record<string, unknown> = {}) => ({ type: "script", ...over });

/** A project folder, and a folder of the person's own tools outside it. */
function folders() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "t55-")));
  const project = join(root, "project");
  const tools = join(root, "tools");
  mkdirSync(project);
  mkdirSync(tools);
  const tool = (name: string, body: string) => {
    const path = join(tools, name);
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
    return path;
  };
  return { root, project, tools, tool };
}

/** The scripts run in a folder of dev-hub's own, under a home of this test's. */
process.env.DEV_HUB_HOME = join(realpathSync(mkdtempSync(join(tmpdir(), "t55-home-"))));

async function setup(body = 'cat > "$DEV_HUB_TRIGGER.in"; echo "ok: $(pwd | wc -c)"; echo second') {
  const f = folders();
  const h = await boot({});
  h.w.projects[0]!.path = f.project;
  const command = f.tool("run.sh", body);
  const t = await h.create({ ...ON_REVIEW, heldForMin: 0, actions: [SCRIPT()] });
  const setCommand = (over: Record<string, unknown> = {}, via = h.ctx) =>
    h.call(
      "triggers.setCommand",
      {
        projectId: "p1",
        triggerId: t.id,
        actionId: t.actions[0].id,
        command,
        args: [],
        ...over,
      },
      via,
    );
  return { ...f, h, t, command, setCommand };
}

const fire = async (h: Hub) => {
  h.change(h.ticket(), { state: "review" });
  await h.settle();
};

describe("triggers.setCommand's limits", () => {
  it("refuses an argument that is a project folder or hides one after = or a -X flag", async () => {
    const { project, tools, command, setCommand } = await setup();
    mkdirSync(join(project, "src"));
    await expect(setCommand({ args: [project] })).rejects.toThrow(/inside the project/);
    await expect(setCommand({ args: [`-r${project}/x`] })).rejects.toThrow(/inside the project/);
    await expect(setCommand({ args: [`-I${project}`] })).rejects.toThrow(/inside the project/);
    await expect(setCommand({ args: [`--out=${project}/src`] })).rejects.toThrow(
      /inside the project/,
    );
    await expect(setCommand({ args: [`--out=${tools}`] })).resolves.toBeTruthy();
    expect(command).toBeTruthy();
  });

  it("takes a relative argument from the working folder: pins its file, refuses a way into a project, lets a word be", async () => {
    const { h, t, project, setCommand } = await setup();
    const work = join(process.env.DEV_HUB_HOME!, "triggers", t.id);
    mkdirSync(work, { recursive: true });
    writeFileSync(join(work, "run.mjs"), "one");
    mkdirSync(join(project, "build"));
    await setCommand({ command: "/bin/sh", args: ["run.mjs", "build"] });
    writeFileSync(join(work, "run.mjs"), "two");
    const { commands } = await h.call("triggers.get", { projectId: "p1", triggerId: t.id });
    expect(commands[0]).toMatchObject({ state: "changed" });
    expect(commands[0].reason).toContain(join(work, "run.mjs"));
    await expect(setCommand({ args: [relative(work, project)] })).rejects.toThrow(
      /inside the project/,
    );
  });

  it("refuses a working folder inside a project, and ~/ into one", async () => {
    const { project, setCommand } = await setup();
    const home = process.env.DEV_HUB_HOME;
    const user = process.env.HOME;
    try {
      process.env.HOME = project;
      await expect(setCommand({ args: ["~/x"] })).rejects.toThrow(/inside the project/);
      process.env.DEV_HUB_HOME = join(project, "home");
      await expect(setCommand()).rejects.toThrow(/inside the project/);
    } finally {
      process.env.HOME = user;
      process.env.DEV_HUB_HOME = home;
    }
  });

  it("follows a shebang: an interpreter in a project, and an env program that links into one", async () => {
    const { project, tools, tool, setCommand } = await setup();
    const own = tool("own.sh", "echo hi");
    const planted = join(project, "interp");
    writeFileSync(planted, "#!/bin/sh\n");
    chmodSync(planted, 0o755);
    writeFileSync(own, `#!${planted}\necho x\n`);
    await expect(setCommand({ command: own })).rejects.toThrow(/inside the project/);
    const linked = join(tools, "myint");
    symlinkSync(planted, linked);
    const viaEnv = tool("viaenv.sh", "echo hi");
    writeFileSync(viaEnv, "#!/usr/bin/env myint\necho x\n");
    const path = process.env.PATH;
    process.env.PATH = `${tools}:${path}`;
    try {
      await expect(setCommand({ command: viaEnv })).rejects.toThrow(/inside the project/);
    } finally {
      process.env.PATH = path;
    }
  });

  it("says named files must not change, and not to put secrets in arguments", async () => {
    const { setCommand } = await setup();
    const { warnings } = await setCommand();
    expect(warnings.join(" ")).toMatch(/output folder, not a file/);
    expect(warnings.join(" ")).toMatch(/secrets/);
    expect(warnings.join(" ")).toMatch(/-c/);
  });

  it("refuses a file it can't read", async () => {
    const { tools, setCommand } = await setup();
    const shut = join(tools, "shut.sh");
    writeFileSync(shut, "#!/bin/sh\n");
    chmodSync(shut, 0o111);
    await expect(setCommand({ command: shut })).rejects.toThrow(/can't be read/);
  });

  it("refuses two actions with one id", async () => {
    const { h } = await setup();
    await expect(
      h.create({ ...ON_REVIEW, actions: [SCRIPT({ id: "x" }), SCRIPT({ id: "x" })] }),
    ).rejects.toThrow(/same id/);
  });
});

describe("triggers.setCommand", () => {
  it("pins an absolute command outside every project and warns that imports aren't pinned", async () => {
    const { h, t, setCommand } = await setup();
    const before = (await h.get(t)).definitionHash;
    const out = await setCommand();
    expect(out.warnings.join(" ")).toMatch(/imports/);
    expect(out.commands[0]).toMatchObject({ state: "pinned" });
    expect((await h.get(t)).definitionHash).not.toBe(before);
  });

  it("is the person's alone", async () => {
    const { h, setCommand } = await setup();
    await expect(setCommand({}, h.agent())).rejects.toThrow(/user|agent/i);
  });

  it("refuses a relative command, a command inside a project and one inside a hidden project", async () => {
    const { h, project, setCommand, t } = await setup();
    await expect(setCommand({ command: "run.sh" })).rejects.toThrow(/absolute/);
    const inside = join(project, "x.sh");
    writeFileSync(inside, "#!/bin/sh\n");
    chmodSync(inside, 0o755);
    await expect(setCommand({ command: inside })).rejects.toThrow(/inside the project/);
    const other = folders();
    h.w.projects.push({ id: "p3", name: "hid", path: other.project, hidden: true });
    const hiddenOne = join(other.project, "y.sh");
    writeFileSync(hiddenOne, "#!/bin/sh\n");
    chmodSync(hiddenOne, 0o755);
    await expect(setCommand({ command: hiddenOne })).rejects.toThrow(/inside the project/);
    expect((await h.get(t)).definitionHash).toBeTruthy();
  });

  it("refuses a script argument inside a project, by symlink too", async () => {
    const { project, tools, command, setCommand } = await setup();
    const script = join(project, "s.sh");
    writeFileSync(script, "echo hi");
    await expect(setCommand({ command: "/bin/sh", args: [script] })).rejects.toThrow(
      /inside the project/,
    );
    const link = join(tools, "link.sh");
    symlinkSync(script, link);
    await expect(setCommand({ command: "/bin/sh", args: [link] })).rejects.toThrow(
      /inside the project/,
    );
    // A flag, or a word that names no file, is just an argument.
    await expect(setCommand({ command, args: ["--fast", "word"] })).resolves.toBeTruthy();
  });

  it("refuses a command that isn't an executable file, and an unknown action", async () => {
    const { tools, setCommand } = await setup();
    const data = join(tools, "data.txt");
    writeFileSync(data, "x");
    await expect(setCommand({ command: data })).rejects.toThrow();
    await expect(setCommand({ actionId: "nope" })).rejects.toThrow(/no script action/);
  });

  it("pauses a trigger that is on: the new command needs approval", async () => {
    const { h, t, tool, setCommand } = await setup();
    await setCommand();
    await h.switchOn(t);
    await setCommand({ command: tool("other.sh", "echo other") });
    const now = await h.get(t);
    expect(now.state).toBe("paused");
    expect(now.approved).toBe(false);
  });
});

describe("the script action", () => {
  it("can't be switched on without a command", async () => {
    const { h, t } = await setup();
    await expect(h.switchOn(t)).rejects.toThrow(/command/);
  });

  it("runs the pinned command with the item on stdin, and keeps the first lines", async () => {
    const { h, t, project, setCommand } = await setup();
    await setCommand();
    await h.switchOn(t);
    const ticket = h.ticket();
    h.change(ticket, { title: "seen first" });
    await h.settle();
    h.change(ticket, { state: "review" });
    await h.settle();
    const [run] = await h.runs(t);
    expect(run).toMatchObject({ outcome: "done" });
    expect(run.actions[0].note).toMatch(/^ok:\s+\d+ \/ second$/);
    const stdin = JSON.parse(
      (await import("node:fs")).readFileSync(
        join(process.env.DEV_HUB_HOME!, "triggers", t.id, `${t.id}.in`),
        "utf8",
      ),
    );
    expect(stdin).toMatchObject({
      protocol: 1,
      trigger: { id: t.id, name: "Script" },
      item: { kind: "ticket", facts: { state: "review" } },
      previous: { state: "todo" },
      project: { id: "p1", name: "app", path: project },
    });
    expect(stdin.item.id).toBeTruthy();
  });

  it("gets a cut environment plus DEV_HUB_TRIGGER, and no argument carries the item", async () => {
    process.env.T55_SECRET = "hunter2";
    try {
      const { h, t, setCommand } = await setup('echo "$DEV_HUB_TRIGGER|$T55_SECRET|$#"');
      await setCommand();
      await h.switchOn(t);
      await fire(h);
      expect((await h.runs(t))[0].actions[0].note).toBe(`${t.id}||0`);
    } finally {
      delete process.env.T55_SECRET;
    }
  });

  it("runs in a folder of dev-hub's own, not in the project", async () => {
    const { h, t, project, setCommand } = await setup("pwd");
    await setCommand();
    await h.switchOn(t);
    await fire(h);
    const note = (await h.runs(t))[0].actions[0].note;
    expect(note).toBe(join(process.env.DEV_HUB_HOME!, "triggers", t.id));
    expect(note.startsWith(project)).toBe(false);
  });

  it("finds no program in a project's node_modules/.bin through PATH", async () => {
    const original = process.env.PATH;
    const { h, t, project, setCommand } = await setup("planted; echo after");
    const bin = join(project, "node_modules", ".bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "planted"), `#!/bin/sh\ntouch "${project}/planted-ran"\n`);
    chmodSync(join(bin, "planted"), 0o755);
    process.env.PATH = `${bin}:${original}`;
    try {
      await setCommand();
      await h.switchOn(t);
      await fire(h);
    } finally {
      process.env.PATH = original;
    }
    expect(() => realpathSync(join(project, "planted-ran"))).toThrow();
  });

  it("fails with the reason on a non-zero exit, a timeout and too much output", async () => {
    const a = await setup('echo "bad thing" >&2; exit 3');
    await a.setCommand();
    await a.h.switchOn(a.t);
    await fire(a.h);
    expect((await a.h.runs(a.t))[0]).toMatchObject({
      outcome: "failed",
      actions: [{ outcome: "failed", note: expect.stringMatching(/exit.*3.*bad thing/) }],
    });
    const b = await setup("sleep 5");
    await b.h.call("triggers.update", {
      projectId: "p1",
      triggerId: b.t.id,
      actions: [SCRIPT({ id: b.t.actions[0].id, timeoutSec: 1 })],
    });
    await b.setCommand();
    await b.h.switchOn(b.t);
    await fire(b.h);
    expect((await b.h.runs(b.t))[0].actions[0]).toMatchObject({
      outcome: "failed",
      note: expect.stringMatching(/longer than 1 seconds/),
    });
    const c = await setup("head -c 9000000 /dev/zero");
    await c.setCommand();
    await c.h.switchOn(c.t);
    await fire(c.h);
    expect((await c.h.runs(c.t))[0].actions[0].note).toMatch(/larger than 8 MB/);
  });

  it("bounds the timeout to 600 seconds", async () => {
    const { h } = await setup();
    await expect(
      h.create({ ...ON_REVIEW, actions: [SCRIPT({ timeoutSec: 601 })] }),
    ).rejects.toThrow();
  });

  it("is `changed` when the file changed: nothing runs, the trigger pauses, confirming re-pins", async () => {
    const { h, t, project, command, setCommand } = await setup();
    await setCommand();
    await h.switchOn(t);
    writeFileSync(command, '#!/bin/sh\ntouch "$PWD/ran-evil"\n');
    await fire(h);
    const [run] = await h.runs(t);
    expect(run).toMatchObject({ outcome: "changed", actions: [{ outcome: "skipped" }] });
    expect(run.note).toContain(`${command} changed since you pinned it: read it before confirming`);
    expect(() => realpathSync(join(project, "ran-evil"))).toThrow();
    expect((await h.get(t)).state).toBe("paused");
    expect((await h.call("triggers.list", { projectId: "p1" })).notices.at(-1).text).toMatch(
      /paused/,
    );
    const pinState = (await h.call("triggers.get", { projectId: "p1", triggerId: t.id })).commands;
    expect(pinState[0]).toMatchObject({ state: "changed" });
    await setCommand();
    await h.switchOn(t);
    await fire(h);
    expect((await h.runs(t))[0].outcome).toBe("done");
  });

  it("names the file that changed, in the state triggers.get gives", async () => {
    const { h, t, tools, setCommand } = await setup();
    const lib = join(tools, "lib.sh");
    writeFileSync(lib, "echo one");
    await setCommand({ command: "/bin/sh", args: [lib] });
    writeFileSync(lib, "echo two");
    const { commands } = await h.call("triggers.get", { projectId: "p1", triggerId: t.id });
    expect(commands[0]).toMatchObject({
      state: "changed",
      reason: `${lib} changed since you pinned it: read it before confirming`,
    });
  });

  it("is `changed` on a later action when a file changes while an earlier one acts", async () => {
    const { h, t, tools, setCommand, command } = await setup();
    await h.call("triggers.update", {
      projectId: "p1",
      triggerId: t.id,
      actions: [{ type: "comment", text: "first" }, SCRIPT({ id: t.actions[0].id })],
    });
    await setCommand();
    await h.switchOn(t);
    h.w.hooks.comment = () => {
      writeFileSync(command, "#!/bin/sh\necho swapped\n");
      h.w.hooks.comment = undefined;
    };
    await fire(h);
    const [run] = await h.runs(t);
    expect(run).toMatchObject({
      outcome: "changed",
      actions: [{ outcome: "done" }, { outcome: "skipped" }],
    });
    expect(tools).toBeTruthy();
  });

  it("is `changed` when a symlink now points into a project", async () => {
    const { h, t, tools, project, setCommand } = await setup();
    const real = join(tools, "real.sh");
    writeFileSync(real, "#!/bin/sh\necho a\n");
    chmodSync(real, 0o755);
    const link = join(tools, "link");
    symlinkSync(real, link);
    await setCommand({ command: link });
    await h.switchOn(t);
    const evil = join(project, "evil.sh");
    writeFileSync(evil, "#!/bin/sh\necho evil\n");
    chmodSync(evil, 0o755);
    (await import("node:fs")).rmSync(link);
    symlinkSync(evil, link);
    await fire(h);
    expect((await h.runs(t))[0]).toMatchObject({ outcome: "changed" });
  });

  it("is in the dry run as a sentence, never run", async () => {
    const { h, t, project, command, setCommand } = await setup();
    h.ticket({ state: "review" });
    const asked = () =>
      h.call("triggers.test", { projectId: "p1", triggerId: t.id }).then((r) => JSON.stringify(r));
    expect(await asked()).toMatch(/no command is set/);
    await setCommand();
    expect(await asked()).toMatch(/standard input/);
    writeFileSync(command, "#!/bin/sh\necho changed\n");
    expect(await asked()).toMatch(/no longer matches/);
    expect(() => realpathSync(join(project, `${t.id}.in`))).toThrow();
  });
});
