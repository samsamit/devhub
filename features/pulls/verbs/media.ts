// pulls.media (pr-media.md 3–5): one image or video a PR's text shows, read on the server for
// the person's screen. An upload is read by the signed URL GitHub's `bodyHTML` of that PR gives
// it, a file of the PR's repo by the contents GET's download link, anything else on the list
// anonymously; the bytes' type and size are checked before any of it is given. The person's
// alone (`agents: false`): bytes for a screen, not for an agent's context.

import { defineVerb, VerbFailure, type Clock } from "@dev-hub/core";
import { z } from "zod";
import { MediaSchema } from "../contract.ts";
import { GhError, contentsPath, restGet, type Runner } from "../gh.ts";
import { createLru } from "../lines.ts";
import {
  CAPS,
  MediaRefused,
  readCapped,
  readUploads,
  tooLarge,
  type Fetch,
  type MediaType,
} from "../media.ts";
import { LASTING, mediaSource, type MediaSource } from "../media-source.ts";
import type { Poller } from "../poller.ts";

/** A PR's upload links stand this long (GitHub signs them for 5 minutes). */
const UPLOADS_TTL = 4 * 60_000;
/** A PR's uploads are read again for one they lack at most this often. */
const REREAD = 30_000;
/** What was read is kept this long: a branch's file may change. */
const KEEP = 10 * 60_000;
/** Reads of media running at once. */
const AT_ONCE = 3;

type Read = { type: MediaType; bytes: Uint8Array; at: number };
type Contents = { type?: string; size?: number; download_url?: string | null };

const input = z.object({
  projectId: z.string().describe("The project's id (projects.list)."),
  number: z
    .number()
    .int()
    .min(1)
    .max(2 ** 31 - 1)
    .describe("The PR's number in the project's repo (2731 for #2731)."),
  url: z.string().max(2048).describe("The image's or video's URL as the PR's text gives it."),
});

