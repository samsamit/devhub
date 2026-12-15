import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { FOLDER_ENTRIES, listFolder } from "../tree.ts";
import { expected, folderOf } from "./paths.ts";

export const folder = defineVerb({
  name: "projects.folder",
  scope: { project: "id" },
  risk: "read",
  description:
    "Lists what is directly in one folder of a project, folders first, to look around its files " +
    "a level at a time. To find a file by name use projects.files, which searches the whole " +
    "project; to find a folder to add as a project use projects.browse. In a git repo it leaves " +
    "out what .gitignore excludes; elsewhere node_modules and the like. A link to a folder or " +
    "out of the project shows as link and isn't followed. Refuses a path outside the project. " +
    "Reads no file's content.",
  input: z.object({
    id: z.string().min(1).describe("The project's id (from projects.list)."),
    path: z
      .string()
      .default("")
      .describe("The folder, relative to the project's; left out, the project's folder itself."),
    fresh: z
      .boolean()
      .default(false)
      .describe("True asks git again; otherwise its list may be a few seconds old."),
  }),
  output: z.object({
    entries: z
      .array(
        z.object({
          name: z.string(),
          path: z.string().describe("Relative to the project folder."),
          kind: z.enum(["file", "dir", "link"]),
        }),
      )
      .describe("What is in it, folders first, by name."),
    truncated: z.boolean().describe(`True when it holds more than ${FOLDER_ENTRIES} entries.`),
  }),
  run: ({ id, path, fresh }, ctx) => expected(() => listFolder(folderOf(id, ctx), path, fresh)),
});
