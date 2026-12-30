import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { pageId, projectId } from "../contract.ts";
import { removeExport } from "../export.ts";
import { pageIn } from "../pages.ts";
import { pagesStore } from "../store.ts";

export const remove = defineVerb({
  name: "pages.delete",
  scope: { project: "projectId" },
  risk: "approve",
  description:
    "Deletes a page for good, with its files; the user's alone (agents never delete pages). Emits " +
    "pages.removed. Returns the page's id.",
  input: z.object({ projectId, id: pageId }),
  output: z.object({ id: z.string().describe("The deleted page's id.") }),
  run: async ({ projectId, id }, ctx) => {
    pageIn(ctx, projectId, id);
    pagesStore(ctx.db).delete(id);
    removeExport(projectId, id);
    ctx.emit({ type: "pages.removed", projectId, id });
    // Last, and never failing the delete: a file left behind has no row, so start-up removes it.
    await ctx.files?.removeOwner(id).catch(() => {});
    return { id };
  },
});
