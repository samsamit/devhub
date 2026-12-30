import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { SyncProject } from "../contract.ts";
import type { Engine } from "../engine.ts";
import { projectIn, projectsIn } from "../projects.ts";

export const status = (engine: Engine) =>
  defineVerb({
    name: "sync.status",
    scope: { project: "projectId", lists: "projects" },
    risk: "read",
    description:
      "How dev-hub keeps projects' main branches in sync with their remotes: per project its " +
      "setting (on, remote, branch, how often, what happens on a problem) and how the last sync " +
      "went (in a sentence, commits ahead and behind, when, what blocks it). One project with " +
      "projectId, else every project where it was ever set. Reads what is stored; sync.now " +
      "looks again.",
    input: z.object({
      projectId: z.string().min(1).optional().describe("Only this project (projects.list)."),
    }),
    output: z.object({ projects: z.array(SyncProject).describe("The projects, by name.") }),
    run: async ({ projectId }, ctx) => {
      if (projectId) return { projects: [engine.view(await projectIn(ctx, projectId))] };
      const projects = (await projectsIn(ctx)).filter((p) => engine.isSet(p.id));
      return {
        projects: projects.toSorted((a, b) => a.name.localeCompare(b.name)).map(engine.view),
      };
    },
  });

export const now = (engine: Engine) =>
  defineVerb({
    name: "sync.now",
    scope: { project: "projectId" },
    risk: "write",
    description:
      "Syncs a project's branch with its remote now, as the timer does: fetches, then moves the " +
      "local branch when nothing can be lost, else says what blocks it. With new commits on " +
      "both sides and the setting's rebase on, the local commits are replayed on the remote's " +
      "when every one applies cleanly, which gives them new hashes; the old tip stays at " +
      "refs/dev-hub/before-sync/<branch>. Never pushes. Refused while the person has it off for the project (sync.setSetting is " +
      "theirs). It waits while a session is at work in the project folder, the calling one " +
      "too: it then runs by itself once that session stops. Emits sync.status, and sync.moved " +
      "when the branch moved. Returns how it went.",
    input: z.object({
      projectId: z.string().min(1).describe("The project (an id from projects.list)."),
    }),
    output: z.object({ project: SyncProject.describe("The project's sync after it.") }),
    run: async ({ projectId }, ctx) => {
      const project = await projectIn(ctx, projectId);
      await engine.run(projectId);
      return { project: engine.view(project) };
    },
  });

const answered = {
  projectId: z.string().min(1).describe("The project (an id from projects.list)."),
  key: z.string().min(1).describe("The problem's key as it was shown; another one is refused."),
};
const after = z.object({ project: SyncProject.describe("The project's sync after it.") });

export const skip = (engine: Engine) =>
  defineVerb({
    name: "sync.skip",
    scope: { project: "projectId" },
    risk: "write",
    agents: false,
    description:
      "The person's answer to a project's sync problem: leave it. It goes from Needs you and no " +
      "session starts for it until something else blocks the sync, or after one went through. " +
      "Syncs go on trying. Emits sync.status.",
    input: z.object(answered),
    output: after,
    run: async ({ projectId, key }, ctx) => ({
      project: engine.skip(await projectIn(ctx, projectId), key),
    }),
  });

export const investigate = (engine: Engine) =>
  defineVerb({
    name: "sync.investigate",
    scope: { project: "projectId" },
    risk: "write",
    agents: false,
    description:
      "The person's answer to a project's sync problem: start a session in the project folder, " +
      "in the default permission mode, that finds out what is in the way and works it out as " +
      "far as it may, never pushing. When it stops the project syncs again, and the problem " +
      "comes back to the person if it still stands. Emits sync.status.",
    input: z.object(answered),
    output: after,
    run: async ({ projectId, key }, ctx) => ({
      project: await engine.investigate(await projectIn(ctx, projectId), key),
    }),
  });
