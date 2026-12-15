import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { projectId } from "../contract.ts";
import { GUIDE } from "../guide.ts";

export const guide = defineVerb({
  name: "pages.guide",
  scope: { project: "projectId" },
  risk: "read",
  description:
    "How to write a dev-hub page: what runs in one (no scripts, nothing from the network), " +
    "the base's elements, classes (callouts, badges, cards, steps, a CSS bar chart, svg " +
    "tones) and colour variables, with an example. Read it before your first pages.create. " +
    "The same for every project. Reads only.",
  input: z.object({
    projectId: projectId.describe("The project the page is for (the guide is the same for all)."),
  }),
  output: z.object({ guide: z.string().describe("The guide, in markdown.") }),
  run: async () => ({ guide: GUIDE }),
});
