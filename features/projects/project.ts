// A project is a local folder dev-hub keeps in its list (P1): nothing is
// written into the folder itself. Stored in `projects_folders`.

import { z } from "zod";
import type { EditorSetting } from "./editor.ts";

export const projectSchema = z.object({
  id: z.string().describe("The project's id; pass it to other projects verbs."),
  name: z.string().describe("Display name; the folder's basename when added."),
  path: z.string().describe("Absolute path of the project's folder on this machine."),
  addedAt: z.string().describe("When the project was added, as an ISO 8601 timestamp."),
  hidden: z
    .boolean()
    .describe(
      "True for a folder dev-hub keeps for itself: lists leave it out unless " +
        "asked to include hidden projects.",
    ),
});

export type Project = z.infer<typeof projectSchema>;

/** The events this feature emits; each carries the changed item (D13). */
export type ProjectsEvent =
  | { type: "projects.added"; project: Project }
  | { type: "projects.updated"; project: Project }
  | { type: "projects.removed"; id: string }
  | ({ type: "projects.editor" } & EditorSetting);

export const migrations = [
  {
    id: "001-create-folders",
    sql: `CREATE TABLE projects_folders (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      path TEXT NOT NULL UNIQUE,
      added_at TEXT NOT NULL
    )`,
  },
  {
    id: "002-add-hidden",
    sql: "ALTER TABLE projects_folders ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0",
  },
  {
    // One row: where files open, and the editor's command (a JSON list; docs/specs/file-view.md).
    id: "003-create-settings",
    sql: `CREATE TABLE projects_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      opens TEXT NOT NULL DEFAULT 'here',
      editor TEXT
    )`,
  },
  {
    // The editor command's pin: the files it names inside dev-hub's home, where agents may
    // write drafts (T-85); null when it names none there.
    id: "004-add-editor-pin",
    sql: "ALTER TABLE projects_settings ADD COLUMN editor_pin TEXT",
  },
];

export type ProjectRow = {
  id: string;
  name: string;
  path: string;
  added_at: string;
  hidden: number;
};

export const fromRow = (row: ProjectRow): Project => ({
  id: row.id,
  name: row.name,
  path: row.path,
  addedAt: row.added_at,
  hidden: row.hidden === 1,
});
