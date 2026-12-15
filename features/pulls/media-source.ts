// Which URLs in a PR's text are media dev-hub shows, and how each is read (pr-media.md 2).
// Pure and browser-safe: the verb reads by it, the view asks it which images to show. Anything
// it doesn't name stays a link.

/** How one media URL is read: an upload by its id, a file of the PR's repo, or anonymously. */
export type MediaSource =
  | { kind: "upload"; id: string }
  | { kind: "file"; repo: string; segments: string[] }
  | { kind: "anonymous"; url: string };

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const NAME = /^[A-Za-z0-9_.-]+$/;

/** A path's segments decoded, or null when one is empty, `.`, `..` or not decodable. */
function segmentsOf(parts: string[]): string[] | null {
  const out: string[] = [];
  for (const part of parts) {
    let s: string;
    try {
      s = decodeURIComponent(part);
    } catch {
      return null;
    }
    // `%` left after decoding once would be decoded again by someone: refused.
    if (!s || s === "." || s === ".." || /[\\/\0%]/.test(s)) return null;
    out.push(s);
  }
  return out;
}

const validName = (s: string | undefined): s is string =>
  !!s && NAME.test(s) && s !== "." && s !== "..";

/** A file of `owner/name` at `rest` (ref then path): the PR's own repo by gh, another anonymously. */
function fileOf(owner: string, name: string, rest: string[], repo: string): MediaSource | null {
  if (!validName(owner) || !validName(name)) return null;
  const segments = segmentsOf(rest);
  // A ref and at least one path segment.
  if (!segments || segments.length < 2) return null;
  if (`${owner}/${name}`.toLowerCase() === repo.toLowerCase()) {
    return { kind: "file", repo: `${owner}/${name}`, segments };
  }
  const path = segments.map(encodeURIComponent).join("/");
  return { kind: "anonymous", url: `https://raw.githubusercontent.com/${owner}/${name}/${path}` };
}

/**
 * How `url`, found in a PR of `repo`, is read; null when dev-hub doesn't show it (another
 * host, not https, a page rather than a file).
 */
export function mediaSource(url: string, repo: string): MediaSource | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase();
  const parts = u.pathname.split("/").slice(1);
  if (host === "github.com") {
    const upload =
      new RegExp(`^/user-attachments/assets/(${UUID})$`, "i").exec(u.pathname) ??
      new RegExp(`^/[^/]+/[^/]+/assets/\\d+/(${UUID})$`, "i").exec(u.pathname);
    if (upload) return { kind: "upload", id: upload[1]!.toLowerCase() };
    const [owner, name, how, ...rest] = parts;
    if (how === "raw") return fileOf(owner!, name!, rest, repo);
    if (how === "blob" && u.searchParams.get("raw") === "true") {
      return fileOf(owner!, name!, rest, repo);
    }
    return null;
  }
  if (host === "private-user-images.githubusercontent.com") {
    const m = new RegExp(`^/\\d+/\\d+-(${UUID})\\.[A-Za-z0-9]+$`, "i").exec(u.pathname);
    return m ? { kind: "upload", id: m[1]!.toLowerCase() } : null;
  }
  if (host === "raw.githubusercontent.com") {
    const [owner, name, ...rest] = parts;
    return fileOf(owner!, name!, rest, repo);
  }
  if (host === "user-images.githubusercontent.com") {
    return /^\/\d+\/[A-Za-z0-9._-]+$/.test(u.pathname)
      ? { kind: "anonymous", url: `https://user-images.githubusercontent.com${u.pathname}` }
      : null;
  }
  return null;
}

/** A link to a video file (its player shows under the line, pr-media.md 1). */
export const isVideoFile = (url: string): boolean => {
  try {
    return /\.(mp4|webm|mov)$/i.test(new URL(url).pathname);
  } catch {
    return false;
  }
};

/** The hosts an anonymous read, and each redirect it follows, may reach. */
export function mediaHost(url: string): boolean {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    return (
      u.protocol === "https:" &&
      !u.port &&
      !u.username &&
      !u.password &&
      (host === "github.com" || host.endsWith(".githubusercontent.com"))
    );
  } catch {
    return false;
  }
}

/**
 * What pulls.media says when a second read won't change it; the view offers Try again for
 * every other failure (GitHub unreachable, its limit). Shared, so the words can't drift apart.
 */
export const LASTING = {
  notMedia: "It's not an image or video dev-hub shows.",
  notShown: "That isn't a GitHub image or video dev-hub shows.",
  notInPr: "It isn't in this pull request's text.",
  folder: "It's a folder, not a file.",
  noFile: "GitHub has no such file (or the branch is gone).",
  offGitHub: "It was redirected off GitHub, so it isn't shown.",
  tooLarge: "It's too large to show here",
} as const;

/** Whether a failure's words are one a second read won't change. */
export const isLasting = (message: string): boolean =>
  Object.values(LASTING).some((words) => message.includes(words));
