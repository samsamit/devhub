// dev-hub's library (board layer 4): one plain Claude Code plugin folder (P1),
// `.claude-plugin/plugin.json` plus `skills/` and `agents/`, that every
// session dev-hub starts loads. Its files are the only copy; the harness
// feature lists and edits them like any other skill or agent.

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";

const home = () => process.env.DEV_HUB_HOME ?? join(homedir(), ".dev-hub");

/** `$DEV_HUB_HOME/library` (default `~/.dev-hub/library`). */
export const defaultLibraryDir = () => join(home(), "library");

/**
 * `$DEV_HUB_HOME/project-libraries`: one personal library per project, beside
 * the common library rather than inside it, so no plugin folder holds another.
 */
export const defaultPersonalRoot = () => join(home(), "project-libraries");

/** The plugin's name in a new personal library: its agents read `personal:<agent>`. */
export const PERSONAL_NAME = "personal";

/**
 * A project's personal library folder, keyed by the project's folder (its
 * name, readable on disk, plus a hash of its path) rather than dev-hub's id,
 * so adding the same folder again after removing it finds its library again.
 */
export function personalDir(root: string, projectPath: string): string {
  const hash = createHash("sha256").update(projectPath).digest("hex").slice(0, 10);
  const name =
    basename(projectPath)
      .replace(/[^A-Za-z0-9._-]/g, "-")
      .slice(0, 40) || "project";
  return join(root, `${name}-${hash}`);
}

/** The plugin's name in a new library: its skills read `dev-hub:<skill>`. */
export const PLUGIN_NAME = "dev-hub";

export const manifestPath = (dir: string) => join(dir, ".claude-plugin", "plugin.json");

const COMMON = {
  name: PLUGIN_NAME,
  description:
    "dev-hub's library: skills and agents offered to every session dev-hub starts, " +
    "beside each project's own.",
};

/** Creates the folder and its plugin.json when missing; an existing plugin.json is left as it is. */
export async function ensureLibrary(
  dir: string,
  manifest: { name: string; description: string } = COMMON,
): Promise<void> {
  await mkdir(join(dir, ".claude-plugin"), { recursive: true });
  try {
    await writeFile(manifestPath(dir), `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
}

/** The plugin's name as Claude Code reads it, and what is wrong with its plugin.json. */
export async function readManifest(dir: string): Promise<{ name: string; problems: string[] }> {
  const fallback = basename(dir);
  let text: string;
  try {
    text = await readFile(manifestPath(dir), "utf8");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? String(e);
    return { name: fallback, problems: [`.claude-plugin/plugin.json can't be read (${code})`] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { name: fallback, problems: [".claude-plugin/plugin.json is not valid JSON"] };
  }
  const name = (parsed as { name?: unknown } | null)?.name;
  if (typeof name !== "string" || !/^[a-z0-9-]+$/.test(name)) {
    return {
      name: fallback,
      problems: [
        ".claude-plugin/plugin.json needs a name of lowercase letters, digits and hyphens",
      ],
    };
  }
  return { name, problems: [] };
}

/** Creates a project's personal library (plugin.json named `personal`) when missing. */
export const ensurePersonal = (dir: string, projectPath: string) =>
  ensureLibrary(dir, {
    name: PERSONAL_NAME,
    description:
      `dev-hub's personal library for ${projectPath}: skills and agents loaded only into ` +
      "that project's sessions, kept out of its repo.",
  });
