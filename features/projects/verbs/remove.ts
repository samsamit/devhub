import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import type { ProjectsEvent } from "../project.ts";

export const remove = defineVerb({
  name: "projects.remove",
  // Deleting is the user's call: agents never get it (D17).
  risk: "approve",
  description:
    "Removes a project from dev-hub's list. The folder and its files on disk are never touched, " +
    "nor are dev-hub's own files kept for the folder (such as its personal library); adding " +
    "the folder again later finds them. Fails when no project has the id. Returns the " +
    "removed id.",
  input: z.object({
    id: z.string().min(1).describe("Id of the project to remove (from projects.list)."),
  }),
  output: z.object({ id: z.string().describe("Id of the project that was removed.") }),
  run: async ({ id }, { db, emit }) => {
    const { changes } = db.prepare("DELETE FROM projects_folders WHERE id = ?").run(id);
    if (changes === 0) throw new VerbFailure(`there is no project with id "${id}"`);
    emit({ type: "projects.removed", id } satisfies ProjectsEvent);
    return { id };
  },
});
