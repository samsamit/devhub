import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { deleteFile, emitChanged } from "../edit.ts";
import { livePlaces, type HarnessPlaces } from "../places.ts";
import { projectId, projectPath } from "../project.ts";

export const deleteVerb = (places: () => HarnessPlaces) =>
  defineVerb({
    name: "harness.delete",
    risk: "approve",
    description:
      "Deletes one skill, agent or rule of a project's harness (a path from harness.list): a " +
      "skill's whole folder (its SKILL.md and every file beside it; only the link when the " +
      "folder is a link), or the agent or rule file. Files in the managed policy or in folders " +
      "above the project are not deleted. There is no undo. Only the user may call it.",
    input: z.object({
      projectId,
      path: z.string().min(1).describe("The file's absolute path, as harness.list gives it."),
    }),
    output: z.object({
      deleted: z.string().describe("Absolute path of what was deleted: the file or skill folder."),
    }),
    run: async (input, ctx) => {
      const deleted = await deleteFile(
        input.path,
        await projectPath(ctx, input.projectId),
        await livePlaces(ctx, places(), input.projectId),
      );
      emitChanged(ctx, input.projectId, deleted, "deleted");
      return { deleted };
    },
  });
