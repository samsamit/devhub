// pages.attach and pages.detach (T-98): videos and images stored with a page,
// in core's file store (ctx.files, owner: the page), so a page keeps them when
// the worktree they were made in goes.

import { realpath, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, resolve, sep } from "node:path";
import { defineVerb, safeFileName, VerbFailure, type VerbContext } from "@dev-hub/core";
import { z } from "zod";
import { FILE_MAX, Page, PAGE_FILES_MAX, PageFile, pageId, projectId } from "../contract.ts";
import { pageIn, saveRevision, type Deps } from "../pages.ts";
import { pagesStore } from "../store.ts";

/** A name `src="files/<name>"` means the same to the HTML and to dev-hub. */
export const pageFileName = (name: string) => safeFileName(name).replace(/[^A-Za-z0-9._-]/g, "-");

const MB = (n: number) => `${n / 1_000_000} MB`;

function filesOf(ctx: VerbContext) {
  if (!ctx.files) throw new VerbFailure("this dev-hub keeps no files (it has no file store)");
  return ctx.files;
}

/** The file's real path, when it is in the project's folder or a temp folder. */
async function allowedPath(
  ctx: VerbContext,
  deps: Deps,
  projectId: string,
  path: string,
): Promise<string> {
  if (!isAbsolute(path)) throw new VerbFailure(`give the file's absolute path, not "${path}"`);
  const { projects } = (await ctx.call!("projects.list", { includeHidden: true })) as {
    projects: { id: string; path?: string }[];
  };
  const folder = projects.find((p) => p.id === projectId)?.path;
  const given = [folder, ...(deps.tempFolders ?? [tmpdir(), "/tmp"])].filter(
    (r): r is string => !!r,
  );
  const roots = (await Promise.all(given.map(async (r) => realpath(r).catch(() => null)))).filter(
    (r): r is string => !!r,
  );
  const under = (list: readonly string[], p: string) =>
    list.some((root) => p.startsWith(root + sep));
  const inside = (p: string) => under(roots, p);
  const outside = new VerbFailure(
    `${path} is outside the project's folder and the temp folder: attach a file from the ` +
      "project's folder or the temp folder",
  );
  const real = await realpath(path).catch(() => null);
  // Missing says so only inside the folders: elsewhere it would tell whether any path exists.
  // (The path as given may name a root as written, /tmp, not as resolved, /private/tmp.)
  if (!real) {
    const p = resolve(path);
    throw inside(p) ||
      under(
        given.map((r) => resolve(r)),
        p,
      )
      ? new VerbFailure(`there is no file at ${path}`)
      : outside;
  }
  if (!inside(real)) throw outside;
  return real;
}

export const attachVerb = (deps: Deps) =>
  defineVerb({
    name: "pages.attach",
    scope: { project: "projectId" },
    risk: "write",
    description:
      "Stores a video or image with a page, copied from a file you made (a Playwright webm of " +
      "a demo, a screenshot), so the page keeps it when the worktree goes. The page shows it " +
      'where its HTML says <video controls muted poster="files/<still>" src="files/<name>"> or <img ' +
      'src="files/<name>"> (pages.guide). The file is an absolute path in the project\'s ' +
      `folder or the temp folder; PNG, JPEG, GIF, WebP, MP4 or WebM, read from its bytes; at ` +
      `most ${MB(FILE_MAX)}, and ${MB(PAGE_FILES_MAX)} for a page's files together. A file ` +
      "of the same name is replaced. A file the HTML doesn't use goes at the first save 24 " +
      "hours after its attach. Adds one to the revision and emits pages.saved. Agents get back " +
      "{ id, revision, file } (file: its name, type, size and whether the HTML uses it), not " +
      "the page; the UI and the CLI get the page and the file.",
    input: z.object({
      projectId,
      id: pageId,
      path: z
        .string()
        .min(1)
        .describe("The file's absolute path, in the project's or temp folder."),
      name: z
        .string()
        .min(1)
        .optional()
        .describe(
          "Its name on the page (files/<name>); left out, the file's own. Letters, digits, . _ " +
            "and - are kept, anything else becomes -.",
        ),
    }),
    output: z.object({ page: Page, file: PageFile }),
    agentReply: ({ page, file }) => ({
      id: page.id,
      revision: page.revision,
      file: { name: file.name, type: file.type, size: file.size, used: file.used },
    }),
    run: async ({ projectId, id, path, name }, ctx) => {
      const files = filesOf(ctx);
      const page = pageIn(ctx, projectId, id);
      const real = await allowedPath(ctx, deps, projectId, path);
      const caps = deps.caps ?? { file: FILE_MAX, page: PAGE_FILES_MAX };
      const stored = pageFileName(name ?? basename(path));
      const st = await stat(real);
      if (!st.isFile()) throw new VerbFailure(`${path} isn't a regular file`);
      const size = st.size;
      const store = pagesStore(ctx.db);
      const othersNow = () =>
        (store.byId(page.id)?.files ?? [])
          .filter((f) => f.name !== stored)
          .reduce((n, f) => n + f.size, 0);
      const others = othersNow();
      if (size <= caps.file && others + size > caps.page) {
        throw new VerbFailure(
          `the page's files would pass ${MB(caps.page)} together; detach some first ` +
            "(pages.detach)",
        );
      }
      const file = await files.put(
        page.id,
        stored,
        { path: real },
        { maxBytes: Math.min(caps.file, caps.page - others), mediaOnly: true },
      );
      // The copy took a while: the page may have gone, or another attach filled it meanwhile.
      // Checked and noted with no await between, so nothing else interleaves.
      const gone = !store.byId(page.id);
      if (gone || othersNow() + file.size > caps.page) {
        await files.remove(page.id, file.name);
        throw gone
          ? new VerbFailure(`page "${id}" was deleted meanwhile`)
          : new VerbFailure(
              `the page's files would pass ${MB(caps.page)} together; detach some first ` +
                "(pages.detach)",
            );
      }
      store.putFile(page.id, file, deps.now().toISOString());
      const saved = saveRevision(ctx, deps, pageIn(ctx, projectId, id), {});
      return { page: saved, file: saved.files.find((f) => f.name === file.name)! };
    },
  });

export const detachVerb = (deps: Deps) =>
  defineVerb({
    name: "pages.detach",
    scope: { project: "projectId" },
    risk: "write",
    description:
      "Removes a video or image stored with a page (pages.attach), by its name. Adds one to " +
      "the revision and emits pages.saved. Agents get back { id, revision }, not the page; the " +
      "UI and the CLI get the page.",
    input: z.object({
      projectId,
      id: pageId,
      name: z.string().min(1).describe("The file's name on the page, as page.files lists it."),
    }),
    output: z.object({ page: Page }),
    agentReply: ({ page }) => ({ id: page.id, revision: page.revision }),
    run: async ({ projectId, id, name }, ctx) => {
      const files = filesOf(ctx);
      const page = pageIn(ctx, projectId, id);
      if (!pagesStore(ctx.db).dropFile(page.id, name)) {
        throw new VerbFailure(`the page has no file "${name}"; page.files lists them`);
      }
      await files.remove(page.id, name);
      return { page: saveRevision(ctx, deps, pageIn(ctx, projectId, id), {}) };
    },
  });
