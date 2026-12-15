import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { harnessFile, listHarness } from "../files.ts";
import { pluginDir, livePlaces, type HarnessPlaces } from "../places.ts";
import { projectId, projectPath } from "../project.ts";

export const listVerb = (places: () => HarnessPlaces) =>
  defineVerb({
    name: "harness.list",
    scope: { project: "projectId" },
    risk: "read",
    description:
      "Lists a project's Claude harness: its skills (.claude/skills/*/SKILL.md), agents " +
      "(.claude/agents/*.md) and rules (CLAUDE.md, CLAUDE.local.md, .claude/rules/*.md and " +
      "CLAUDE.md in folders above), from the project, the user's ~/.claude and the managed " +
      "policy (its CLAUDE.md), and the skills and agents of dev-hub's common library (scope " +
      "library, loaded into every session dev-hub starts) and of the project's personal " +
      "library (scope personal, loaded only into this project's sessions), both named " +
      "<plugin>:<name>. Each comes with its " +
      "name, description, scope, path, problems Claude Code would trip on (bad frontmatter, " +
      "a missing description) and, when another file of the same " +
      "name wins, that file's path. Read one with harness.read. Other plugins' skills, legacy " +
      ".claude/commands files and the managed policy's skills and agents are not listed. " +
      "Reads Claude's files only; changes nothing.",
    input: z.object({ projectId }),
    output: z.object({
      files: z
        .array(harnessFile)
        .describe("Skills first, then agents, then rules; within each by scope, then name."),
      plugins: z
        .array(pluginDir)
        .describe(
          "The libraries' plugin folders (scope library and personal items live there); " +
            "empty when the library is off.",
        ),
    }),
    run: async (input, ctx) => {
      const where = await livePlaces(ctx, places(), input.projectId);
      const files = await listHarness(await projectPath(ctx, input.projectId), where);
      return { files, plugins: [...(where.plugins ?? [])] };
    },
  });
