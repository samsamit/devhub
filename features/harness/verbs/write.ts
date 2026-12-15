import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { emitChanged, isInsideProject, writeFileContent } from "../edit.ts";
import { harnessFile } from "../files.ts";
import { pluginAt, livePlaces, type HarnessPlaces } from "../places.ts";
import { projectId, projectPath } from "../project.ts";

export const writeVerb = (places: () => HarnessPlaces) =>
  defineVerb({
    name: "harness.write",
    // A file outside the project's folder and its personal library is the user's own, under
    // ~/.claude or in the common library.
    scope: {
      project: "projectId",
      beyond: async (input, ctx) => {
        if (await isInsideProject(input.path, await projectPath(ctx, input.projectId))) {
          return false;
        }
        const personal = pluginAt(await livePlaces(ctx, places(), input.projectId), "personal");
        return !personal || !(await isInsideProject(input.path, personal.path));
      },
    },
    risk: "write",
    description:
      "Replaces the content of one skill, agent or rule file of a project's harness (a path " +
      "from harness.list, the libraries' included) in place. Files of the managed policy or " +
      "of folders above the project are not changed. Refused when the new content would be " +
      "broken as harness.list reads it, or when `previous` is given and the file no longer " +
      "holds it (someone changed it since). From an agent, also refused when the change " +
      "touches fields that widen what agents may do (either's name; a skill's allowed-tools, " +
      "hooks or !`command` lines; an agent's tools, disallowedTools, permissionMode, hooks, " +
      "mcpServers or skills; a YAML << merge key), or when the " +
      "file links outside the project, ~/.claude and the library. Returns the file's new " +
      "harness.list entry.",
    input: z.object({
      projectId,
      path: z.string().min(1).describe("The file's absolute path, as harness.list gives it."),
      content: z.string().describe("The whole new file: frontmatter, then markdown."),
      previous: z
        .string()
        .optional()
        .describe(
          "The content as you read it (harness.read's content); the write is refused when the " +
            "file changed since. Leave out to overwrite whatever is there.",
        ),
    }),
    output: z.object({ file: harnessFile.describe("The file's new harness.list entry.") }),
    run: async (input, ctx) => {
      const file = await writeFileContent(
        ctx,
        input,
        await projectPath(ctx, input.projectId),
        await livePlaces(ctx, places(), input.projectId),
      );
      emitChanged(ctx, input.projectId, file.path, "edited");
      return { file };
    },
  });
