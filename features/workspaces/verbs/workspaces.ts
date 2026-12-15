import { defineVerb, VerbFailure, type VerbContext } from "@dev-hub/core";
import { existsSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { z } from "zod";
import { Ask, CheckedWorkspace, Workspace } from "../contract.ts";
import {
  call,
  checked,
  diffOf,
  ensure as ensureWorkspace,
  inside,
  isWorkTree,
  keepAsk,
  projectRoot,
  remove as removeWorkspace,
  removeAnyway as removeWorkspaceAnyway,
  sessionsIn,
  storeOf,
  strip,
  pullsIn,
  ticketOf,
  ticketsIn,
} from "../workspaces.ts";

const projectId = z.string().min(1).describe("The project (an id from projects.list).");

export const ensure = defineVerb({
  name: "workspaces.ensure",
  scope: { project: "projectId" },
  risk: "write",
  description:
    "Makes or reuses a ticket's workspace by the project's setting, before work starts on it " +
    "(tickets.start and rooms, as a member starts, call it): a stored one that is ok is reused, a missing " +
    "one made again, a broken one refused. worktree runs git and, once, the setup command; " +
    "custom runs the person's command. Runs only what the person set. Give ticketId, or " +
    "roomId for a room linked to a ticket. Returns the workspace, or null when the project's " +
    "setting is none (or the room isn't on a ticket). Emits workspaces.upserted when it makes one.",
  input: z.object({
    projectId,
    ticketId: z.string().min(1).optional().describe("The ticket: its id or key."),
    roomId: z.string().min(1).optional().describe("A room: the ticket it is linked to."),
  }),
  output: z.object({
    workspace: Workspace.nullable().describe("The ticket's workspace; null for none."),
  }),
  run: async (input, ctx) => {
    if (!input.ticketId === !input.roomId) throw new VerbFailure("give ticketId or roomId");
    let ticketId = input.ticketId;
    if (input.roomId) {
      const tickets = await ticketsIn(ctx, input.projectId);
      ticketId = [...tickets.values()].find((t) => t.roomIds?.includes(input.roomId!))?.id;
      if (!ticketId) return { workspace: null };
    }
    return { workspace: await ensureWorkspace(ctx, input.projectId, ticketId!) };
  },
});

export const get = defineVerb({
  name: "workspaces.get",
  scope: { project: "projectId" },
  risk: "read",
  description:
    "The stored workspace of a ticket (ticketId, its id) or at a folder (path), or null; " +
    "runs no checks (workspaces.list does).",
  input: z.object({
    projectId,
    ticketId: z.string().min(1).optional().describe("The ticket's id."),
    path: z.string().min(1).optional().describe("An absolute folder."),
  }),
  output: z.object({ workspace: Workspace.nullable().describe("The workspace, or null.") }),
  run: async (input, ctx) => {
    if (!input.ticketId === !input.path) throw new VerbFailure("give ticketId or path");
    const store = storeOf(ctx);
    if (input.ticketId) {
      const w = store.forTicket(input.projectId, input.ticketId);
      return { workspace: w ? strip(w) : null };
    }
    const real = (p: string) => (existsSync(p) ? realpathSync.native(p) : p);
    const at = real(input.path!);
    const w = store.list(input.projectId).find((x) => real(x.path) === at);
    return { workspace: w ? strip(w) : null };
  },
});

export const list = defineVerb({
  name: "workspaces.list",
  scope: { project: "projectId" },
  risk: "read",
  description:
    "Every workspace of the project (or of one ticket), with its checks: status (ok, missing, " +
    "broken), uncommitted changes, whether its branch is merged into its base, its ticket's " +
    "state, its ticket's pull request (pull: merged, closed, open, draft or none, from the PRs on " +
    "the workspace's branch; null when pulls is off), mergeOk (what requireMerged accepts: " +
    "merged, no commits of its own, or its PR merged) and ready (done, merged or its PR merged, " +
    "nothing uncommitted: dev-hub offers removing it).",
  input: z.object({
    projectId,
    ticketId: z.string().min(1).optional().describe("Only this ticket's (its id)."),
  }),
  output: z.object({
    workspaces: z.array(CheckedWorkspace).describe("Oldest first."),
  }),
  run: async (input, ctx) => {
    await projectRoot(ctx, input.projectId);
    const tickets = await ticketsIn(ctx, input.projectId);
    const all = storeOf(ctx)
      .list(input.projectId)
      .filter((w) => !input.ticketId || w.ticketId === input.ticketId);
    const sessions = await sessionsIn(ctx, input.projectId);
    const pulls = all.length ? await pullsIn(ctx, input.projectId) : null;
    return {
      workspaces: await Promise.all(all.map((w) => checked(ctx, w, tickets, sessions, pulls))),
    };
  },
});

export const remove = defineVerb({
  name: "workspaces.remove",
  scope: { project: "projectId" },
  // Deleting a folder of work is the person's call, never an agent's; automatic only through a
  // trigger the person approved (ADR 0015), which calls it as the person.
  risk: "approve",
  description:
    "The person's call: removes a ticket's workspace. Refused while it has uncommitted " +
    "changes (untracked files included) or a session runs in it. A worktree goes with " +
    "`git worktree remove` (its branch stays); custom runs the command's remove. " +
    "requireMerged also refuses unless its branch is merged into its base, has no commits of " +
    "its own, or its ticket's pull request on that branch is merged (a squash merge counts " +
    "then), checked under the same lock as the other checks. With ask, when uncommitted " +
    "changes are the only thing in the way, it records an ask for the person in Needs you " +
    "(answered with workspaces.removeAnyway or workspaces.keep) and answers asked: true " +
    "instead of refusing; changes the person kept stay unasked until they differ. It never " +
    "discards changes itself. Never an agent's; a trigger the person approved calls it for " +
    "them (ADR 0015). Emits workspaces.removed, or workspaces.ask for an ask.",
  input: z.object({
    projectId,
    workspaceId: z.string().min(1).describe("The workspace (an id from workspaces.list)."),
    requireMerged: z
      .boolean()
      .optional()
      .describe(
        "true: refuse unless its branch is merged, has no commits of its own, or its pull " +
          "request is merged (the workspace's mergeOk).",
      ),
    ask: z
      .boolean()
      .optional()
      .describe("true: ask the person when only uncommitted changes block it. Default false."),
    askedBy: z
      .string()
      .max(100)
      .optional()
      .describe("A label for who asks, shown on the ask (the trigger's name)."),
  }),
  output: z.object({
    removed: z.boolean().describe("Whether the workspace is gone."),
    asked: z.boolean().describe("Whether it put an ask to the person (ask: true only)."),
    report: z.string().describe("What was removed, or why it wasn't."),
  }),
  run: async (input, ctx) =>
    removeWorkspace(ctx, input.projectId, input.workspaceId, {
      requireMerged: input.requireMerged,
      ask: input.ask,
      askedBy: input.askedBy,
    }),
});

export const asks = defineVerb({
  name: "workspaces.asks",
  scope: { project: "projectId", lists: "projects" },
  risk: "read",
  description:
    "The removals waiting for the person, per project: a workspace whose only blocker is " +
    "uncommitted changes (workspaces.remove with ask). Each has the changed files (at most 50, " +
    "with the count) and who asked. Open asks only, those the person kept excluded. Every " +
    "project's, or one's with projectId; projects with none are left out. The person answers " +
    "in Needs you; an agent can only read them.",
  input: z.object({ projectId: projectId.optional() }),
  output: z.object({
    projects: z
      .array(
        z.object({
          id: z.string().describe("The project's id."),
          name: z.string().describe("The project's name."),
          asks: z.array(Ask).describe("Its open asks, oldest first."),
        }),
      )
      .describe("The projects with an open ask."),
  }),
  run: async (input, ctx) => {
    const store = storeOf(ctx);
    const { projects } = await call<{ projects: { id: string; name: string }[] }>(
      ctx,
      "projects.list",
      { includeHidden: true },
    );
    return {
      projects: projects
        .filter((p) => !input.projectId || p.id === input.projectId)
        .map((p) => ({
          id: p.id,
          name: p.name,
          asks: store.openAsks(p.id).map((a) => Ask.parse(a)),
        }))
        .filter((p) => p.asks.length > 0),
    };
  },
});

export const diff = defineVerb({
  name: "workspaces.diff",
  scope: { project: "projectId" },
  risk: "read",
  description:
    "The uncommitted changes of one workspace, per file: its git status letters and a patch " +
    "(tracked files against HEAD; an untracked text file under 64 KB as all added). A symlink " +
    "shows only where it points (note), never what is there; a binary or large file, or one " +
    "past 256 KB of patches in all, has no patch (note, truncated). Read-only.",
  input: z.object({
    projectId,
    workspaceId: z.string().min(1).describe("The workspace (an id from workspaces.list)."),
  }),
  output: z.object({
    files: z
      .array(
        z.object({
          path: z.string().describe("Relative to the workspace."),
          status: z.string().describe("git status's two letters (` M`, `??`, `A `…)."),
          patch: z.string().nullable().describe("A unified diff of the file, or null."),
          note: z.string().optional().describe("Why there is no patch."),
        }),
      )
      .describe("Every changed file, tracked or not."),
    truncated: z.boolean().describe("Some patches or files were left out for size."),
    fingerprint: z
      .string()
      .describe("The changes' fingerprint as this diff read them (the ask's, when they match)."),
    count: z.number().describe("How many files have changes; files lists at most 500."),
  }),
  run: (input, ctx) => diffOf(ctx, input.projectId, input.workspaceId),
});

export const removeAnyway = defineVerb({
  name: "workspaces.removeAnyway",
  scope: { project: "projectId" },
  // The person's click on an ask, nothing else (ADR 0018): never an agent, never proposed.
  risk: "approve",
  agents: false,
  description:
    "The person's answer to an ask: discards the uncommitted changes and removes the workspace. " +
    "Needs the open ask and the fingerprint the person saw; under the lock it re-checks " +
    "everything workspaces.remove does, and if the changes differ it refuses and refreshes the " +
    "ask. A worktree goes with `git worktree remove --force` (its branch stays); a custom " +
    "workspace only when its command's status said removeForce. Only the person's click calls it.",
  input: z.object({
    projectId,
    workspaceId: z.string().min(1).describe("The workspace with the open ask."),
    fingerprint: z.string().min(1).describe("The ask's fingerprint, as the person saw it."),
  }),
  output: z.object({ report: z.string().describe("What was removed.") }),
  run: async (input, ctx) => ({
    report: await removeWorkspaceAnyway(ctx, input.projectId, input.workspaceId, input.fingerprint),
  }),
});

export const keep = defineVerb({
  name: "workspaces.keep",
  scope: { project: "projectId" },
  risk: "write",
  agents: false,
  description:
    "The person's answer to an ask: keep the workspace and its changes. The ask leaves " +
    "Needs you and none comes again until the changes differ.",
  input: z.object({
    projectId,
    workspaceId: z.string().min(1).describe("The workspace with the open ask."),
  }),
  output: z.object({ kept: z.boolean().describe("Always true; a refusal fails the call.") }),
  run: async (input, ctx) => {
    await keepAsk(ctx, input.projectId, input.workspaceId);
    return { kept: true };
  },
});

export { call };

/**
 * A ticket's stored workspace folder, once it can be opened: it exists, a worktree is still a
 * checkout (a custom one isn't checked: its status runs the person's command) and it lies inside
 * the project. Relative to the project, as projects' verbs confine it again.
 */
async function openableFolder(
  ctx: VerbContext,
  projectId: string,
  ticketId: string,
): Promise<{ root: string; folder: string }> {
  const ticket = await ticketOf(ctx, projectId, ticketId);
  const w = storeOf(ctx).forTicket(projectId, ticket.id);
  if (!w) throw new VerbFailure(`${ticket.key} has no workspace`);
  if (!existsSync(w.path)) throw new VerbFailure(`${ticket.key}'s workspace folder is gone`);
  if (w.kind === "worktree" && !(await isWorkTree(w.path))) {
    throw new VerbFailure(`${ticket.key}'s workspace isn't a usable checkout`);
  }
  const root = await projectRoot(ctx, projectId);
  if (!inside(root, w.path)) {
    throw new VerbFailure(`${ticket.key}'s workspace leads outside the project's folder`);
  }
  const realRoot = realpathSync.native(root);
  return { root: realRoot, folder: relative(realRoot, realpathSync.native(w.path)) };
}

const ticketInput = z.object({
  projectId,
  ticketId: z.string().min(1).describe("The ticket: its id or key."),
});

export const openInEditor = defineVerb({
  name: "workspaces.openInEditor",
  scope: { project: "projectId" },
  risk: "write",
  // It starts a program on the person's machine, as projects.openInEditor does.
  agents: false,
  description:
    "The user's alone: opens a ticket's workspace folder in their editor (projects.editor), " +
    "through projects.openInEditor. Fails when the ticket has no workspace, its folder is " +
    "gone, a worktree isn't a usable checkout, or no editor is set. Returns the editor's name.",
  input: ticketInput,
  output: z.object({ editor: z.string().describe("The editor it opened in.") }),
  run: async (input, ctx) => {
    const { folder } = await openableFolder(ctx, input.projectId, input.ticketId);
    return call<{ editor: string }>(ctx, "projects.openInEditor", {
      id: input.projectId,
      path: folder,
    });
  },
});

export const reveal = defineVerb({
  name: "workspaces.reveal",
  scope: { project: "projectId" },
  risk: "write",
  agents: false,
  description:
    "The user's alone: shows a ticket's workspace folder in the file browser (Finder, " +
    "Explorer or the file manager), through projects.reveal; it only reveals. Fails as " +
    "workspaces.openInEditor does when the folder can't be opened.",
  input: ticketInput,
  output: z.object({ revealed: z.boolean().describe("Always true; a refusal fails the call.") }),
  run: async (input, ctx) => {
    const { root, folder } = await openableFolder(ctx, input.projectId, input.ticketId);
    await call(ctx, "projects.reveal", { path: join(root, folder) });
    return { revealed: true };
  },
});
