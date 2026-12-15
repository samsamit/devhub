import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { personalLibrary, type LibraryDirs } from "../personal.ts";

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

type Listed = z.infer<typeof item> & { kind: string; scope: string };

export const personalVerb = (dirs: LibraryDirs) =>
  defineVerb({
    name: "library.personal",
    scope: { project: "projectId" },
    risk: "read",
    description:
      "Describes a project's personal library: a plugin folder under " +
      "$DEV_HUB_HOME/project-libraries that only that project's sessions load, for skills and " +
      "agents meant for this project alone and kept out of its repo (the common library, " +
      "library.info, is for every project). Gives its folder, plugin name (its items are " +
      "named <plugin>:<name>, `personal` in a new one), what keeps it from loading, and its " +
      "skills and agents. Created as an empty plugin the first time it is asked for; " +
      "removing the project from dev-hub leaves it, and adding the same folder again finds it. " +
      "Create or edit items with harness.create (scope personal) and harness.write; copy or " +
      "move them with library.copy and library.move.",
    input: z.object({
      projectId: z.string().min(1).describe("The project (an id from projects.list)."),
    }),
    output: z.object({
      folder: z.string().describe("Absolute path of the personal library's plugin folder."),
      name: z.string().describe("The plugin's name, from its plugin.json."),
      problems: z
        .array(z.string())
        .describe("What keeps sessions from loading it; empty when nothing does."),
      skills: z.array(item).describe("Its skills (skills/<name>/SKILL.md), by name."),
      agents: z.array(item).describe("Its agents (agents/<name>.md), by name."),
    }),
    run: async ({ projectId }, ctx) => {
      const { folder, name, problems, plugin } = await personalLibrary(ctx, dirs, projectId);
      if (!ctx.call) throw new Error("library.personal needs ctx.call to reach harness.list");
      // The harness lists it only while sessions load it.
      const { files } = plugin
        ? ((await ctx.call("harness.list", { projectId })) as { files: Listed[] })
        : { files: [] as Listed[] };
      const of = (kind: string) =>
        files
          .filter((f) => f.scope === "personal" && f.kind === kind)
          .map(({ name, description, path, problems }) => ({ name, description, path, problems }));
      return { folder, name, problems, skills: of("skill"), agents: of("agent") };
    },
  });
