import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { readManifest } from "../library.ts";
import type { LibraryDirs } from "../personal.ts";

const item = z.object({
  name: z.string().describe("The name Claude knows it by: <plugin>:<name>."),
  description: z
    .string()
    .nullable()
    .describe("What Claude reads to decide when to use it; null when there is none."),
  path: z.string().describe("Absolute path of its file; read or edit it with harness verbs."),
  problems: z
    .array(z.string())
    .describe("What is wrong with it as Claude Code reads it; empty when nothing is."),
});

type Listed = z.infer<typeof item> & { kind: string };

export const infoVerb = ({ common: dir }: LibraryDirs) =>
  defineVerb({
    name: "library.info",
    scope: "free",
    risk: "read",
    description:
      "Describes dev-hub's library: the plugin folder every session dev-hub starts loads, its " +
      "plugin name (its items are named <plugin>:<name>), what is wrong with its " +
      ".claude-plugin/plugin.json, and its skills and agents with their descriptions and " +
      "problems (while plugin.json has one, sessions don't load the library and it lists no " +
      "items). Create or edit items with harness.create (scope library) and harness.write. " +
      "A project's own personal library is described by library.personal. " +
      "Changes nothing.",
    input: z.object({}),
    output: z.object({
      folder: z.string().describe("Absolute path of the library's plugin folder."),
      name: z.string().describe("The plugin's name, from its plugin.json."),
      problems: z
        .array(z.string())
        .describe("What is wrong with the plugin.json; empty when nothing is."),
      skills: z.array(item).describe("Its skills (skills/<name>/SKILL.md), by name."),
      agents: z.array(item).describe("Its agents (agents/<name>.md), by name."),
    }),
    run: async (_input, ctx) => {
      const folder = dir();
      const { name, problems } = await readManifest(folder);
      if (!ctx.call) throw new Error("library.info needs ctx.call to reach harness.pluginFiles");
      // Sessions don't load a library whose plugin.json is broken, so it offers no items.
      const { files } =
        problems.length > 0
          ? { files: [] as Listed[] }
          : ((await ctx.call("harness.pluginFiles", { plugin: { name, path: folder } })) as {
              files: Listed[];
            });
      const of = (kind: string) =>
        files
          .filter((f) => f.kind === kind)
          .map((f) => ({
            name: f.name,
            description: f.description,
            path: f.path,
            problems: f.problems,
          }));
      return { folder, name, problems, skills: of("skill"), agents: of("agent") };
    },
  });
