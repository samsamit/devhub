// Reading media in a PR's text on the server (pr-media.md 3, 4): the query that gives each
// upload's signed URL, the anonymous capped read with its redirect rule, and the type read
// from the bytes. Signed URLs and download tokens are bearer links to one private file: they
// are used at once and never put in an answer, an error or a log.

import { graphql, type Budget, type Runner } from "./gh.ts";
import { LASTING, mediaHost } from "./media-source.ts";

/** A `fetch` as pulls uses it; tests and the demo pass the fake GitHub's. */
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** Tests and the demo inject a fake; nothing under test may reach GitHub (pr-state.md 8). */
export const realFetch: Fetch = (url, init) => {
  if (process.env.VITEST) throw new Error("a test must inject the fake GitHub's fetch");
  return fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
};

export const MB = 1024 * 1024;
/** The most an image or a video may be (GitHub's own upload limits are 10 MB). */
export const CAPS = { image: 10 * MB, video: 20 * MB } as const;

export type MediaType =
  | "image/png"
  | "image/jpeg"
  | "image/gif"
  | "image/webp"
  | "video/mp4"
  | "video/webm";

const ascii = (b: Uint8Array, from: number, text: string) =>
  Array.from({ length: text.length }, (_, i) => text.charCodeAt(i)).every(
    (code, i) => b[from + i] === code,
  );

/** The type the bytes are, by their magic numbers; null for anything dev-hub doesn't show. */
export function sniff(b: Uint8Array): MediaType | null {
  if (b.length < 12) return null;
  if (b[0] === 0x89 && ascii(b, 1, "PNG\r\n\x1a\n")) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (ascii(b, 0, "GIF87a") || ascii(b, 0, "GIF89a")) return "image/gif";
  if (ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP")) return "image/webp";
  if (ascii(b, 4, "ftyp")) return "video/mp4";
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "video/webm";
  return null;
}

/** Why a medium isn't shown, in words for the person; never carrying a signed URL. */
export class MediaRefused extends Error {}

const words = (bytes: number) => `${Math.round(bytes / MB)} MB`;
export const tooLarge = (cap: number) =>
  new MediaRefused(`${LASTING.tooLarge} (over ${words(cap)}): open it on GitHub.`);

/**
 * Reads `url` anonymously (no cookie, no auth header), following at most 3 redirects and
 * each only to a GitHub media host; stops as soon as the bytes pass their type's cap.
 */
export async function readCapped(
  doFetch: Fetch,
  url: string,
): Promise<{ type: MediaType; bytes: Uint8Array }> {
  let at = url;
  let response: Response | null = null;
  for (let hop = 0; hop <= 3; hop++) {
    if (!mediaHost(at)) throw new MediaRefused(LASTING.offGitHub);
    response = await doFetch(at, {
      method: "GET",
      redirect: "manual",
      credentials: "omit",
      headers: { accept: "image/*,video/*" },
    });
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel();
      at = new URL(location, at).toString();
      response = null;
      continue;
    }
    break;
  }
  if (!response) throw new MediaRefused("GitHub redirected it too many times.");
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new MediaRefused(
      response.status === 404 || response.status === 403
        ? "GitHub doesn't give it (gone, or a link that has expired)."
        : `GitHub answered ${response.status}.`,
    );
  }
  const declared = Number(response.headers.get("content-length"));
  if (declared > CAPS.video) {
    await response.body.cancel();
    throw tooLarge(CAPS.video);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let type: MediaType | null = null;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
    if (!type && size >= 12) {
      type = sniff(concat(chunks, size));
      if (!type) {
        await reader.cancel();
        throw new MediaRefused(LASTING.notMedia);
      }
    }
    const cap = type?.startsWith("image/") ? CAPS.image : CAPS.video;
    if (size > cap) {
      await reader.cancel();
      throw tooLarge(cap);
    }
  }
  const all = concat(chunks, size);
  type ??= sniff(all);
  if (!type) throw new MediaRefused(LASTING.notMedia);
  return { type, bytes: all };
}

function concat(chunks: Uint8Array[], size: number): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/**
 * Every upload in one PR's text as GitHub renders it: the description, comments, reviews and
 * review threads' comments, whose `bodyHTML` carries each upload's signed URL.
 */
export const UPLOADS_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  rateLimit { cost remaining resetAt }
  viewer { login }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      bodyHTML
      comments(last: 100) { nodes { bodyHTML } }
      reviews(last: 100) { nodes { bodyHTML } }
      reviewThreads(last: 100) { nodes { comments(first: 30) { nodes { bodyHTML } } } }
    }
  }
}`;

type HtmlNodes = { nodes: ({ bodyHTML: string } | null)[] } | null;
type UploadsData = {
  repository: {
    pullRequest: {
      bodyHTML: string;
      comments: HtmlNodes;
      reviews: HtmlNodes;
      reviewThreads: { nodes: ({ comments: HtmlNodes } | null)[] } | null;
    } | null;
  } | null;
};

/** An upload's signed link where GitHub's HTML puts one: an `<img>`/`<video>` src or an `<a>` href. */
const SIGNED =
  /\b(?:src|href)="(https:\/\/private-user-images\.githubusercontent\.com\/\d+\/\d+-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.[A-Za-z0-9]+\?[^"\s<>]*)"/gi;

/**
 * Each upload's signed URL in GitHub's HTML, by its id (lowercase). Only attributes count: the
 * same address written as text (in a code block, say) is not a link GitHub signed. Pure.
 */
export function signedUrls(html: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const m of html.matchAll(SIGNED)) {
    const id = m[2]!.toLowerCase();
    if (!found.has(id)) found.set(id, m[1]!.replaceAll("&amp;", "&"));
  }
  return found;
}

/** Reads one PR's uploads: their signed URLs by id; null when the PR isn't there. */
export async function readUploads(
  gh: Runner,
  repo: string,
  number: number,
  now: number,
): Promise<{ urls: Map<string, string> | null; budget: Budget | null }> {
  const [owner, name] = repo.split("/") as [string, string];
  const { data, budget } = await graphql<UploadsData>(
    gh,
    UPLOADS_QUERY,
    { owner, name, number },
    now,
  );
  const pr = data.repository?.pullRequest;
  if (!pr) return { urls: null, budget };
  const html = [
    pr.bodyHTML,
    ...(pr.comments?.nodes ?? []).map((n) => n?.bodyHTML ?? ""),
    ...(pr.reviews?.nodes ?? []).map((n) => n?.bodyHTML ?? ""),
    ...(pr.reviewThreads?.nodes ?? []).flatMap((t) =>
      (t?.comments?.nodes ?? []).map((n) => n?.bodyHTML ?? ""),
    ),
  ].join("\n");
  return { urls: signedUrls(html), budget };
}
