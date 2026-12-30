import { applyEdits, defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { withMissing } from "../store.ts";
import { Page, pageId, projectId, TITLE_MAX } from "../contract.ts";
import { checkHtml, checkTitle, noteOwnSave, pageIn, saveRevision, type Deps } from "../pages.ts";

export const updateVerb = (deps: Deps) =>
  defineVerb({
    name: "pages.update",
    scope: { project: "projectId" },
    risk: "write",
    description:
      "Changes a page: its title, its whole HTML, or a few parts of it by `edits` (find and " +
      "replace pairs, applied in order; each find text must be in the page exactly once when " +
      "its turn comes, or nothing is saved). Prefer edits for small changes; send html for a " +
      "rewrite, never both. Give `revision` (the one you last read) when others may change the " +
      "page too (a room): a page changed since is refused, so read it again with pages.get. " +
      "On a long page read in parts (pages.get with section, from/to or find), copy each " +
      "find from a part's HTML (not text: true, which has no markup), with enough around it " +
      "to be in the whole page once (pages.get { find } shows how often it is), and give the " +
      "revision the part came with. " +
      "The user sees each save at once. Adds one to the revision and emits pages.saved. " +
      "Agents get back { id, revision, chars } (chars: the HTML's length), plus missing (the " +
      "files/<name> the HTML shows that the page has no file of: pages.attach them) when " +
      "there are any; not the page; the " +
      "UI and the CLI get the page.",
    input: z.object({
      projectId,
      id: pageId,
      title: z
        .string()
        .optional()
        .describe(`A new title: one line, at most ${TITLE_MAX} characters.`),
      html: z.string().optional().describe("The page's whole new HTML body fragment."),
      edits: z
        .array(
          z.object({
            find: z.string().describe("Text in the page now, exactly once."),
            replace: z.string().describe("What replaces it; empty removes it."),
          }),
        )
        .min(1)
        .optional()
        .describe("Find-and-replace changes, applied in order, all or none."),
      revision: z
        .number()
        .int()
        .optional()
        .describe("The revision you last read; refused when the page has changed since."),
    }),
    output: z.object({ page: Page }),
    agentReply: ({ page }) => ({
      id: page.id,
      revision: page.revision,
      chars: page.html.length,
      ...withMissing(page),
    }),
    run: async ({ projectId, id, title, html, edits, revision }, ctx) => {
      if (html !== undefined && edits !== undefined) {
        throw new VerbFailure("send the whole html or edits, not both");
      }
      if (title === undefined && html === undefined && edits === undefined) {
        throw new VerbFailure("nothing to change: give a title, html or edits");
      }
      const page = pageIn(ctx, projectId, id);
      if (revision !== undefined && revision !== page.revision) {
        throw new VerbFailure(
          `the page is at revision ${page.revision}, not ${revision}: someone changed it; read ` +
            "it again with pages.get",
        );
      }
      const change: Partial<Page> = {};
      if (title !== undefined) change.title = checkTitle(title);
      if (html !== undefined) change.html = checkHtml(html);
      if (edits !== undefined) change.html = checkHtml(applyEdits(page.html, edits, "the page"));
      const saved = saveRevision(ctx, deps, page, change);
      await noteOwnSave(ctx, page, saved);
      return { page: saved };
    },
  });
