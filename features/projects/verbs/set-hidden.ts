import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { fromRow, projectSchema, type ProjectRow, type ProjectsEvent } from "../project.ts";

export const setHidden = defineVerb({
  name: "projects.setHidden",
  // What lists show is the user's call (or a feature's for its own folder): never an agent's.
  agents: false,
  risk: "write",
  description:
    "Hides a project from project lists, or shows it again. A hidden project still exists " +
    "and works by id; only lists leave it out (projects.list includeHidden shows it). Fails " +
    "when no project has the id. Only the user may call it, not an agent.",
  input: z.object({
    id: z.string().min(1).describe("Id of the project (from projects.list)."),
    hidden: z.boolean().describe("True to hide it, false to show it again."),
  }),
  output: z.object({ project: projectSchema.describe("The project as it is now.") }),
  run: async ({ id, hidden }, { db, emit }) => {
    const row = db
      .prepare("UPDATE projects_folders SET hidden = ? WHERE id = ? RETURNING *")
      .get(hidden ? 1 : 0, id) as ProjectRow | undefined;
    if (!row) throw new VerbFailure(`there is no project with id "${id}"`);
    const project = fromRow(row);
    emit({ type: "projects.updated", project } satisfies ProjectsEvent);
    return { project };
  },
});
