// Where files open, and the person's external editor (docs/specs/file-view.md 3, 4). Agents may
// read the setting and propose a change (ADR 0016); setting it and opening anything are the
// person's alone, since the command runs on their machine.

import { commandLineText, defineVerb, fingerprintCommand, projectOf } from "@dev-hub/core";
import { realpath } from "node:fs/promises";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  checkedCommand,
  editorChanged,
  editorPresets,
  effectiveEditor,
  openEditor,
  projectFolders,
  storedEditor,
  storeEditor,
} from "../editor-run.ts";
import { isKnownEditor, OPENS, type EditorSetting, type Opens } from "../editor.ts";
import { PathError, pathInfo, projectFile } from "../paths.ts";
import type { ProjectsEvent } from "../project.ts";
import { expected, folderOf } from "./paths.ts";

const Setting = z.object({
  opens: z
    .enum(OPENS)
    .describe("What a click on a file does: here shows it in dev-hub, editor opens the editor."),
  command: z
    .array(z.string())
    .nullable()
    .describe("The editor's command, the program first; null when there is none."),
  editor: z.string().nullable().describe("The editor's name, e.g. VS Code; null without one."),
  source: z
    .enum(["setting", "environment"])
    .nullable()
    .describe("Set here, or taken from $VISUAL or $EDITOR; null without a command."),
});

const changed = z
  .string()
  .nullable()
  .describe(
    "Why the command set here won't start now: a file it names inside dev-hub's home (its " +
      "scripts folder) changed since the user set it, or it leads into a project; null when it will.",
  );

export const editor = defineVerb({
  name: "projects.editor",
  scope: "free",
  risk: "read",
  description:
    "Where files open when the user clicks one (in dev-hub or in their external editor) and the " +
    "editor's command: theirs, else $VISUAL or $EDITOR when it opens without a terminal. Also " +
    "the editors dev-hub knows, each with its command when it is installed. Only the user sets " +
    "it (projects.setEditor); an agent may propose a change with settings.propose.",
  input: z.object({}),
  output: Setting.extend({
    changed,
    presets: z
      .array(
        z.object({
          id: z.string(),
          name: z.string(),
          command: z.array(z.string()).nullable().describe("null when it isn't found."),
        }),
      )
      .describe("Known editors, ready to set as the command."),
  }),
  run: async (_input, { db }) => ({
    ...effectiveEditor(storedEditor(db)),
    changed: await editorChanged(db),
    presets: await editorPresets(db),
  }),
});

const OPENS_TEXT = { here: "In dev-hub", editor: "In the external editor" } as const;

/** What an approval doesn't cover, for the card. */
const NOT_PINNED =
  "It runs each time you open a file in the editor. Each time, dev-hub checks that the program " +
  "and the files its arguments name are outside your projects. It doesn't pin their contents, " +
  "so editor updates keep working, and doesn't read text a program would run from an argument.";
const NOT_KNOWN =
  " dev-hub doesn't know this program: if it runs files instead of editing them, opening a file " +
  "an agent wrote runs that file.";

/** What a call would store, checked; the same for a proposal's card and the call itself. */
async function nextEditor(
  db: DatabaseSync,
  input: { opens?: Opens; command?: string[] | null },
): Promise<{ stored: ReturnType<typeof storedEditor>; setting: EditorSetting }> {
  const given = input.command && (await checkedCommand(db, input.command));
  // Read after the wait, so of two saves at once each keeps the other's part.
  const was = storedEditor(db);
  const stored =
    given === undefined
      ? { ...was, opens: input.opens ?? was.opens }
      : {
          opens: input.opens ?? was.opens,
          command: given?.command ?? null,
          pin: given?.pin ?? [],
        };
  const setting = effectiveEditor(stored);
  if (stored.opens === "editor" && !setting.command) {
    throw new PathError("files can't open in an editor without a command: give one too");
  }
  return { stored, setting };
}

/** The command that runs, for the card: where it comes from when the person didn't set it. */
const commandText = ({ command, source }: EditorSetting) =>
  command &&
  commandLineText(command[0]!, command.slice(1)) +
    (source === "environment" ? " (from $VISUAL or $EDITOR)" : "");

