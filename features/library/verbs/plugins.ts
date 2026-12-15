import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { commonPlugin, personalLibrary, type LibraryDirs } from "../personal.ts";

const plugin = z.object({
  name: z.string().describe("The plugin's name; its skills and agents read `<name>:<item>`."),
  path: z.string().describe("Absolute path of the plugin folder."),
  place: z
    .enum(["library", "personal"])
    .describe(
      "library (the common library, every session) or personal (the project's personal " +
        "library, that project's sessions only).",
    ),
});

export const pluginsVerb = (dirs: LibraryDirs) =>
  defineVerb({
    name: "library.plugins",
    scope: { project: "projectId" },
    risk: "read",
    description:
      "The plugin folders dev-hub loads into a session it starts: the common library (every " +
      "session) and, given a project, that project's personal library (only its sessions), " +
      "created as an empty plugin the first time it is asked for. A library whose " +
      ".claude-plugin/plugin.json is missing or broken is left out (library.info and " +
      "library.personal say why). Sessions pass them to Claude Code as local plugins, the " +
      "common one first; the harness lists their skills and agents with scope library and " +
      "personal. Changes nothing else.",
    input: z.object({
      projectId: z
        .string()
        .min(1)
        .optional()
        .describe("The project a session runs in (an id from projects.list); leave out for none."),
    }),
    output: z.object({
      plugins: z.array(plugin).describe("The folders to load, each with its plugin name."),
    }),
    run: async ({ projectId }, ctx) => {
      const common = await commonPlugin(dirs);
      const personal = projectId ? (await personalLibrary(ctx, dirs, projectId)).plugin : null;
      return { plugins: [common, personal].filter((p) => p !== null) };
    },
  });
