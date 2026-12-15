import { randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { projectSchema, type Project, type ProjectsEvent } from "../project.ts";

/** Expands `~`, requires an absolute path and resolves it to the real folder. */
export function resolveFolder(input: string): string {
  const trimmed = input.trim();
  const expanded =
    trimmed === "~" || trimmed.startsWith("~/") ? join(homedir(), trimmed.slice(1)) : trimmed;
  if (!isAbsolute(expanded)) {
    throw new VerbFailure(
      `"${input}" is not an absolute path; give the full path or start with ~/`,
    );
  }
  let real: string;
  try {
    real = realpathSync(expanded);
  } catch {
    throw new VerbFailure(`there is no folder at ${expanded}`);
  }
  if (!statSync(real).isDirectory()) throw new VerbFailure(`${expanded} is not a folder`);
  return real;
}

export const add = defineVerb({
  name: "projects.add",
  scope: "beyond",
  risk: "write",
  description:
    "Adds a local folder (usually a git repo) to dev-hub's project list so sessions can run " +
    "in it. Only records the folder in dev-hub; nothing is written into it. Fails when the " +
    "path does not exist, is not a folder, or is already a project. Returns the new project. " +
    "`hidden` (the user's or a feature's, never an agent's) keeps it out of project lists.",
  input: z.object({
    path: z
      .string()
      .min(1)
      .describe("Absolute path of the folder to add; a leading ~ means the user's home folder."),
    hidden: z
      .boolean()
      .optional()
      .describe("Keep it out of project lists, for a folder dev-hub keeps for itself."),
  }),
  output: z.object({ project: projectSchema.describe("The project just added.") }),
  run: async ({ path, hidden }, { db, emit, caller }) => {
    if (hidden && caller === "agent") {
      throw new VerbFailure("only the user hides a project; agents can't");
    }
    const real = resolveFolder(path);
    if (db.prepare("SELECT 1 FROM projects_folders WHERE path = ?").get(real)) {
      throw new VerbFailure(`${real} is already a project`);
    }
    const project: Project = {
      id: randomUUID(),
      name: basename(real) || real,
      path: real,
      addedAt: new Date().toISOString(),
      hidden: hidden ?? false,
    };
    db.prepare(
      "INSERT INTO projects_folders (id, name, path, added_at, hidden) VALUES (?, ?, ?, ?, ?)",
    ).run(project.id, project.name, project.path, project.addedAt, hidden ? 1 : 0);
    emit({ type: "projects.added", project } satisfies ProjectsEvent);
    return { project };
  },
});
