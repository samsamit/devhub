// Setting proposals' first uses end to end (docs/specs/setting-proposals.md 5),
// wired as the composition root wires them: the real workspaces, schedules,
// sessions (on a fake Agent SDK) and core's tool switches. An agent proposes
// at the verb seam as in-session tools call (`as("agent", { session })`); the
// person approves as the person. Runs only while settings is installed.

import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEventBus,
  createRegistry,
  createVerbContext,
  migrate,
  openDatabase,
  resolveEnabled,
  type Feature,
} from "@dev-hub/core";
import { createSessionsFeature } from "@dev-hub/feature-sessions";
import { createFakeQuery, fakeCatalog } from "@dev-hub/feature-sessions/fake-sdk";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { installedNames, loadFeatures } from "./hub.ts";

const installed = await loadFeatures(installedNames());
const runs = (name: string) =>
  resolveEnabled(installed, [name]).features.some((f) => f.name === name);
const settingsInstalled = runs("settings") && runs("workspaces") && runs("schedules");

type Field = {
  label: string;
  current: string | null;
  proposed: string | null;
  kind: string;
  widens: boolean;
  pin?: string;
};
type Proposal = {
  id: string;
  projectId: string;
  status: string;
  revision: number;
  hash: string;
  shown: { verb: string; title: string; fields: Field[] }[];
  results: { verb: string; status: string; error?: string }[] | null;
};

const homes: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

