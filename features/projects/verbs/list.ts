import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { fromRow, projectSchema, type ProjectRow } from "../project.ts";

export const list = defineVerb({
  name: "projects.list",
  scope: { lists: "projects" },
  risk: "read",
  description:
    "Lists the projects (local folders) in dev-hub, oldest first, with each one's id, name and " +
    "path. Hidden ones (folders dev-hub keeps for itself) are left out unless includeHidden. " +
    "Use it to find a project's id before acting on it. Reads only; changes nothing.",
  input: z.object({
    includeHidden: z
      .boolean()
      .optional()
      .describe("Also list hidden projects, e.g. to look one up by id."),
  }),
  output: z.object({
    projects: z.array(projectSchema).describe("The projects, in the order they were added."),
  }),
  run: async ({ includeHidden }, { db }) => {
    const rows = db
      .prepare(
        `SELECT * FROM projects_folders ${includeHidden ? "" : "WHERE hidden = 0"}
         ORDER BY added_at, rowid`,
      )
      .all() as ProjectRow[];
    return { projects: rows.map(fromRow) };
  },
});
