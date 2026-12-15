import { defineVerb, VerbFailure } from "@dev-hub/core";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { ensureFolder, README, scriptsDir, TEMPLATES } from "../folder.ts";
import { KIND_INFO, KINDS, NAME } from "../kinds.ts";
import { emitChanged } from "../events.ts";

export const create = defineVerb({
  name: "scripts.create",
  scope: "free",
  risk: "write",
  description:
    "Writes a starting file of a kind into the scripts folder: workspace (an adapter answering " +
    "create, status and remove, with T-84's force mode), trigger (a script reading the trigger's " +
    "JSON on standard input) or editor (a wrapper taking {path} {line}). Its text is fixed; " +
    "edit the file afterwards. Written not executable: making it executable, setting it and " +
    "pinning it stay the user's. Refuses a name already there. Emits scripts.changed.",
  input: z.object({
    kind: z.enum(KINDS).describe("workspace, trigger or editor."),
    name: z
      .string()
      .optional()
      .describe(
        "The file's name (letters, digits, . _ -); left out, the kind's own, e.g. workspace-adapter.mjs.",
      ),
  }),
  output: z.object({ path: z.string().describe("The file written.") }),
  run: async ({ kind, name }, ctx) => {
    const template = TEMPLATES[kind];
    const file = name ?? KIND_INFO[kind].name;
    if (!NAME.test(file) || file === README) {
      throw new VerbFailure(`${file} isn't a file name the folder takes (letters, digits, . _ -)`);
    }
    await ensureFolder();
    const path = join(scriptsDir(), file);
    await writeFile(path, template.text, { flag: "wx", mode: 0o644 }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "EEXIST") throw new VerbFailure(`${file} is already in the folder`);
        throw error;
      },
    );
    emitChanged(ctx);
    return { path };
  },
});
