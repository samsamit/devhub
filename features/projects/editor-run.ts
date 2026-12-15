// The person's editor on this machine (docs/specs/file-view.md 3): the setting in
// `projects_settings`, else $VISUAL or $EDITOR; looking its program up; and starting it through
// core's launchProgram. What it names is kept outside every project, where an agent can write,
// when it is set and again each time it runs. Its files inside dev-hub's home (the scripts folder,
// where agents may write drafts: T-85) are pinned besides, so a click never runs a changed one.

import {
  CommandError,
  commandFiles,
  devHubHome,
  launchProgram,
  projectOf,
  resolveCommand,
} from "@dev-hub/core";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { DatabaseSync } from "node:sqlite";
import {
  commandProblem,
  editorName,
  environmentCommand,
  fillArgs,
  PRESETS,
  programProblem,
  type EditorPreset,
  type EditorSetting,
  type Opens,
} from "./editor.ts";
import { PathError, system } from "./paths.ts";

/** A pinned file: its real path and SHA-256. */
type PinnedFile = { path: string; sha: string };
type Stored = { opens: Opens; command: string[] | null; pin: PinnedFile[] };

export function storedEditor(db: DatabaseSync): Stored {
  const row = db
    .prepare("SELECT opens, editor, editor_pin FROM projects_settings WHERE id = 1")
    .get() as { opens: Opens; editor: string | null; editor_pin: string | null } | undefined;
  return {
    opens: row?.opens ?? "here",
    command: row?.editor ? (JSON.parse(row.editor) as string[]) : null,
    pin: row?.editor_pin ? (JSON.parse(row.editor_pin) as PinnedFile[]) : [],
  };
}

export function storeEditor(db: DatabaseSync, next: Stored): void {
  db.prepare(
    `INSERT INTO projects_settings (id, opens, editor, editor_pin) VALUES (1, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET opens = excluded.opens, editor = excluded.editor,
       editor_pin = excluded.editor_pin`,
  ).run(
    next.opens,
    next.command ? JSON.stringify(next.command) : null,
    next.pin.length > 0 ? JSON.stringify(next.pin) : null,
  );
}

/** The files of `files` inside dev-hub's home, each with its hash: what the editor's pin holds. */
async function homeFiles(files: readonly string[]): Promise<PinnedFile[]> {
  const home = [devHubHome()];
  const pinned: PinnedFile[] = [];
  for (const path of files) {
    if (!(await projectOf(path, home))) continue;
    const sha = createHash("sha256")
      .update(await readFile(path).catch(() => Buffer.from("")))
      .digest("hex");
    pinned.push({ path, sha });
  }
  return pinned;
}

/** The paths that differ between a pin and the files as they are now. */
const differing = (was: readonly PinnedFile[], now: readonly PinnedFile[]) => {
  const key = (f: PinnedFile) => `${f.path}\0${f.sha}`;
  const a = new Set(was.map(key));
  const b = new Set(now.map(key));
  return [
    ...new Set([
      ...was.filter((f) => !b.has(key(f))).map((f) => f.path),
      ...now.filter((f) => !a.has(key(f))).map((f) => f.path),
    ]),
  ];
};

const windows = () => system.platform === "win32";

/** $VISUAL, else $EDITOR, when it opens a window of its own. */
function fromEnvironment(): string[] | null {
  const value = system.env.VISUAL?.trim() || system.env.EDITOR?.trim();
  if (!value) return null;
  const command = environmentCommand(value);
  return programProblem(command as [string], windows()) ? null : command;
}

/** The setting as it applies: with no command of its own, the environment's. */
export function effectiveEditor(stored: Stored): EditorSetting {
  const command = stored.command ?? fromEnvironment();
  return {
    opens: stored.opens,
    command,
    editor: command && editorName(command[0]!),
    source: stored.command ? "setting" : command ? "environment" : null,
  };
}

/** Every project's folder, hidden ones too. */
export const projectFolders = (db: DatabaseSync) =>
  (db.prepare("SELECT path FROM projects_folders").all() as { path: string }[]).map((r) => r.path);

/** CommandErrors as this feature's expected failures. */
async function asPathError<T>(what: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof CommandError) throw new PathError(`${what}${error.message}`);
    throw error;
  }
}

/** Its program as an absolute file, once nothing it names lies in a project. */
const located = (db: DatabaseSync, command: readonly string[]) =>
  asPathError("the editor's command: ", async () => {
    const [program, ...args] = command;
    const folders = projectFolders(db);
    const file = await resolveCommand(program!, { notUnder: folders });
    const files = await commandFiles(file, args, folders, system.home);
    return { file, args, folders, files };
  });

/**
 * A command the person gives, checked, its program as an absolute path, and the pin of its files
 * in dev-hub's home: what is stored. Setting the same command again is how the person confirms a
 * changed file.
 */
export async function checkedCommand(
  db: DatabaseSync,
  command: string[],
): Promise<{ command: string[]; pin: PinnedFile[] }> {
  const why = commandProblem(command) ?? programProblem(command as [string], windows());
  if (why) throw new PathError(why);
  const { file, args, files } = await located(db, command);
  return { command: [file, ...args], pin: await homeFiles(files) };
}

/** Why the person's own editor command won't start now: a pinned file changed. Null when it will. */
async function pinProblem(
  db: DatabaseSync,
  stored: Stored,
): Promise<{ problem: string | null; folders: string[]; file: string; args: string[] } | null> {
  if (!stored.command) return null;
  const { file, args, folders, files } = await located(db, stored.command);
  const changed = differing(stored.pin, await homeFiles(files));
  return {
    problem:
      changed.length > 0
        ? `${changed.join(", ")} changed since you set it: read it, then set the editor command ` +
          "again (Settings → Files) or re-pin it (Settings → Scripts)"
        : null,
    folders,
    file,
    args,
  };
}

/** Why the editor command can't run now (a pinned file changed, or it leads into a project); null when it can. */
export async function editorChanged(db: DatabaseSync): Promise<string | null> {
  try {
    return (await pinProblem(db, storedEditor(db)))?.problem ?? null;
  } catch (error) {
    if (error instanceof PathError) return error.message;
    throw error;
  }
}

/** The known editors, each with its command when its program is on this machine. */
export async function editorPresets(db: DatabaseSync): Promise<EditorPreset[]> {
  const notUnder = projectFolders(db);
  const find = async (...programs: (string | undefined)[]) => {
    for (const program of programs) {
      const found = program && (await resolveCommand(program, { notUnder }).catch(() => null));
      if (found) return found;
    }
    return null;
  };
  return Promise.all(
    PRESETS.map(async ({ id, name, args, mac }) => {
      const program = await find(id, system.platform === "darwin" ? mac : undefined);
      return { id, name, command: program ? [program, ...args] : null };
    }),
  );
}

/** Opens `path` (a file or the project's folder) in the editor; answers with the editor's name. */
export async function openEditor(
  db: DatabaseSync,
  target: { path: string; project: string; line?: number },
): Promise<string> {
  const stored = storedEditor(db);
  const { command, editor } = effectiveEditor(stored);
  if (!command || !editor) {
    throw new PathError("no editor is set: choose one in Settings → Files");
  }
  const own = await pinProblem(db, stored);
  if (own?.problem) throw new PathError(`the editor's command: ${own.problem}`);
  const { file, args, folders } = own ?? (await located(db, command));
  await asPathError(`${editor} `, () =>
    launchProgram({
      command: file,
      args: fillArgs(args, target),
      cwd: system.home,
      notUnder: folders,
    }),
  );
  return editor;
}
