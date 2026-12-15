import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { Ticket } from "../contract.ts";
import { linksStore, storeFor } from "../tickets.ts";

export const list = defineVerb({
  name: "tickets.list",
  scope: { project: "projectId" },
  risk: "read",
  description:
    "Lists a project's tickets in key order, each with its title, state, field values, " +
    "comment count and linked sessions. Open tickets by default; category done or all for " +
    "the others. Field values can be long: for one ticket use tickets.get. Leave out " +
    "projectId for every project's tickets (a session's tools fill it in, or ask for it). " +
    "Reads only.",
  input: z.object({
    projectId: z
      .string()
      .min(1)
      .optional()
      .describe("The project (an id from projects.list); omit for every project."),
    category: z
      .enum(["open", "done", "all"])
      .optional()
      .describe("open (the default): tickets still to do; done: closed ones; all: both."),
  }),
  output: z.object({
    tickets: z.array(Ticket).describe("The tickets, by project and then by number."),
  }),
  run: async ({ projectId, category }, ctx) => {
    const projects = projectId === undefined ? linksStore(ctx).projectIds() : [projectId];
    const store = await storeFor(ctx, projects);
    return { tickets: store.list(projectId, category ?? "open") };
  },
});
