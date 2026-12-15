import { defineVerb, VerbFailure } from "@dev-hub/core";
import { constants } from "node:fs";
import { chmod, copyFile, lstat, readFile, realpath, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { z } from "zod";
import { emitChanged } from "../events.ts";
import { ensureFolder, realDir, within } from "../folder.ts";
import { repointed, useOf } from "../uses.ts";

export const moveHere = defineVerb({
  name: "scripts.moveHere",
  scope: "beyond",
  risk: "write",
  // It points a setting at a file and pins it: the user's alone.
  agents: false,
  description:
    "The user's alone: copies the script a command runs from outside into the scripts folder " +
    "(by its name, its mode kept), points the setting at the copy and pins it, in one step. " +
    "The old file stays. Files it reads beside itself are not copied. A trigger that was on " +
    "pauses until the user switches it on again. Refuses when a different file of that name " +
    "is already in the folder, or something other than a plain file is there. Emits scripts.changed and the setting's own event.",
  input: z.object({ id: z.string().min(1).describe("The use's id, from scripts.list.") }),
  output: z.object({ path: z.string().describe("The copy the setting now names.") }),
  run: async (input, ctx) => {
    const use = await useOf(ctx, input.id);
    if (!use.script || !use.movable) {
      throw new VerbFailure(
        use.inFolder
          ? "its script is in the scripts folder already"
          : "only a script in your home folder moves here",
      );
    }
    await ensureFolder();
    const dir = await realDir();
    const to = join(dir, basename(use.script));
    const source = await readFile(use.script);
    // Agents write in the folder: a link (or anything but a plain file) there is never followed.
    const found = await lstat(to).catch(() => null);
    if (found && !found.isFile()) {
      throw new VerbFailure(`${basename(to)} in the scripts folder isn't a plain file`);
    }
    if (found && !(await readFile(to)).equals(source)) {
      throw new VerbFailure(`a different ${basename(to)} is already in the scripts folder`);
    }
    if (!found) await copyFile(use.script, to, constants.COPYFILE_EXCL);
    if (!within(await realpath(to), dir)) throw new VerbFailure("the copy left the scripts folder");
    // The copy runs as the original did: its mode, the executable bit included.
    await chmod(to, (await stat(use.script)).mode & 0o777);
    const next = await repointed(use.command, use.args, use.script, to);
    await use.repoint(next.command, next.args);
    // What the setting pinned must be the person's file: one swapped in meanwhile is undone.
    const copied = await readFile(to).catch(() => null);
    if (!copied?.equals(source) || (await lstat(to)).isSymbolicLink()) {
      await use.repoint(use.command, use.args);
      throw new VerbFailure(`${basename(to)} changed while it was moved; the setting is as it was`);
    }
    emitChanged(ctx);
    return { path: to };
  },
});
