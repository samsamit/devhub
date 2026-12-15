// The verbs behind path and file mentions (docs/specs/mentions.md 4, ADR 0004).
// All are the person's alone (`agents: false`): they show things on the
// person's own screen, and agents have their own file tools. None sends
// anything about a path anywhere.

import { defineVerb, VerbFailure, type VerbContext } from "@dev-hub/core";
import { z } from "zod";
import {
  pathInfo as infoOf,
  PathError,
  PREVIEW_MAX,
  projectFile,
  readText,
  reveal as revealPath,
} from "../paths.ts";
import type { ProjectRow } from "../project.ts";

export const expected = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (e) {
    if (e instanceof PathError) throw new VerbFailure(e.message);
    throw e;
  }
};

export const folderOf = (id: string, { db }: VerbContext) => {
  const row = db.prepare("SELECT path FROM projects_folders WHERE id = ?").get(id) as
    | Pick<ProjectRow, "path">
    | undefined;
  if (!row) throw new VerbFailure(`there is no project with id "${id}"`);
  return row.path;
};

const info = z.object({
  path: z.string().describe("The absolute path, ~ expanded."),
  exists: z.boolean().describe("Whether something is at the path now."),
  kind: z
    .enum(["file", "dir", "other"])
    .nullable()
    .describe("What it is; null when it doesn't exist."),
  size: z.number().nullable().describe("A file's size in bytes; null otherwise."),
});

const absolute = z
  .string()
  .min(1)
  .describe("An absolute path on this machine; a leading ~ means the home folder.");

export const pathInfo = defineVerb({
  name: "projects.pathInfo",
  scope: "beyond",
  risk: "read",
  agents: false,
  description:
    "Says whether a path on this machine exists and whether it is a file or a folder, for a " +
    "path mention's card. Reads no content. The user's alone.",
  input: z.object({ path: absolute }),
  output: info,
  run: ({ path }) => expected(() => infoOf(path)),
});

export const reveal = defineVerb({
  name: "projects.reveal",
  scope: "beyond",
  risk: "write",
  agents: false,
  description:
    "Reveals an existing file or folder in the native file browser, selected: Finder on macOS, " +
    "Explorer on Windows, the freedesktop file manager on Linux (else its folder through " +
    "xdg-open). It only reveals: it never opens, " +
    "runs or reads the file. Refuses a path that doesn't exist. The user's alone.",
  input: z.object({ path: absolute }),
  output: info,
  run: ({ path }) => expected(() => revealPath(path)),
});

export const readFile = defineVerb({
  name: "projects.readFile",
  scope: { project: "id" },
  risk: "read",
  agents: false,
  description:
    "Reads a file inside a project's folder for a read-only preview: at most " +
    `${PREVIEW_MAX / 1024} KB of text, or that it is binary. Refuses a path outside the project ` +
    "(.., an absolute path, a symlink leading out). The user's alone.",
  input: z.object({
    id: z.string().describe("The project's id (from projects.list)."),
    path: z.string().min(1).describe("The file's path relative to the project folder."),
  }),
  output: z.object({
    path: z.string().describe("The path as given, relative to the project."),
    absolute: z.string().describe("The file's real absolute path on this machine."),
    size: z.number().describe("Its size in bytes."),
    text: z.string().describe("Its text (cut at the limit); empty for a binary file."),
    truncated: z.boolean().describe("True when the file is longer than the text returned."),
    binary: z.boolean().describe("True for a file with no text to show (a NUL byte early on)."),
  }),
  run: ({ id, path }, ctx) =>
    expected(async () => {
      const real = await projectFile(folderOf(id, ctx), path);
      return { path, absolute: real, ...(await readText(real)) };
    }),
});