export function mediaVerb(poller: Poller, clock: Clock, gh: Runner, doFetch: Fetch) {
  const kept = createLru<Read>(48, 64 * 1024 * 1024, (r) => r.bytes.length + 64);
  const reading = new Map<string, Promise<Read>>();
  const uploads = new Map<string, { urls: Map<string, string>; at: number }>();
  const asking = new Map<string, Promise<Map<string, string>>>();
  let running = 0;
  const waiting: (() => void)[] = [];

  async function slot<T>(work: () => Promise<T>): Promise<T> {
    // A finished read hands its place to the next waiting one, so no 4th slips in between.
    if (running >= AT_ONCE) await new Promise<void>((go) => waiting.push(go));
    else running++;
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  }

  /** Asks GitHub through gh, within pulls' budget; a GhError becomes pulls' words. */
  async function viaGh<T>(repo: string, work: () => Promise<T>): Promise<T> {
    const limit = poller.limit(repo);
    if (limit) throw new VerbFailure(limit);
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof GhError)) throw error;
      poller.noted(repo, { failure: error.failure });
      throw new VerbFailure(poller.failureWords(repo, error.failure));
    }
  }

  /** The PR's uploads, by id, read once per 4 minutes (or `fresh`: now). */
  function uploadsOf(repo: string, number: number, fresh: boolean): Promise<Map<string, string>> {
    const key = `${repo}#${number}`;
    const hit = uploads.get(key);
    if (!fresh && hit && clock.now() - hit.at < UPLOADS_TTL) return Promise.resolve(hit.urls);
    let pending = asking.get(key);
    if (!pending) {
      pending = viaGh(repo, async () => {
        const { urls, budget } = await readUploads(gh, repo, number, clock.now());
        poller.noted(repo, { budget });
        if (!urls) throw new VerbFailure(`${repo} has no pull request #${number}.`);
        const now = clock.now();
        for (const [k, v] of uploads) if (now - v.at >= UPLOADS_TTL) uploads.delete(k);
        uploads.set(key, { urls, at: now });
        return urls;
      }).finally(() => asking.delete(key));
      asking.set(key, pending);
    }
    return pending;
  }

  async function readUpload(repo: string, number: number, id: string) {
    const known = uploads.get(`${repo}#${number}`);
    let urls = await uploadsOf(repo, number, false);
    // A copy read before a new comment lacks its uploads: read once more, unless the copy is
    // younger than REREAD (links made up in a comment mustn't spend the budget again and again).
    if (!urls.has(id) && known && clock.now() - known.at >= REREAD) {
      urls = await uploadsOf(repo, number, true);
    }
    const signed = urls.get(id);
    if (!signed) throw new MediaRefused(LASTING.notInPr);
    return slot(() => readCapped(doFetch, signed));
  }

  async function readFile(repo: string, segments: string[]) {
    // `raw/<ref>/<path>` doesn't say where a ref with `/` ends: try the shortest refs first.
    for (let cut = 1; cut <= Math.min(3, segments.length - 1); cut++) {
      const path = contentsPath(repo, segments.slice(0, cut).join("/"), segments.slice(cut));
      const found = await viaGh(repo, () => restGet<Contents | Contents[]>(gh, path, clock.now()));
      if (!found) continue;
      if (Array.isArray(found) || found.type !== "file" || !found.download_url) {
        throw new MediaRefused(LASTING.folder);
      }
      if ((found.size ?? 0) > CAPS.video) throw tooLarge(CAPS.video);
      if (!found.download_url.startsWith("https://raw.githubusercontent.com/")) {
        throw new MediaRefused("GitHub gave an unexpected place to read it from.");
      }
      return readCapped(doFetch, found.download_url);
    }
    throw new MediaRefused(LASTING.noFile);
  }

  function read(repo: string, number: number, source: MediaSource) {
    switch (source.kind) {
      case "upload":
        return readUpload(repo, number, source.id);
      case "file":
        return slot(() => readFile(source.repo, source.segments));
      case "anonymous":
        return slot(() => readCapped(doFetch, source.url));
    }
  }

  return defineVerb({
    name: "pulls.media",
    risk: "read",
    scope: { project: "projectId" },
    agents: false,
    description:
      "One image, GIF or video a pull request's text (description, comments, reviews, review " +
      "threads) shows, as its bytes for the person's screen: an upload " +
      "(github.com/user-attachments/assets/<id>, read by the signed link GitHub's rendering " +
      "of that PR gives it, so only uploads in that PR), a file of the PR's repo (…/raw/<ref>/" +
      "<path>, raw.githubusercontent.com, blob?raw=true; through the person's gh), or another " +
      "GitHub media host anonymously. Any other URL is refused. The type is read from the " +
      "bytes (PNG, JPEG, GIF, WebP, MP4, WebM; nothing else), an image at most 10 MB and a " +
      "video 20 MB. The person's alone: agents read the URLs through pulls.pullRequest.",
    input,
    output: MediaSchema,
    run: async ({ projectId, number, url }) => {
      const repo = poller.repoFor(projectId);
      const source = mediaSource(url, repo);
      if (!source) throw new VerbFailure(LASTING.notShown);
      const key =
        source.kind === "upload"
          ? `upload:${repo.toLowerCase()}#${number}/${source.id}`
          : source.kind === "file"
            ? `file:${source.repo.toLowerCase()}/${source.segments.join("/")}`
            : `url:${source.url}`;
      const hit = kept.get(key);
      let found = hit && clock.now() - hit.at < KEEP ? hit : undefined;
      if (!found) {
        let pending = reading.get(key);
        if (!pending) {
          pending = read(repo, number, source)
            .then(({ type, bytes }) => {
              const value = { type, bytes, at: clock.now() };
              kept.set(key, value);
              return value;
            })
            .finally(() => reading.delete(key));
          reading.set(key, pending);
        }
        try {
          found = await pending;
        } catch (error) {
          if (error instanceof MediaRefused) throw new VerbFailure(error.message);
          if (error instanceof VerbFailure) throw error;
          // A network failure's text could name a signed link: say only that it failed.
          throw new VerbFailure("GitHub couldn't be reached for it.");
        }
      }
      return {
        type: found.type,
        size: found.bytes.length,
        data: Buffer.from(found.bytes).toString("base64"),
      };
    },
  });
}
