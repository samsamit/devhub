import { defineVerb, VerbFailure } from "@dev-hub/core";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { NAME, README, realDir, within } from "../folder.ts";

const name = z
  .string()
  .min(1)
  .describe("The file's name in the scripts folder; left out, the folder.");

/** The real path of a file in the folder (or the folder); a VerbFailure for anything else. */
async function inFolder(file: string | undefined): Promise<string> {
  const dir = await realDir();
  if (file === undefined) return dir;
  if (!NAME.test(file) && file !== README) throw new VerbFailure(`${file} isn't in the folder`);
  const path = await realpath(join(dir, file)).catch(() => null);
  if (!path || !within(path, dir)) throw new VerbFailure(`${file} isn't in the folder`);
  return path;
}

export const openInEditor = defineVerb({
  name: "scripts.openInEditor",
  scope: "beyond",
  risk: "write",
  agents: false,
  description:
    "The user's alone: opens a file of the scripts folder in their editor (projects.openPath). " +
    "Returns the editor's name.",
  input: z.object({ name }),
  output: z.object({ editor: z.string().describe("The editor it opened in.") }),
  run: async (input, ctx) =>
    ctx.call!("projects.openPath", { path: await inFolder(input.name) }) as Promise<{
      editor: string;
    }>,
});

export const reveal = defineVerb({
  name: "scripts.reveal",
  scope: "beyond",
  risk: "write",
  agents: false,
  description:
    "The user's alone: shows a file of the scripts folder, or the folder, in the file browser " +
    "(Finder on macOS) through projects.reveal. Never opens or runs it.",
  input: z.object({ name: name.optional().describe("The file's name; left out, the folder.") }),
  output: z.object({}),
  run: async (input, ctx) => {
    await ctx.call!("projects.reveal", { path: await inFolder(input.name) });
    return {};
  },
});
