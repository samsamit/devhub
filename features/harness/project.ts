// The project's folder, asked of the projects feature through its verb (D8).

import { VerbFailure, type VerbContext } from "@dev-hub/core";
import { z } from "zod";

export const projectId = z.string().min(1).describe("The project (an id from projects.list).");

export async function projectPath(ctx: VerbContext, id: string): Promise<string> {
  if (!ctx.call) throw new Error("harness verbs need ctx.call to reach projects.list");
  const { projects } = (await ctx.call("projects.list", { includeHidden: true })) as {
    projects: { id: string; path: string }[];
  };
  const project = projects.find((p) => p.id === id);
  if (!project) throw new VerbFailure(`there is no project with id "${id}"`);
  return project.path;
}
