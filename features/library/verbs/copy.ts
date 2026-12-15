// Copying and moving a skill or agent between the three places a project's
// sessions read them from: the common library, the project's personal library
// and the project's own .claude. The main file goes through harness.create,
// so every harness rule holds; the rest of a skill's folder follows it.

import { chmod, lstat, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { defineVerb, VerbFailure, type VerbContext } from "@dev-hub/core";
import { z } from "zod";
import { itemPath, readItem, type ItemKind } from "../copy.ts";
import { personalLibrary, projectPath, type LibraryDirs } from "../personal.ts";

type Listed = { kind: string; name: string; scope: string; path: string };

const NAME = /^[a-z0-9-]{1,64}$/;

const Place = z.enum(["library", "personal", "project"]);
type Place = z.infer<typeof Place>;

const PLACE_LABEL: Record<Place, string> = {
  library: "the common library",
  personal: "the project's personal library",
  project: "the project's .claude",
};

const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

/** The name without a `<plugin>:` prefix. */
const bare = (name: string) => name.slice(name.indexOf(":") + 1);

const input = z.object({
  projectId: z
    .string()
    .min(1)
    .describe(
      "The project (an id from projects.list) whose personal library or .claude is the source " +
        "or destination; between the common library and one of those two.",
    ),
  kind: z.enum(["skill", "agent"]).describe("Whether the item is a skill or an agent."),
  name: z
    .string()
    .regex(NAME, "lowercase letters, digits and hyphens")
    .describe(
      "The item's name without any <plugin>: prefix: its folder under skills/ or its file " +
        "name under agents/ (without .md).",
    ),
  from: Place.default("library").describe(
    "Where the item is now: library (the common library), personal (the project's personal " +
      "library) or project (the project's .claude). Default library.",
  ),
  to: Place.default("project").describe(
    "Where the copy goes, one of the same three, other than from. Default project.",
  ),
});

const output = z.object({
  file: z
    .object({ kind: z.string(), name: z.string(), scope: z.string(), path: z.string() })
    .passthrough()
    .describe("The copy's harness.list entry (scope library, personal or project)."),
});

/** The folder a place keeps its skills/ and agents/ in. */
async function placeDir(ctx: VerbContext, dirs: LibraryDirs, place: Place, projectId: string) {
  if (place === "library") return dirs.common();
  if (place === "personal") return (await personalLibrary(ctx, dirs, projectId)).folder;
  return join(await projectPath(ctx, projectId), ".claude");
}

/** Copies the item and returns the copy's entry and the path of the original's listed file. */
async function copyItem(
  ctx: VerbContext,
  dirs: LibraryDirs,
  { projectId, kind, name, from, to }: z.infer<typeof input>,
  move = false,
): Promise<{ file: Listed; source: string }> {
  if (!ctx.call) throw new Error("library.copy needs ctx.call to reach the harness");
  if (from === to) throw new VerbFailure(`from and to are both ${from}; choose another place`);
  const source = await placeDir(ctx, dirs, from, projectId);
  const files = await readItem(source, kind as ItemKind, name, PLACE_LABEL[from]);
  const [main, ...rest] = files;
  const content = main!.bytes.toString("utf8");
  const at = itemPath(source, kind, name);
  if (!Buffer.from(content, "utf8").equals(main!.bytes)) {
    throw new VerbFailure(`${at} is not UTF-8 text, so it isn't copied`);
  }
  if (ctx.caller === "agent") {
    // Claude Code finds .claude folders and CLAUDE.md files below a project too, so these
    // would add skills, agents or rules no check has seen.
    const nested = rest.find((f) =>
      f.rel.split(sep).some((p) => p === ".claude" || p === "CLAUDE.md"),
    );
    if (nested) {
      throw new VerbFailure(
        `${nested.rel} in the ${kind} would be read by Claude Code as part of a harness; only ` +
          "the user copies it",
      );
    }
  }

  const target = itemPath(await placeDir(ctx, dirs, to, projectId), kind, name);
  const { files: listed } = (await ctx.call("harness.list", { projectId })) as {
    files: Listed[];
  };
  // harness.create takes only a frontmatter name that matches the file's; say so plainly.
  const sourceFile = kind === "skill" ? join(at, "SKILL.md") : at;
  const entry = listed.find((f) => f.scope === from && f.path === sourceFile);
  // harness.delete deletes only what harness.list lists: refuse before copying, never half a move.
  if (move && !entry) {
    throw new VerbFailure(
      `${sourceFile} isn't loaded from ${PLACE_LABEL[from]} (see library.info or ` +
        "library.personal), so it can't be moved; copy it instead",
    );
  }
  const declared = entry && bare(entry.name);
  if (declared !== undefined && declared !== name) {
    throw new VerbFailure(
      `the ${kind} file ${name} is named ${declared} in its frontmatter; make the two match in ` +
        `${PLACE_LABEL[from]} first`,
    );
  }
  const clash = listed.find((f) => f.scope === to && f.kind === kind && bare(f.name) === name);
  const taken = clash?.path ?? ((await exists(target)) ? target : undefined);
  if (taken) {
    throw new VerbFailure(
      `${PLACE_LABEL[to]} already has ${kind === "agent" ? "an" : "a"} ${kind} named ${name} ` +
        `at ${taken}; it is left as it is`,
    );
  }

  // harness.create holds the harness's rules (content Claude can read, widening fields and
  // shell lines kept from agents, links) and emits harness.changed.
  const { file } = (await ctx.call("harness.create", {
    projectId,
    kind,
    scope: to,
    name,
    content,
  })) as { file: Listed };
  const folder = dirname(file.path);
  try {
    await chmod(file.path, main!.mode);
    for (const f of rest) {
      const dest = join(folder, f.rel);
      await mkdir(dirname(dest), { recursive: true });
      await writeFile(dest, f.bytes, { flag: "wx", mode: f.mode });
    }
  } catch (e) {
    // Half a skill is worse than none. The folder was not there before, so it is all ours.
    await rm(kind === "skill" ? folder : file.path, { recursive: true, force: true });
    ctx.emit({ type: "harness.changed", projectId, path: file.path, change: "deleted" });
    throw e;
  }
  return { file, source: sourceFile };
}

export const copyVerb = (dirs: LibraryDirs) =>
  defineVerb({
    name: "library.copy",
    // Into the common library reaches every project; the other places are the project's.
    scope: { project: "projectId", beyond: (i) => i.to === "library" },
    risk: "write",
    description:
      "Copies a skill (its whole folder, supporting files included) or agent between the " +
      "common library (every session), a project's personal library (that project's sessions " +
      "only, kept out of its repo) and the project's .claude (its own files, to commit, also " +
      "for teammates without dev-hub). The copy stands alone from then on: no link back. " +
      "Default: from the common library into the project's .claude. Refused when the " +
      "destination already has a skill or agent of that name or a file at that place " +
      "(nothing is overwritten), when the item links outside its place, or as " +
      "harness.create refuses the main file. From an agent, also refused when the item sets " +
      "fields that widen what agents may do (see harness.write) or ships .claude folders or " +
      "CLAUDE.md files: only the user copies those. Emits harness.changed. Returns the " +
      "copy's harness.list entry.",
    input,
    output,
    run: async (args, ctx) => ({ file: (await copyItem(ctx, dirs, args)).file }),
  });

export const moveVerb = (dirs: LibraryDirs) =>
  defineVerb({
    name: "library.move",
    // It deletes the original, as harness.delete does: the user's alone.
    risk: "approve",
    description:
      "Moves a skill or agent between the common library, a project's personal library and " +
      "the project's .claude: library.copy, then harness.delete of the original (a skill's " +
      "whole folder). Refused as library.copy refuses; when the copy fails the original " +
      "stays, and an item in a library that isn't loaded is refused (copy it instead). Only the user may call it. Returns the moved item's harness.list entry.",
    input,
    output,
    run: async (args, ctx) => {
      const { file, source } = await copyItem(ctx, dirs, args, true);
      await ctx.call!("harness.delete", { projectId: args.projectId, path: source });
      return { file };
    },
  });
