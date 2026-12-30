// The projects as `projects` lists them, hidden ones too.

import { VerbFailure, type VerbContext } from "@dev-hub/core";

export type Project = { id: string; name: string; path: string };

export async function projectsIn(ctx: VerbContext): Promise<Project[]> {
  const { projects } = (await ctx.call!("projects.list", { includeHidden: true })) as {
    projects: Project[];
  };
  return projects;
}

export async function projectIn(ctx: VerbContext, projectId: string): Promise<Project> {
  const project = (await projectsIn(ctx)).find((p) => p.id === projectId);
  if (!project) throw new VerbFailure(`there is no project with id "${projectId}"`);
  return project;
}
