import { homedir } from "node:os";
import nodePath from "node:path";
import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { browseFolders, FOLDER_LIMIT, FolderError, nodeFs } from "../folders.ts";

// Who may call it (LOCAL-66): agents may (no `agents: false`), but scope
// "beyond" keeps it out of every dev-hub session's own tools, the lead's and
// the roles' included, since they are kept to projects. What reaches it is
// the user's own `devhub mcp` and the `devhub` CLI from a session's shell,
// where Claude Code's permission prompt is the limit (D17). It reads folder
// names only, never file contents, and those callers can already list
// folders with their own tools, so `agents: false` would guard nothing.
/** Home folders macOS guards with a permission prompt (TCC); listed, but not looked into. */
const macProtected = (home: string) =>
  new Set(["Desktop", "Documents", "Downloads"].map((name) => nodePath.join(home, name)));

export const browse = defineVerb({
  name: "projects.browse",
  scope: "beyond",
  risk: "read",
  description:
    "Lists the subfolders of a folder on this machine, to find a folder to add with " +
    "projects.add. Starts at the user's home folder; give `path` to look elsewhere. Returns " +
    "the folder, its parent, and each subfolder with whether it is a git repo or already a " +
    'project. On Windows, path "" lists the drives. A folder dev-hub may not read comes back ' +
    "empty with `unreadable` set. On macOS, Desktop, Documents and Downloads are never marked " +
    "as git repos (looking inside could raise a permission prompt). Reads folder names only; changes nothing.",
  input: z.object({
    path: z
      .string()
      .optional()
      .describe(
        "Absolute path of the folder to list; a leading ~ means the home folder. Omit for the " +
          'home folder. On Windows, "" lists the drives.',
      ),
    showHidden: z
      .boolean()
      .optional()
      .describe(
        "Also list hidden folders: names starting with a dot, and on Windows also $… (a folder " +
          "hidden only by its Windows attribute, such as AppData, always shows).",
      ),
  }),
  output: z.object({
    path: z.string().describe('The folder listed, absolute; "" for the list of drives (Windows).'),
    parent: z
      .string()
      .nullable()
      .describe('The folder above it, "" for the drives (Windows), or null at the top.'),
    crumbs: z
      .array(z.object({ name: z.string(), path: z.string() }))
      .describe("The folders from the top down to this one (it last), for a breadcrumb."),
    folders: z
      .array(
        z.object({
          name: z.string().describe("The folder's name (a drive's letter and colon, e.g. C:)."),
          path: z.string().describe("Its absolute path."),
          hidden: z.boolean().describe("A hidden folder (listed only with showHidden)."),
          git: z.boolean().describe("It has a .git: a git repo or worktree."),
          project: z.boolean().describe("It is already a project in dev-hub."),
        }),
      )
      .describe("The subfolders, by name."),
    truncated: z
      .boolean()
      .describe(`True when it has over ${FOLDER_LIMIT} subfolders and only that many are listed.`),
    unreadable: z
      .string()
      .optional()
      .describe("Set when dev-hub may not read the folder (no permission); folders is then empty."),
  }),
  run: async ({ path, showHidden }, { db }) => {
    const rows = db.prepare("SELECT path FROM projects_folders").all() as { path: string }[];
    const home = homedir();
    try {
      return await browseFolders(path, {
        path: nodePath,
        fs: nodeFs,
        home,
        projects: new Set(rows.map((r) => r.path)),
        showHidden,
        noPeek: process.platform === "darwin" ? macProtected(home) : undefined,
      });
    } catch (e) {
      if (e instanceof FolderError) throw new VerbFailure(e.message);
      throw e;
    }
  },
});
