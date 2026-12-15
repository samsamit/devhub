import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { createFile, emitChanged, WritableScope } from "../edit.ts";
import { harnessFile, HarnessKind } from "../files.ts";
import { livePlaces, type HarnessPlaces } from "../places.ts";
import { projectId, projectPath } from "../project.ts";

export const createVerb = (places: () => HarnessPlaces) =>
  defineVerb({
    name: "harness.create",
    // Scope user writes under ~/.claude and library into the common library: every project
    // loads both. Personal is the project's own personal library.
    scope: {
      project: "projectId",
      beyond: (input) => input.scope === "user" || input.scope === "library",
    },
    risk: "write",
    description:
      "Creates a skill, agent or rule file where Claude Code reads it: a skill as " +
      ".claude/skills/<name>/SKILL.md, an agent as .claude/agents/<name>.md, a rule as " +
      ".claude/rules/<name>.md or the CLAUDE.md memory file (scope user puts it under " +
      "~/.claude, project in the project, library in dev-hub's library plugin that every " +
      "session dev-hub starts loads, personal in the project's personal library plugin that " +
      "only this project's sessions load (library and personal: skills and agents only, " +
      "named <plugin>:<name>); local holds only CLAUDE.local.md). Writes the file " +
      "and nothing else. Refused when the file exists, the name is invalid, or the content " +
      "would be broken as harness.list reads it (frontmatter that doesn't parse, a skill " +
      "without a description, an agent without name and description, a frontmatter name " +
      "other than `name`). From an agent, also refused when the frontmatter sets fields that " +
      "widen what agents may do (a skill's allowed-tools, hooks or !`command` lines; an " +
      "agent's tools, disallowedTools, permissionMode, hooks, mcpServers or skills; a YAML << " +
      "merge key): only the user sets those. " +
      "Returns the new file's harness.list entry.",
    input: z.object({
      projectId,
      kind: HarnessKind,
      scope: WritableScope,
      name: z
        .string()
        .min(1)
        .describe(
          "The skill or agent name (lowercase letters, digits, hyphens); for a rule, CLAUDE.md, " +
            "CLAUDE.local.md (scope local) or a file under .claude/rules such as testing or " +
            "ui/tokens.",
        ),
      content: z
        .string()
        .describe("The whole file: YAML frontmatter between --- lines, then markdown."),
    }),
    output: z.object({ file: harnessFile.describe("The new file's harness.list entry.") }),
    run: async (input, ctx) => {
      const project = await projectPath(ctx, input.projectId);
      const file = await createFile(
        ctx,
        input,
        project,
        await livePlaces(ctx, places(), input.projectId),
      );
      emitChanged(ctx, input.projectId, file.path, "created");
      return { file };
    },
  });
