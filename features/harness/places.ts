// Where Claude Code keeps a project's harness (P1): the user's Claude folder,
// the project's folder, the managed policy's folder and the plugin folders
// dev-hub loads into its sessions (the library). Nothing here reads a file;
// `files.ts` and `settings.ts` read from these places.

import { homedir } from "node:os";
import { join } from "node:path";
import type { VerbContext } from "@dev-hub/core";
import { z } from "zod";

/**
 * A plugin folder dev-hub loads into its sessions, the name its items are
 * namespaced by, and which library it is: the common one (every session, the
 * default) or a project's personal one (that project's sessions only).
 */
export type PluginDir = { name: string; path: string; place?: "library" | "personal" };

export const pluginDir = z.object({
  name: z.string().describe("The plugin's name; its skills and agents are named <name>:<item>."),
  path: z.string().describe("Absolute path of the plugin folder."),
  place: z
    .enum(["library", "personal"])
    .optional()
    .describe(
      "library (dev-hub's common library, every session; the default) or personal (the " +
        "project's personal library, that project's sessions only).",
    ),
});

/** The Claude folders the harness is read from; tests point them at temp folders. */
export type HarnessPlaces = {
  /** The user's Claude folder: `CLAUDE_CONFIG_DIR`, else `~/.claude`. */
  claudeHome: string;
  /** The managed policy's folder on this platform. */
  managedDir: string;
  /** The plugin folders dev-hub's sessions load (library.plugins); none when unset. */
  plugins?: readonly PluginDir[];
};

/** The verb that names the plugin folders; looked up by name, absent when the library is off. */
export const PLUGINS_VERB = "library.plugins";

/**
 * `places` with the plugin folders dev-hub loads, asked of library.plugins
 * when it is registered: the common library and, given a project, its
 * personal library.
 */
export async function withPlugins(
  ctx: VerbContext,
  places: HarnessPlaces,
  projectId?: string,
): Promise<HarnessPlaces> {
  if (!ctx.call || !ctx.verb?.(PLUGINS_VERB)) return places;
  const { plugins } = (await ctx.call(PLUGINS_VERB, projectId ? { projectId } : {})) as {
    plugins: PluginDir[];
  };
  return { ...places, plugins };
}

/**
 * The verb that lists the Claude providers (it reads none anew unless asked,
 * so it costs no `claude` start); absent when the sessions feature is off.
 */
export const PROVIDERS_VERB = "sessions.providers";

/**
 * `places` as a session started now would load them: the plugin folders
 * (`withPlugins`) and, while the default provider has a config folder of its
 * own (docs/specs/providers.md), that folder as the user's Claude folder.
 * Unchanged when the sessions feature is off or can't answer.
 */
export async function livePlaces(
  ctx: VerbContext,
  places: HarnessPlaces,
  projectId?: string,
): Promise<HarnessPlaces> {
  const loaded = await withPlugins(ctx, places, projectId);
  if (!ctx.call || !ctx.verb?.(PROVIDERS_VERB)) return loaded;
  try {
    const { providers } = (await ctx.call(PROVIDERS_VERB, {})) as {
      providers: { directory: string | null; default: boolean }[];
    };
    const directory = providers.find((p) => p.default)?.directory;
    return directory ? { ...loaded, claudeHome: directory } : loaded;
  } catch {
    return loaded;
  }
}

/** The plugin folder of one library (common or personal) among `places`, if it is loaded. */
export const pluginAt = (places: HarnessPlaces, place: "library" | "personal") =>
  places.plugins?.find((p) => (p.place ?? "library") === place);

export function defaultPlaces(): HarnessPlaces {
  return {
    claudeHome: process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"),
    managedDir: managedFolder(process.platform),
  };
}

export function managedFolder(platform: NodeJS.Platform): string {
  if (platform === "darwin") return "/Library/Application Support/ClaudeCode";
  if (platform === "win32") return "C:\\Program Files\\ClaudeCode";
  return "/etc/claude-code";
}

/**
 * Where a file comes from: user (the user's Claude folder), project (the
 * project's committed files), local (the project's uncommitted, personal
 * files), parent (a CLAUDE.md in a folder above the project), managed (the
 * organization's policy), library (dev-hub's common library plugin, every
 * session) or personal (the project's personal library plugin, its sessions).
 */
export const Scope = z
  .enum(["managed", "user", "parent", "project", "local", "library", "personal"])
  .describe(
    "Where the file comes from: managed (the organization's policy folder), user (the user's " +
      "~/.claude), parent (a folder above the project), project (the project's committed " +
      "files), local (the project's personal, usually git-ignored files) or library " +
      "(dev-hub's common library plugin, loaded into every session dev-hub starts) or personal " +
      "(the project's personal library plugin in dev-hub, loaded only into this project's " +
      "sessions, never in its repo); library and personal items are named <plugin>:<name>.",
  );
export type Scope = z.infer<typeof Scope>;
