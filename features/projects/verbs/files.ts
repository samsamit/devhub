import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { FILE_LIMIT, listFiles, onDisk, rankFiles, withFolders } from "../files.ts";
import type { ProjectRow } from "../project.ts";
import { expected } from "./paths.ts";

export const files = defineVerb({
  name: "projects.files",
  scope: { project: "id" },
  risk: "read",
  description:
    "Finds files and folders in a project's folder by name, best matches first, as relative " +
    "paths (folders end in /). In a git repo it lists tracked files plus untracked ones that " +
    ".gitignore doesn't exclude; elsewhere it walks the folder, skipping node_modules and " +
    "the like. Use a path in a message to Claude as @path. Reads only.",
  input: z.object({
    id: z.string().min(1).describe("The project's id (from projects.list)."),
    query: z
      .string()
      .optional()
      .describe("Part of a file name or path, matched case-insensitively; omit for any."),
    limit: z.number().int().min(1).max(200).default(50).describe("At most this many results."),
  }),
  output: z.object({
    files: z
      .array(
        z.object({
          path: z.string().describe("Relative to the project folder; a folder ends in /."),
          kind: z.enum(["file", "dir"]),
        }),
      )
      .describe("The matches, best first."),
    truncated: z
      .boolean()
      .describe(
        `True when the project is too big to search whole (over ${FILE_LIMIT} files, say).`,
      ),
  }),
  run: async ({ id, query, limit }, { db }) => {
    const row = db.prepare("SELECT * FROM projects_folders WHERE id = ?").get(id) as
      | ProjectRow
      | undefined;
    if (!row) throw new VerbFailure(`there is no project with id "${id}"`);
    const { files, truncated } = await expected(() => listFiles(row.path));
    const found = rankFiles(withFolders(files), query ?? "", limit);
    return { files: await onDisk(row.path, found), truncated };
  },
});
