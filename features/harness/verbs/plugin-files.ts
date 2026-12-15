import { access } from "node:fs/promises";
import { join } from "node:path";
import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { harnessFile, pluginFiles } from "../files.ts";
import { pluginDir, livePlaces, type HarnessPlaces } from "../places.ts";

export const pluginFilesVerb = (places: () => HarnessPlaces) =>
  defineVerb({
    name: "harness.pluginFiles",
    scope: "free",
    risk: "read",
    description:
      "Lists the skills and agents of the plugin folders dev-hub loads into every session " +
      "(library.plugins: dev-hub's library), as harness.list lists them with scope library: " +
      "name (<plugin>:<name>), description, path and problems. Empty when the library is " +
      "off; `plugin` names one folder to list instead. Reads Claude's files only; changes " +
      "nothing.",
    input: z.object({
      plugin: pluginDir
        .optional()
        .describe(
          "List this plugin folder (it must hold .claude-plugin/plugin.json) instead of " +
            "asking library.plugins; the library passes its own.",
        ),
    }),
    output: z.object({
      files: z.array(harnessFile).describe("Skills first, then agents; by plugin, then name."),
      plugins: z
        .array(pluginDir)
        .describe("The plugin folders read; empty when the library is off."),
    }),
    run: async (input, ctx) => {
      const given = input.plugin;
      if (!given) {
        const plugins = [...((await livePlaces(ctx, places())).plugins ?? [])];
        return { files: await pluginFiles(plugins), plugins };
      }
      // This lists descriptions wherever the folder is: only plugin folders, and for an agent
      // only the ones dev-hub loads.
      const manifest = join(given.path, ".claude-plugin", "plugin.json");
      if (
        !(await access(manifest).then(
          () => true,
          () => false,
        ))
      ) {
        throw new VerbFailure(`${given.path} is not a plugin folder`);
      }
      if (ctx.caller === "agent") {
        const loaded = (await livePlaces(ctx, places())).plugins ?? [];
        if (!loaded.some((p) => p.path === given.path && p.name === given.name)) {
          throw new VerbFailure(`${given.path} is not a plugin folder dev-hub loads`);
        }
      }
      return { files: await pluginFiles([given]), plugins: [given] };
    },
  });