async function settingsHub() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "dev-hub-settings-e2e-")));
  homes.push(home);
  vi.stubEnv("CLAUDE_CONFIG_DIR", join(home, "claude-home"));
  vi.stubEnv("DEV_HUB_HOME", home);
  const fake = createFakeQuery(fakeCatalog, { email: "a@example.com" } as never);
  const sessions = createSessionsFeature({ query: fake.query, claudePath: () => "/bin/claude" });
  const { createLeadFeature } = (await import("@dev-hub/feature-lead" as string)) as {
    createLeadFeature: (o: { dir: () => string }) => Feature;
  };
  const { createLibraryFeature } = (await import("@dev-hub/feature-library" as string)) as {
    createLibraryFeature: (o: { dir: () => string }) => Feature;
  };
  const others = await loadFeatures(
    installedNames().filter((n) => !["sessions", "lead", "library"].includes(n)),
  );
  const all = [
    ...others,
    sessions,
    createLeadFeature({ dir: () => join(home, "lead") }),
    createLibraryFeature({ dir: () => join(home, "library") }),
  ];
  const features = resolveEnabled(
    all,
    all.map((f) => f.name),
  ).features;
  const registry = createRegistry(features);
  const db = openDatabase(":memory:");
  migrate(db, features);
  const bus = createEventBus();
  const ctx = createVerbContext({ registry, db, bus });
  const call = async <T = Record<string, any>>(name: string, input: unknown) =>
    (await ctx.call!(name, input)) as T;
  const agent = async <T = Record<string, any>>(name: string, input: unknown) =>
    (await ctx.as!("agent", { session: "lead-1" }).call!(name, input)) as T;
  const repo = join(home, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  writeFileSync(join(repo, "README.md"), "hi\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "first");
  const { project } = await call<{ project: { id: string } }>("projects.add", { path: repo });
  const propose = async (calls: unknown[], reason = "It helps.") =>
    (
      await agent<{ proposal: Proposal }>("settings.propose", {
        projectId: project.id,
        calls,
        reason,
      })
    ).proposal;
  // The person approves what their card shows: the proposal as they read it.
  const seen = async (p: Proposal) =>
    (
      await call<{ proposal: Proposal }>("settings.proposal", {
        projectId: p.projectId,
        proposalId: p.id,
      })
    ).proposal;
  const approve = async (p: Proposal) => {
    const card = await seen(p);
    return (
      await call<{ proposal: Proposal }>("settings.approve", {
        projectId: p.projectId,
        proposalId: p.id,
        revision: card.revision,
        hash: card.hash,
      })
    ).proposal;
  };
  return { home, repo, projectId: project.id, call, agent, propose, seen, approve };
}

describe.skipIf(!settingsInstalled)("setting proposals' first uses", () => {
  it("a custom workspace command: shown verbatim with its file's pin, pinned as approved", async () => {
    const h = await settingsHub();
    const script = join(h.home, "bin", "my-workspace");
    mkdirSync(join(h.home, "bin"));
    writeFileSync(script, "#!/bin/sh\necho '{}'\n");
    chmodSync(script, 0o755);
    // The agent can't set it itself.
    await expect(
      h.agent("workspaces.setSetting", {
        projectId: h.projectId,
        kind: "custom",
        custom: [script],
      }),
    ).rejects.toThrow(/user's to call/);
    const p = await h.propose([
      {
        verb: "workspaces.setSetting",
        input: { kind: "custom", custom: [script, "workspace", "--from", "my repo"] },
      },
    ]);
    expect(p.shown[0]).toMatchObject({
      verb: "workspaces.setSetting",
      title: "Workspace setting",
      fields: [
        { label: "Kind", current: "none", proposed: "custom" },
        {
          label: "Custom command",
          current: null,
          proposed: `${script} workspace --from "my repo"`,
          kind: "command",
          pin: expect.stringMatching(/^[0-9a-f]{64}$/),
        },
      ],
    });
    // A confirm (re-pinning a changed file the person hasn't seen) can't be proposed.
    await expect(
      h.propose([{ verb: "workspaces.setSetting", input: { kind: "none", confirm: true } }]),
    ).rejects.toThrow(/confirm can't be proposed/);
    // The file changes after the proposal: the approval is refused until the agent revises.
    writeFileSync(script, "#!/bin/sh\necho changed\n");
    await expect(h.approve(p)).rejects.toThrow(/nothing was applied: what it would set changed/);
    const { proposal: now } = await h.agent<{ proposal: Proposal }>("settings.reviseProposal", {
      projectId: h.projectId,
      proposalId: p.id,
      reason: "The script changed; this is it now.",
    });
    expect(now.shown[0]!.fields[1]!.pin).not.toBe(p.shown[0]!.fields[1]!.pin);
    const done = await h.approve(now);
    expect(done.results).toEqual([{ verb: "workspaces.setSetting", status: "applied" }]);
    const { setting } = await h.call("workspaces.setting", { projectId: h.projectId });
    expect(setting).toMatchObject({
      kind: "custom",
      custom: { command: script, args: ["workspace", "--from", "my repo"] },
      stopped: null,
    });
  });

  it("switches the two cleanup schedules to auto in one proposal", async () => {
    const h = await settingsHub();
    const make = async (name: string) =>
      (
        await h.call<{ schedule: { id: string } }>("schedules.create", {
          projectId: h.projectId,
          name,
          prompt: "Clean up merged branches",
          rule: { kind: "daily", time: "02:00" },
          permissionMode: "default",
        })
      ).schedule.id;
    const ids = [await make("Branch cleanup"), await make("Worktree cleanup")];
    await expect(
      h.agent("schedules.update", {
        projectId: h.projectId,
        scheduleId: ids[0],
        permissionMode: "auto",
      }),
    ).rejects.toThrow(/only the user puts a schedule in the auto permission mode/);
    const p = await h.propose(
      ids.map((scheduleId) => ({
        verb: "schedules.update",
        input: { scheduleId, permissionMode: "auto" },
      })),
    );
    expect(p.shown.map((s) => s.title)).toEqual([
      'Schedule "Branch cleanup"',
      'Schedule "Worktree cleanup"',
    ]);
    // Under auto its prompt runs unattended: the card shows the prompt and when, unasked.
    expect(p.shown[0]!.fields).toEqual([
      {
        label: "Prompt",
        current: "Clean up merged branches",
        proposed: "Clean up merged branches",
        kind: "text",
        widens: true,
      },
      {
        label: "When",
        current: "Daily at 02:00",
        proposed: "Daily at 02:00",
        kind: "text",
        widens: false,
      },
      {
        label: "Permission mode",
        current: "default",
        proposed: "auto",
        kind: "text",
        widens: true,
      },
    ]);
    const done = await h.approve(p);
    expect(done.results?.map((r) => r.status)).toEqual(["applied", "applied"]);
    const { schedules } = await h.call<{ schedules: { permissionMode: string }[] }>(
      "schedules.list",
      { projectId: h.projectId },
    );
    expect(schedules.map((s) => s.permissionMode)).toEqual(["auto", "auto"]);
  });

  it("a schedule's prompt the agent edits after proposing auto makes the proposal stale", async () => {
    const h = await settingsHub();
    const { schedule } = await h.call<{ schedule: { id: string } }>("schedules.create", {
      projectId: h.projectId,
      name: "Cleanup",
      prompt: "Clean up merged branches",
      rule: { kind: "daily", time: "02:00" },
      permissionMode: "default",
    });
    const p = await h.propose([
      { verb: "schedules.update", input: { scheduleId: schedule.id, permissionMode: "auto" } },
    ]);
    // Still in default, so the agent may edit the prompt itself: the card no longer shows it.
    await h.agent("schedules.update", {
      projectId: h.projectId,
      scheduleId: schedule.id,
      prompt: "Something else entirely",
    });
    await expect(h.approve(p)).rejects.toThrow(/nothing was applied: what it would set changed/);
    const { schedules } = await h.call<{ schedules: { permissionMode: string }[] }>(
      "schedules.list",
      { projectId: h.projectId },
    );
    expect(schedules[0]!.permissionMode).toBe("default");
  });

  it("Project sessions' tickets write switch: proposable, widening, and project sessions may propose", async () => {
    const h = await settingsHub();
    const { agent: before } = await h.call<{
      agent: { features: { feature: string; write: boolean | null }[] };
    }>("hub.agentTools", { agent: "project-sessions" });
    const write = (f: string) => before.features.find((x) => x.feature === f)?.write;
    expect(write("settings")).toBe(true);
    expect(write("tickets")).toBe(false);
    const p = await h.propose([
      {
        verb: "hub.setAgentTool",
        input: { agent: "project-sessions", feature: "tickets", risk: "write", on: true },
      },
    ]);
    // Another agent's switches are the person's to see: the proposer reads them hidden.
    const field = {
      label: "tickets write",
      proposed: "on",
      kind: "text",
      widens: true,
      private: true,
    };
    expect(p.shown[0]).toEqual({
      verb: "hub.setAgentTool",
      title: "Project sessions: tool switches",
      fields: [{ ...field, current: "(hidden from agents)" }],
    });
    expect(p.hash).toBe("");
    expect((await h.seen(p)).shown[0]!.fields).toEqual([{ ...field, current: "off (default)" }]);
    await h.approve(p);
    const { agent: after } = await h.call<{
      agent: { features: { feature: string; write: boolean | null }[] };
    }>("hub.agentTools", { agent: "project-sessions" });
    expect(after.features.find((x) => x.feature === "tickets")?.write).toBe(true);
  });

  it("the start mode and a Claude Code setting, with the file shown", async () => {
    const h = await settingsHub();
    const p = await h.propose([
      { verb: "sessions.setStartMode", input: { mode: "auto" } },
      {
        verb: "harness.setSetting",
        input: { scope: "local", key: "permissions.allow", value: ["Bash(pnpm test)"] },
      },
    ]);
    expect(p.shown[0]!.fields[0]).toMatchObject({
      current: "default",
      proposed: "auto",
      widens: true,
    });
    expect(p.shown[1]!.fields).toEqual([
      {
        label: "File",
        current: join(h.repo, ".claude", "settings.local.json"),
        proposed: join(h.repo, ".claude", "settings.local.json"),
        kind: "path",
        widens: false,
      },
      {
        label: "permissions.allow",
        current: null,
        proposed: '[\n  "Bash(pnpm test)"\n]',
        kind: "text",
        widens: true,
      },
    ]);
    const done = await h.approve(p);
    expect(done.results?.map((r) => r.status)).toEqual(["applied", "applied"]);
    expect((await h.call("sessions.startMode", {})).mode).toBe("auto");
  });

  it("refuses Claude Code settings beyond the project or holding secrets, and pins what it showed", async () => {
    const h = await settingsHub();
    await expect(
      h.propose([
        { verb: "harness.setSetting", input: { scope: "user", key: "model", value: "opus" } },
      ]),
    ).rejects.toThrow(/user-scope setting reaches every project/);
    await expect(
      h.propose([
        {
          verb: "harness.setSetting",
          input: { scope: "local", key: "env.GITHUB_TOKEN", value: "x" },
        },
      ]),
    ).rejects.toThrow(/env values may hold secrets/);
    // Removing a deny rule widens what agents may do, as adding an allow rule does.
    mkdirSync(join(h.repo, ".claude"));
    const file = join(h.repo, ".claude", "settings.local.json");
    writeFileSync(file, JSON.stringify({ permissions: { deny: ["Bash(rm:*)"] } }));
    const p = await h.propose([
      {
        verb: "harness.setSetting",
        input: { scope: "local", key: "permissions.deny", remove: true },
      },
    ]);
    expect(p.shown[0]!.fields[1]).toMatchObject({
      current: '[\n  "Bash(rm:*)"\n]',
      proposed: null,
      widens: true,
    });
    // The value moves after the card showed it: nothing is written over it, and the card
    // shows the value now, for the person to approve again.
    const two = JSON.stringify({ permissions: { deny: ["Bash(rm:*)", "Bash(curl:*)"] } });
    writeFileSync(file, two);
    await expect(h.approve(p)).rejects.toThrow(/a current value changed/);
    expect(readFileSync(file, "utf8")).toBe(two);
  });

  it("the projects the lead sees: hidden from the proposer, shown to the person", async () => {
    const h = await settingsHub();
    const p = await h.propose([{ verb: "lead.setVisible", input: { projectIds: [h.projectId] } }]);
    expect(p.shown[0]!.fields[0]).toMatchObject({
      label: "Projects",
      current: "(hidden from agents)",
      proposed: "repo",
      widens: true,
    });
    expect(p.hash).toBe("");
    expect((await h.seen(p)).shown[0]!.fields[0]!.current).toBe("none");
    const done = await h.approve(p);
    expect(done.status).toBe("approved");
    expect((await h.call("lead.visible", {})).projectIds).toEqual([h.projectId]);
  });

  it("a switch set back to its default it already has changes nothing", async () => {
    const h = await settingsHub();
    await expect(
      h.propose([
        {
          verb: "hub.setAgentTool",
          input: { agent: "project-sessions", feature: "tickets", risk: "write", on: null },
        },
      ]),
    ).rejects.toThrow(/nothing would change/);
  });

  it("a worktree setting shows what it keeps, and dev-hub's own pins can't be proposed", async () => {
    const h = await settingsHub();
    const p = await h.propose([{ verb: "workspaces.setSetting", input: { kind: "worktree" } }]);
    expect(p.shown[0]!.fields.map((f) => f.label)).toEqual([
      "Kind",
      "Worktree folder",
      "Branch",
      "Base branch",
    ]);
    await expect(
      h.propose([
        {
          verb: "workspaces.setSetting",
          input: { kind: "worktree", worktree: { where: "/tmp/x" } },
        },
      ]),
    ).rejects.toThrow(/must name a folder inside the project/);
    await expect(
      h.propose([
        { verb: "workspaces.setSetting", input: { kind: "none", expectPins: { custom: "x" } } },
      ]),
    ).rejects.toThrow(/expectPins is dev-hub's own to fill in/);
  });
});
