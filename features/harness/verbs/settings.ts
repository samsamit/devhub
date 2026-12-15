import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { livePlaces, type HarnessPlaces } from "../places.ts";
import { projectId, projectPath } from "../project.ts";
import { mergedSettings, setting, settingsFile } from "../settings.ts";

export const settingsVerb = (places: () => HarnessPlaces) =>
  defineVerb({
    name: "harness.settings",
    scope: { project: "projectId" },
    risk: "read",
    description:
      "Returns the Claude Code settings in force in a project, merged as Claude Code merges " +
      "them (lowest first: ~/.claude/settings.json, .claude/settings.json, " +
      ".claude/settings.local.json, the managed policy's managed-settings.json; policy " +
      "delivered by MDM or the server is not read). Each setting (a dotted key such as " +
      "model, permissions.defaultMode or env.FOO) comes with the file it wins from and the " +
      "values it overrides; lists such as permissions.allow join every file's items, each " +
      "naming its file. env values are only said to be (set) or (empty). Also lists the four " +
      "files and whether each was read. Reads Claude's files only; changes nothing.",
    input: z.object({ projectId }),
    output: z.object({
      files: z.array(settingsFile).describe("The settings files, lowest precedence first."),
      settings: z.array(setting).describe("Every setting any file sets, sorted by key."),
    }),
    run: async (input, ctx) =>
      mergedSettings(await projectPath(ctx, input.projectId), await livePlaces(ctx, places())),
  });
