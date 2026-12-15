import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { fromRow, projectSchema, type ProjectRow, type ProjectsEvent } from "../project.ts";
import { resolveFolder } from "./add.ts";

export const update = defineVerb({
  name: "projects.update",
  // Which folder a project's sessions run in is the user's call, never an agent's.
  agents: false,
  risk: "write",
  description:
    "Renames a project or points it at another folder, keeping its id (its tickets and " +
    "settings stay with it). The folder is resolved like projects.add's. Only a project with " +
    "no sessions moves: Claude Code keeps a session's transcript by its folder, so a moved " +
    "one couldn't resume (add the other folder as a new project instead). Fails when no " +
    "project has the id, the name is empty, the folder is missing or already another " +
    "project, or the project has sessions. Only the user may call it, not an agent.",
  input: z.object({
    id: z.string().min(1).describe("Id of the project (from projects.list)."),
    name: z.string().optional().describe("The project's new display name."),
    path: z
      .string()
      .optional()
      .describe("Absolute path of its new folder; a leading ~ means the user's home folder."),
  }),
  output: z.object({ project: projectSchema.describe("The project as it is now.") }),
  run: async ({ id, name, path }, ctx) => {
    const { db, emit } = ctx;
    const row = db.prepare("SELECT * FROM projects_folders WHERE id = ?").get(id) as
      | ProjectRow
      | undefined;
    if (!row) throw new VerbFailure(`there is no project with id "${id}"`);
    const nextName = name === undefined ? row.name : name.trim();
    if (!nextName) throw new VerbFailure("a project's name can't be empty");
    const nextPath = path === undefined ? row.path : resolveFolder(path);
    if (
      nextPath !== row.path &&
      db.prepare("SELECT 1 FROM projects_folders WHERE path = ?").get(nextPath)
    ) {
      throw new VerbFailure(`${nextPath} is already a project`);
    }
    if (nextPath !== row.path && (await hasSessions(ctx, id))) {
      throw new VerbFailure(
        "this project has sessions, and Claude Code keeps their transcripts by folder: moving " +
          "it would stop them resuming. Add the other folder as a new project instead",
      );
    }
    const updated = db
      .prepare("UPDATE projects_folders SET name = ?, path = ? WHERE id = ? RETURNING *")
      .get(nextName, nextPath, id) as ProjectRow;
    const project = fromRow(updated);
    emit({ type: "projects.updated", project } satisfies ProjectsEvent);
    return { project };
  },
});

/**
 * Whether the project has sessions, asked through the sessions feature's verb.
 * Without an answer (sessions off) it counts as yes: a move is never a guess.
 */
async function hasSessions(
  ctx: { call?: (name: string, input: unknown) => Promise<unknown> },
  projectId: string,
): Promise<boolean> {
  try {
    const { sessions } = (await ctx.call!("sessions.list", { projectId })) as {
      sessions: unknown[];
    };
    return sessions.length > 0;
  } catch {
    return true;
  }
}
