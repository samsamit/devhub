// Small pieces the Pull request tab shares: who did something, when, a GitHub text body,
// and the one rule for GitHub's links (https only; anything else shows as text).

import { Markdown, PAGE_COLUMN } from "@dev-hub/core/ui";
import { useMemo } from "react";
import type { Actor } from "../detail-types.ts";
import { ago } from "../match.ts";
import { prMedia } from "./media.tsx";
import { withMedia } from "./media-text.ts";

/** The PR page's column, centred in a wide pane: each tab's content but Files changed's tree and diffs. Its header and tab bar stay left (T-80). */
export const COLUMN = PAGE_COLUMN;
/** Files changed's column: the tree and the diffs, with room for about 100 characters a side when split. */
export const WIDE_COLUMN = "mx-auto w-full max-w-content-wide";

/** A GitHub URL when it is https, else null: nothing else ever becomes a link. */
export const safeUrl = (url: string | null | undefined): string | null =>
  url && /^https:\/\//i.test(url) ? url : null;

const exact = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** "3 hours ago", the exact time on hover. */
export function Time({ iso }: { iso: string | null }) {
  if (!iso) return null;
  return (
    <time dateTime={iso} title={exact(iso)}>
      {ago(iso, Date.now())}
    </time>
  );
}

/** A GitHub account by its login, in bold; "someone" when GitHub gave none (a deleted user). */
export function Who({ actor }: { actor: Actor }) {
  return (
    <span className="max-w-full min-w-0 truncate font-medium text-foreground" title={actor?.login}>
      {actor?.login ?? "someone"}
    </span>
  );
}

/**
 * A body written on GitHub: Markdown with no raw HTML (core's renderer drops it), its GitHub
 * images and videos shown (pr-media.md; other images as links), no live mentions, code that
 * grows with the page; "No description" when empty.
 */
export function GitHubText({ text, empty }: { text: string; empty?: string }) {
  const shown = useMemo(() => withMedia(text), [text]);
  if (!text.trim()) {
    return empty ? <p className="text-sm text-muted-foreground italic">{empty}</p> : null;
  }
  return <Markdown text={shown} page external media={prMedia} />;
}
