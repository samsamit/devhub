// Workspaces end to end (docs/specs/workspaces.md), wired as the composition
// root wires them: real projects, tickets, rooms, library, lead and sessions on
// a fake Agent SDK, with a scratch git repo as the project (never a real one).
// Runs only while workspaces is installed, so removing it keeps the suite green.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
import { createFakeQuery, fakeCatalog, type FakeRun } from "@dev-hub/feature-sessions/fake-sdk";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { installedNames, loadFeatures } from "./hub.ts";

const installed = await loadFeatures(installedNames());
const runs = (name: string) =>
  resolveEnabled(installed, [name]).features.some((f) => f.name === name);
const workspacesInstalled = runs("workspaces") && runs("rooms") && runs("lead");

type Ticket = { id: string; key: string; title: string; fields: Record<string, string> };

const homes: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

async function workspacesHub() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "dev-hub-workspaces-e2e-")));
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
  const lead = createLeadFeature({ dir: () => join(home, "lead") });
  const library = createLibraryFeature({ dir: () => join(home, "library") });
  const others = await loadFeatures(
    installedNames().filter((n) => !["sessions", "lead", "library"].includes(n)),
  );
  const all = [...others, sessions, lead, library];
  const features = resolveEnabled(
    all,
    all.map((f) => f.name),
  ).features;
  const registry = createRegistry(features);
  const db = openDatabase(":memory:");
  migrate(db, features);
  const bus = createEventBus();
  const ctx = createVerbContext({ registry, db, bus });
  // The runtime wires `on` handlers, each in its feature's own context; this hub does it
  // for tickets and workspaces, and `settled` waits for what they started.
  const heard: Promise<unknown>[] = [];
  for (const name of ["tickets", "workspaces"]) {
    const feature = features.find((f) => f.name === name)!;
    const own = createVerbContext({ registry, db, bus, feature: name });
    bus.subscribe((event) => {
      const handler = feature.on?.[event.type];
      if (handler) heard.push(Promise.resolve(handler(event, own)));
    });
  }
  const settled = async () => {
    while (heard.length > 0) await Promise.all(heard.splice(0));
  };
  await library.start!(ctx);
  mkdirSync(join(home, "library", "agents"), { recursive: true });
  writeFileSync(
    join(home, "library", "agents", "builder.md"),
    "---\nname: builder\ndescription: Builds\n---\n\nYou build.\n",
  );
  const call = async <T = Record<string, any>>(name: string, input: unknown) =>
    (await ctx.call!(name, input)) as T;
  const agent = async <T = Record<string, any>>(name: string, input: unknown) =>
    (await ctx.as!("agent", { session: "lead-1" }).call!(name, input)) as T;
  // A scratch repo on main with one commit.
  const repo = join(home, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  writeFileSync(join(repo, ".gitignore"), ".claude/worktrees/\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "first");
  const { project } = await call<{ project: { id: string } }>("projects.add", { path: repo });
  const runOf = (sessionId: string): FakeRun =>
    fake.runs.findLast((r) => r.options.env?.DEV_HUB_SESSION_ID === sessionId)!;
  return { home, repo, projectId: project.id, call, agent, runOf, settled };
}

describe.skipIf(!workspacesInstalled)("workspaces", () => {
  it("tickets.start makes the ticket's worktree, runs the session in it and shows it on the ticket", async () => {
    const h = await workspacesHub();
    const { projectId } = h;
    await h.call("workspaces.setSetting", { projectId, kind: "worktree" });
    const { ticket } = await h.call<{ ticket: Ticket }>("tickets.create", {
      projectId,
      title: "Export invoices",
    });
    // The lead starts it: an agent's call, with no word of the person's needed.
    const { session } = await h.agent<{ session: { id: string } }>("tickets.start", {
      projectId,
      ticketId: ticket.key,
    });
    const path = join(h.repo, ".claude", "worktrees", "T-1");
    expect(h.runOf(session.id).options.cwd).toBe(path);
    expect(git(path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("t-1-export-invoices");
    const { sessions } = await h.call<{
      sessions: { id: string; projectId: string; directory?: string }[];
    }>("sessions.list", { projectId });
    expect(sessions.find((s) => s.id === session.id)).toMatchObject({ projectId, directory: path });
    await h.settled();
    const { ticket: shown } = await h.call<{ ticket: Ticket }>("tickets.get", {
      projectId,
      ticketId: ticket.id,
    });
    expect(shown.fields).toMatchObject({
      "workspaces.path": path,
      "workspaces.branch": "t-1-export-invoices",
    });
    // A later session on the ticket reuses it.
    const { session: second } = await h.call<{ session: { id: string } }>("tickets.start", {
      projectId,
      ticketId: ticket.id,
    });
    expect(h.runOf(second.id).options.cwd).toBe(path);
    // An agent can't point a session at another folder of the project.
    mkdirSync(join(h.repo, "sub"));
    await expect(
      h.agent("sessions.start", { projectId, prompt: "x", directory: join(h.repo, "sub") }),
    ).rejects.toThrow(/isn't one of the project's workspaces/);
    // Nor set the setting, nor remove a workspace.
    await expect(h.agent("workspaces.setSetting", { projectId, kind: "none" })).rejects.toThrow();
    const { workspaces } = await h.call<{ workspaces: { id: string }[] }>("workspaces.list", {
      projectId,
    });
    await expect(
      h.agent("workspaces.remove", { projectId, workspaceId: workspaces[0]!.id }),
    ).rejects.toThrow();
    // The person removes it once its sessions stopped; the field clears.
    await h.call("sessions.stop", { id: session.id });
    await h.call("sessions.stop", { id: second.id });
    await vi.waitFor(async () => {
      await h.call("workspaces.remove", { projectId, workspaceId: workspaces[0]!.id });
    });
    expect(existsSync(path)).toBe(false);
    await h.settled();
    const { ticket: after } = await h.call<{ ticket: Ticket }>("tickets.get", {
      projectId,
      ticketId: ticket.id,
    });
    expect(after.fields["workspaces.path"]).toBeUndefined();
  });

  it("a room linked to a ticket starts its members in the ticket's workspace", async () => {
    const h = await workspacesHub();
    const { projectId } = h;
    await h.call("workspaces.setSetting", { projectId, kind: "worktree" });
    const { ticket } = await h.call<{ ticket: Ticket }>("tickets.create", {
      projectId,
      title: "Export",
    });
    await h.call("lead.setVisible", { projectIds: [projectId] });
    const { room: open } = await h.call<{ room: { members: { sessionId: string }[] } }>(
      "rooms.create",
      {
        projectId,
        title: "Export crew",
        goal: "Write the export.",
        members: [{ name: "builder", role: "dev-hub:builder" }],
        ticketId: ticket.key,
      },
    );
    expect(h.runOf(open.members[0]!.sessionId).options.cwd).toBe(
      join(h.repo, ".claude", "worktrees", "T-1"),
    );
    await h.settled();
  });

  it("a project on none starts in its folder, as before", async () => {
    const h = await workspacesHub();
    const { projectId } = h;
    await h.call("tickets.create", { projectId, title: "Export" });
    const { session } = await h.call<{ session: { id: string } }>("tickets.start", {
      projectId,
      ticketId: "T-1",
    });
    expect(h.runOf(session.id).options.cwd).toBe(h.repo);
    await h.settled();
  });
});
