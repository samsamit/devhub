// tickets.boardPresets (T-51): whole boards to start a project's `board`
// customisation from, built from the project's structure in force (with the
// fields running features provide). Core's generic form lists them in its
// Presets menu; an agent may read them before hub.customise. Saves nothing.

import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { boardPresets } from "../board.ts";
import { structureOf } from "../tickets.ts";

const Preset = z.object({
  name: z.string().describe("The preset's id."),
  label: z.string().describe("What people call it."),
  description: z.string().describe("What the board looks like with it."),
  document: z
    .record(z.string(), z.unknown())
    .describe("The whole board document, for hub.customise (feature tickets, name board)."),
});

export const presets = defineVerb({
  name: "tickets.boardPresets",
  scope: { project: "project" },
  risk: "read",
  description:
    "Boards to start a project's board customisation from (tickets/board): by state (the " +
    "default), needs you first (rows for tickets whose sessions need you, then running ones), " +
    "and, when the project's structure has such a choice field, by priority (a row per " +
    "priority) and by stage, e.g. an enrichment's Review stage (a column per stage). Each is a " +
    "whole document for hub.customise. Reads only.",
  input: z.object({ project: z.string().min(1).describe("The project's id.") }),
  output: z.object({ presets: z.array(Preset).describe("The presets, in order.") }),
  run: async ({ project }, ctx) => ({ presets: boardPresets(await structureOf(ctx, project)) }),
});
