import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { harnessFile, listHarness, MAX_READ } from "../files.ts";
import { parseFrontmatter } from "../frontmatter.ts";
import { livePlaces, type HarnessPlaces } from "../places.ts";
import { projectId, projectPath } from "../project.ts";

export const readVerb = (places: () => HarnessPlaces) =>
  defineVerb({
    name: "harness.read",
    scope: { project: "projectId" },
    risk: "read",
    description:
      "Reads one skill, agent or rule file of a project's harness (a path from harness.list): " +
      "its listing entry, its full text, its parsed frontmatter and the text after it. Only " +
      "files harness.list returns for that project can be read; from an agent, not one that " +
      "links to a file outside the project, ~/.claude, the managed policy folder or the " +
      "library. Changes nothing.",
    input: z.object({
      projectId,
      path: z.string().min(1).describe("The file's absolute path, as harness.list gives it."),
    }),
    output: z.object({
      file: harnessFile.describe("The file's harness.list entry."),
      content: z.string().describe("The whole file as UTF-8 text."),
      frontmatter: z
        .record(z.string(), z.unknown())
        .nullable()
        .describe("The frontmatter's fields; null when there is none or it doesn't parse."),
      body: z.string().describe("The text after the frontmatter (all of it when there is none)."),
    }),
    run: async (input, ctx) => {
      const path = resolve(input.path);
      const project = await projectPath(ctx, input.projectId);
      const where = await livePlaces(ctx, places(), input.projectId);
      const files = await listHarness(project, where);
      const file = files.find((f) => f.path === path);
      if (!file) {
        throw new VerbFailure(
          `${input.path} is not among this project's skills, agents and rules (harness.list lists them); it may have been moved or deleted`,
        );
      }
      let size: number;
      let real: string;
      try {
        size = (await stat(path)).size;
        real = await realpath(path);
      } catch {
        throw new VerbFailure(`${path} doesn't exist (${file.problems.join("; ")})`);
      }
      // A repo can link a "rule" to any file (~/.ssh/...). The user may read
      // what their own files point at; an agent only what stays in place.
      if (ctx.caller === "agent") {
        const roots = [
          where.claudeHome,
          project,
          where.managedDir,
          ...(where.plugins ?? []).map((p) => p.path),
        ];
        const inside = await Promise.all(
          roots.map(async (root) => isInside(await realOr(root), real)),
        );
        // A parent folder's CLAUDE.md must be a file right there.
        const inPlace = dirname(real) === (await realOr(dirname(path)));
        if (!inside.some(Boolean) && !(file.scope === "parent" && inPlace)) {
          throw new VerbFailure(`${path} links to a file outside the harness; open it in dev-hub`);
        }
      }
      if (size > MAX_READ) {
        throw new VerbFailure(`${path} is ${size} bytes, over the ${MAX_READ}-byte limit`);
      }
      const content = await readFile(path, "utf8");
      const { frontmatter, body } = parseFrontmatter(content);
      return { file, content, frontmatter, body };
    },
  });

const realOr = (path: string) => realpath(path).catch(() => path);

const isInside = (dir: string, path: string) =>
  path.startsWith(dir.endsWith(sep) ? dir : dir + sep);
