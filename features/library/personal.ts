// A project's personal library: a plugin folder of its own under
// $DEV_HUB_HOME/project-libraries, loaded only into that project's sessions
// and never written into its repo (P1: plain .md files in a Claude plugin).

import { access } from "node:fs/promises";
import { VerbFailure, type VerbContext } from "@dev-hub/core";
import { ensurePersonal, PERSONAL_NAME, personalDir, readManifest } from "./library.ts";

/** Where the library feature keeps its folders; tests point them at temp folders. */
export type LibraryDirs = {
  /** The common library, loaded into every session. */
  common: () => string;
  /** The folder holding one personal library per project. */
  personalRoot: () => string;
};

/** A plugin folder to load, with its name and which library it is. */
export type LoadedPlugin = { name: string; path: string; place: "library" | "personal" };

/** The project's folder, asked of projects.list (D8). */
export async function projectPath(ctx: VerbContext, id: string): Promise<string> {
  if (!ctx.call) throw new Error("the library needs ctx.call to reach projects.list");
  const { projects } = (await ctx.call("projects.list", { includeHidden: true })) as {
    projects: { id: string; path: string }[];
  };
  const project = projects.find((p) => p.id === id);
  if (!project) throw new VerbFailure(`there is no project with id "${id}"`);
  return project.path;
}

/** The common library as a plugin to load; null while its plugin.json is broken. */
export async function commonPlugin(dirs: LibraryDirs): Promise<LoadedPlugin | null> {
  const path = dirs.common();
  const { name, problems } = await readManifest(path);
  return problems.length > 0 ? null : { name, path, place: "library" };
}

/**
 * A project's personal library, created (an empty plugin) the first time it
 * is asked for, with what is wrong with it and, when nothing is, the plugin to
 * load. One named like the common library is not loaded: Claude Code would
 * mix the two (a skill name goes to the first plugin loaded, an agent name to
 * the last). With `create: false`, one that isn't there yet stays so, with no
 * plugin to load.
 */
export async function personalLibrary(
  ctx: VerbContext,
  dirs: LibraryDirs,
  projectId: string,
  { create = true }: { create?: boolean } = {},
) {
  const project = await projectPath(ctx, projectId);
  const folder = personalDir(dirs.personalRoot(), project);
  if (
    !create &&
    !(await access(folder).then(
      () => true,
      () => false,
    ))
  ) {
    const problems = ["it isn't made yet"];
    return { folder, name: PERSONAL_NAME, problems, plugin: null as LoadedPlugin | null, project };
  }
  await ensurePersonal(folder, project);
  const { name, problems } = await readManifest(folder);
  const common = await commonPlugin(dirs);
  if (problems.length === 0 && common?.name === name) {
    problems.push(
      `its plugin.json names it ${name}, like the common library, so it isn't loaded; give it ` +
        "another name",
    );
  }
  const plugin: LoadedPlugin | null =
    problems.length > 0 ? null : { name, path: folder, place: "personal" };
  return { folder, name, problems, plugin, project };
}
