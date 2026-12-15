// One PR's changed files (ticket-page.md 7): REST `pulls/{n}/files` through the person's own
// gh, 100 a page, at most 3 pages, and the pure mapping to PrFile. Not polled:
// pulls.pullRequestFiles reads it on demand. Paths and patches are data written by others;
// they pass through as text.

import { GhError, graphql, restGet, type Budget, type Runner } from "./gh.ts";
import type { PrFile, PrFiles } from "./detail-types.ts";

/** One file as GitHub's REST answer gives it, as far as pulls reads it. */
export type RawFile = {
  filename: string;
  previous_filename?: string;
  status: string;
  additions: number;
  deletions: number;
  /** Left out for a binary file or one too large to show. */
  patch?: string;
};

const PER_PAGE = 100;
const PAGES = 3;
const STATUSES = new Set<PrFile["status"]>([
  "added",
  "removed",
  "modified",
  "renamed",
  "copied",
  "changed",
  "unchanged",
]);

/** GitHub's file in dev-hub's words. Pure. */
export function fileOf(raw: RawFile): PrFile {
  const status = raw.status as PrFile["status"];
  return {
    path: raw.filename,
    previousPath: raw.previous_filename ?? null,
    status: STATUSES.has(status) ? status : "changed",
    additions: raw.additions,
    deletions: raw.deletions,
    patch: typeof raw.patch === "string" ? raw.patch : null,
  };
}

/**
 * Reads one PR's files from GitHub: pages 1 to 3, stopping at a short page; `capped` when the
 * third is full (GitHub may have more). Null when GitHub has no such PR (or the account can't
 * see the repo). Throws GhError when GitHub can't be read.
 */
export async function readFiles(
  gh: Runner,
  repo: string,
  number: number,
  now: number,
): Promise<PrFiles | null> {
  const files: PrFile[] = [];
  let capped = false;
  for (let page = 1; page <= PAGES; page++) {
    const path = `repos/${repo}/pulls/${number}/files?per_page=${PER_PAGE}&page=${page}`;
    const raw = await restGet<RawFile[]>(gh, path, now);
    if (raw === null) return null;
    if (!Array.isArray(raw)) {
      throw new GhError({ kind: "network", detail: "GitHub's answer wasn't a list of files" });
    }
    files.push(...raw.map(fileOf));
    if (raw.length < PER_PAGE) break;
    if (page === PAGES) capped = true;
  }
  return { files, capped, readAt: new Date(now).toISOString(), stale: null };
}

/** One file at a commit, as GitHub's `Blob` gives it. */
export type Blob = {
  text: string | null;
  isBinary: boolean;
  byteSize: number;
  isTruncated: boolean;
};

/** The query that reads one file at a commit; the commit and path ride in `$expression`. */
export const BLOB_QUERY = `query PullsFileAt($owner: String!, $name: String!, $expression: String!) {
  rateLimit { cost remaining resetAt }
  repository(owner: $owner, name: $name) {
    object(expression: $expression) {
      ... on Blob { text isBinary byteSize isTruncated }
    }
  }
}`;

/**
 * Reads `path` at the commit `sha` of `repo` (one read-only GraphQL query, values as variables
 * only). Null when the commit has no such file (or it is a folder). Throws GhError when GitHub
 * can't be read.
 */
export async function readBlob(
  gh: Runner,
  repo: string,
  sha: string,
  path: string,
  now: number,
): Promise<{ blob: Blob | null; budget: Budget | null }> {
  const [owner, name] = repo.split("/") as [string, string];
  const { data, budget } = await graphql<{ repository: { object: Blob | null } | null }>(
    gh,
    BLOB_QUERY,
    { owner, name, expression: `${sha}:${path}` },
    now,
  );
  const blob = data.repository?.object;
  return { blob: blob && typeof blob.byteSize === "number" ? blob : null, budget };
}
