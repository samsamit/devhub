// The browser's side of a PR's media (pr-media.md 6): pulls.media's bytes as a `blob:` URL of
// the type read from them, shared by every place that shows the same medium. The last 40 read
// are kept; one no part shows is revoked when it drops out.

import { callVerb, errorText } from "@dev-hub/core/client";
import { useCallback, useEffect, useState } from "react";
import { projectOn } from "./detail-data.ts";

type Media = { type: string; size: number; data: string };
export type Medium = { url: string; video: boolean };
export type MediaState =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "ready"; medium: Medium }
  | { state: "error"; message: string };

const KEPT = 40;
type Entry = { read: Promise<Medium>; medium?: Medium; users: number };
const entries = new Map<string, Entry>();

function drop() {
  for (const [key, entry] of entries) {
    if (entries.size <= KEPT) break;
    if (entry.users > 0) continue;
    entries.delete(key);
    if (entry.medium) URL.revokeObjectURL(entry.medium.url);
  }
}

/** The entry for `key`, read now if it isn't kept, counted as used by one more part. */
function use(key: string, input: { projectId: string; number: number; url: string }): Entry {
  let entry = entries.get(key);
  if (entry) {
    entries.delete(key);
    entries.set(key, entry);
  } else {
    const made: Entry = { users: 0, read: null as never };
    made.read = callVerb<Media>("pulls.media", input).then((m) => {
      const bytes = Uint8Array.from(atob(m.data), (c) => c.charCodeAt(0));
      const medium = {
        url: URL.createObjectURL(new Blob([bytes], { type: m.type })),
        video: m.type.startsWith("video/"),
      };
      made.medium = medium;
      // Dropped while it was read, and nobody shows it: its URL would never be revoked.
      if (entries.get(key) !== made && made.users === 0) URL.revokeObjectURL(medium.url);
      return medium;
    });
    // A failed read is forgotten, so Try again reads again.
    made.read.catch(() => entries.get(key) === made && entries.delete(key));
    entries.set(key, made);
    entry = made;
  }
  entry.users++;
  drop();
  return entry;
}

/** Done with an entry: once no part shows it, it may drop out (and be revoked). */
function release(entry: Entry) {
  entry.users--;
  if (entry.users === 0 && entry.medium && ![...entries.values()].includes(entry)) {
    URL.revokeObjectURL(entry.medium.url);
  }
  drop();
}

/**
 * One medium of a PR, read once `wanted` (near the view); Try again after a failure. A medium
 * already read shows at once, and counts as in use while it shows.
 */
export function usePrMedia(
  repo: string,
  number: number,
  url: string,
  wanted: boolean,
): MediaState & { retry: () => void } {
  const key = `${repo}#${number} ${url}`;
  const [state, setState] = useState<MediaState>(() => {
    const medium = entries.get(key)?.medium;
    return medium ? { state: "ready", medium } : { state: "idle" };
  });
  const [attempt, setAttempt] = useState(0);
  const kept = entries.get(key)?.medium !== undefined;
  useEffect(() => {
    if (!wanted && !kept) return;
    const projectId = projectOn(repo);
    if (!projectId) {
      setState({ state: "error", message: `No project here pushes to ${repo} any more.` });
      return;
    }
    let live = true;
    const entry = use(key, { projectId, number, url });
    if (entry.medium) setState({ state: "ready", medium: entry.medium });
    else setState({ state: "loading" });
    entry.read.then(
      (medium) => live && setState({ state: "ready", medium }),
      (error: unknown) => live && setState({ state: "error", message: errorText(error) }),
    );
    return () => {
      live = false;
      release(entry);
    };
  }, [key, repo, number, url, wanted, kept, attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { ...state, retry };
}
