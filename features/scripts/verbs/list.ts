import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { folderFiles, scriptsDir } from "../folder.ts";
import { gather, plain, Use } from "../uses.ts";

export const list = defineVerb({
  name: "scripts.list",
  scope: { lists: "projects" },
  risk: "read",
  description:
    "dev-hub's scripts folder ($DEV_HUB_HOME/scripts), where the commands dev-hub runs for the " +
    "user live by default: its files, and every command a setting runs (workspace custom and " +
    "setup commands per project, trigger script actions, the editor command, Custom data " +
    "connectors), each with the script it runs, whether that lies in the folder and its pin " +
    "state. A file is used by the uses whose script is its path; one no use names is not used. " +
    "Write a new script for the user here, then propose the setting that names it " +
    "(settings.propose): only the user pins it. Reads only.",
  input: z.object({}),
  output: z.object({
    folder: z.string().describe("The scripts folder's path."),
    files: z
      .array(
        z.object({
          name: z.string().describe("The file's name."),
          path: z.string().describe("Its real absolute path."),
          executable: z.boolean().describe("Whether it may be run (its owner's x bit)."),
        }),
      )
      .describe("The folder's files by name, its README left out."),
    projects: z
      .array(
        z.object({
          id: z.string().describe("The project's id."),
          name: z.string().describe("Its name."),
          uses: z.array(Use).describe("The commands its settings run."),
        }),
      )
      .describe("Each project with the commands its settings run."),
    shared: z
      .array(Use)
      .describe(
        "Commands of all of dev-hub: the editor, Custom data connectors, triggers for all projects.",
      ),
  }),
  run: async (_input, ctx) => {
    const all = await gather(ctx);
    return {
      folder: scriptsDir(),
      files: await folderFiles(),
      projects: all.projects.map((p) => ({ ...p, uses: p.uses.map(plain) })),
      shared: all.shared.map(plain),
    };
  },
});
