import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { pageId, projectId } from "../contract.ts";
import { writeExport } from "../export.ts";
import { pageIn } from "../pages.ts";

// Show in Finder (T-52): the page's current revision as a file, revealed by
// projects.reveal. The user's alone, as that verb is: it shows things on the
// person's own screen. The call passes the person's caller on unchanged.
export const reveal = defineVerb({
  name: "pages.reveal",
  scope: { project: "projectId" },
  risk: "write",
  agents: false,
  description:
    "Shows a page as a file in the native file browser (Finder, Explorer, the file manager): " +
    "writes its current revision to $DEV_HUB_HOME/pages/<projectId>/<id>.html, kept current on " +
    "every save from then on and removed with the page, and reveals it. The user's alone. " +
    "Returns the file's path.",
  input: z.object({ projectId, id: pageId }),
  output: z.object({ path: z.string().describe("The page's file on this machine.") }),
  run: async ({ projectId, id }, ctx) => {
    const page = pageIn(ctx, projectId, id);
    if (!ctx.call) throw new VerbFailure("this context can't call projects.reveal");
    let path: string;
    try {
      path = writeExport(page);
    } catch (error) {
      throw new VerbFailure(`couldn't write the page's file: ${(error as Error).message}`);
    }
    await ctx.call("projects.reveal", { path });
    return { path };
  },
});