export const setEditor = defineVerb({
  name: "projects.setEditor",
  scope: "free",
  risk: "write",
  // It names a program dev-hub runs on the person's machine: theirs alone.
  agents: false,
  description:
    "The user's alone: sets where files open (here or editor) and the external editor's " +
    "command, or one of them; what is left out stays. The command is a list, the program " +
    "first (an absolute path, or a name found on PATH), then each argument, never run " +
    "through a shell: {path} is the file, {line} the line and {project} the project's folder, " +
    "e.g. code, -g, {path}:{line}. Nothing it names may be inside a project. A wrapper script " +
    "of the user's goes in dev-hub's scripts folder ($DEV_HUB_HOME/scripts, scripts.list); " +
    "files there are pinned, and the same command again confirms one that changed. null goes " +
    "back to $VISUAL or $EDITOR. Emits projects.editor. Returns the setting.",
  input: z.object({
    opens: z
      .enum(OPENS)
      .optional()
      .describe("What a click on a file does: here (dev-hub) or editor."),
    command: z
      .array(z.string())
      .nullable()
      .optional()
      .describe("The command, the program first; null to use $VISUAL or $EDITOR."),
  }),
  output: Setting,
  proposable: {
    setting: () => "projects.editor",
    describe: (input, { db }) =>
      expected(async () => {
        const now = effectiveEditor(storedEditor(db));
        const { setting: next } = await nextEditor(db, input);
        const proposed = commandText(next);
        const program = next.source === "setting" && input.command ? next.command : null;
        return {
          title: "Opening files",
          fields: [
            {
              label: "Files open",
              current: OPENS_TEXT[now.opens],
              proposed: OPENS_TEXT[next.opens],
            },
            // Shown unchanged too: it is what a click would start.
            {
              label: "Editor command",
              current: commandText(now),
              proposed,
              kind: "command" as const,
              widens: proposed !== null && proposed !== commandText(now),
              ...(program
                ? {
                    pin: await fingerprintCommand(program[0]!, program.slice(1)),
                    note: NOT_PINNED + (isKnownEditor(program[0]!) ? "" : NOT_KNOWN),
                  }
                : {}),
            },
          ],
        };
      }),
  },
  run: (input, { db, emit }) =>
    expected(async () => {
      const { stored, setting } = await nextEditor(db, input);
      storeEditor(db, stored);
      emit({ type: "projects.editor", ...setting } satisfies ProjectsEvent);
      return setting;
    }),
});

export const openPath = defineVerb({
  name: "projects.openPath",
  scope: "beyond",
  risk: "write",
  agents: false,
  description:
    "Opens a file outside every project (e.g. a script in dev-hub's scripts folder) in the " +
    "user's editor (projects.editor); a file in a project opens with projects.openInEditor. " +
    "Fails when it isn't a file, no editor is set or it stops with an error at once. The user's alone.",
  input: z.object({
    path: z.string().min(1).describe("The file's absolute path; a leading ~ is the home folder."),
  }),
  output: z.object({ editor: z.string().describe("The editor it opened in.") }),
  run: ({ path }, { db }) =>
    expected(async () => {
      const info = await pathInfo(path);
      if (info.kind !== "file") throw new PathError(`${info.path} isn't a file`);
      const real = await realpath(info.path);
      const inProject = await projectOf(real, projectFolders(db));
      if (inProject) {
        throw new PathError(`${real} is inside the project ${inProject}: open it from the project`);
      }
      return { editor: await openEditor(db, { path: real, project: dirname(real) }) };
    }),
});

export const openInEditor = defineVerb({
  name: "projects.openInEditor",
  scope: { project: "id" },
  risk: "write",
  agents: false,
  description:
    "Opens a file inside a project's folder in the user's editor (projects.editor), at a line " +
    "when given; without a path, the project's folder. Refuses a path outside the project, and " +
    "fails when no editor is set or it stops with an error at once. The user's alone.",
  input: z.object({
    id: z.string().describe("The project's id (from projects.list)."),
    path: z
      .string()
      .min(1)
      .optional()
      .describe("The file's path relative to the project folder; left out, the folder itself."),
    line: z.number().int().min(1).optional().describe("The line to open at."),
  }),
  output: z.object({ editor: z.string().describe("The editor it opened in.") }),
  run: ({ id, path, line }, ctx) =>
    expected(async () => {
      const project = folderOf(id, ctx);
      const real = await projectFile(project, path ?? ".");
      return {
        editor: await openEditor(ctx.db, {
          path: real,
          project,
          ...(path !== undefined && line !== undefined ? { line } : {}),
        }),
      };
    }),
});
