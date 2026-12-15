// A page as a file (T-52): pages live in SQLite (store.ts), so Show in Finder
// writes the current revision to $DEV_HUB_HOME/pages/<project>/<id>.html and
// reveals that. The file is written only when the person asks for it; once
// there, every save rewrites it and deleting the page removes it, so the file
// the person found never goes stale. A standalone document in dev-hub's light
// look, under a policy that runs no scripts (ADR 0003), like the pane's.

import { lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { devHubHome } from "@dev-hub/core";
import type { Page } from "./contract.ts";
import { PAGE_BASE_CSS } from "./template.ts";

/** `$DEV_HUB_HOME/pages` (default `~/.dev-hub/pages`). */
const exportsDir = () => join(resolve(devHubHome()), "pages");

/** Ids that are safe as one path segment; others get no file. */
const SAFE = /^[A-Za-z0-9_-]{1,128}$/;

/** Where a page's file is, or null for an id that can't be a file name. */
export function exportPath(projectId: string, id: string): string | null {
  if (!SAFE.test(projectId) || !SAFE.test(id)) return null;
  return join(exportsDir(), projectId, `${id}.html`);
}

/** No scripts, no requests: styles and data: images alone. */
const CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "img-src data:",
  "font-src data:",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

/** dev-hub's light tokens, standing in for the app's resolved ones. */
const TOKENS: Record<string, string> = {
  background: "#ffffff",
  foreground: "#18181b",
  card: "#ffffff",
  "card-foreground": "#18181b",
  muted: "#f4f4f5",
  "muted-foreground": "#71717a",
  border: "#e4e4e7",
  primary: "#18181b",
  "primary-foreground": "#fafafa",
  accent: "#f4f4f5",
  "status-success": "#16a34a",
  "status-success-soft": "#dcfce7",
  "status-warning": "#d97706",
  "status-warning-soft": "#fef3c7",
  "status-danger": "#dc2626",
  "status-danger-soft": "#fee2e2",
  "status-info": "#2563eb",
  "status-info-soft": "#dbeafe",
  "status-waiting": "#7c3aed",
  "status-waiting-soft": "#ede9fe",
  "status-neutral": "#71717a",
  "status-neutral-soft": "#f4f4f5",
  "chart-1": "#2563eb",
  "chart-2": "#16a34a",
  "chart-3": "#d97706",
  "chart-4": "#7c3aed",
  "chart-5": "#db2777",
  "diff-added": "#dcfce7",
  "diff-added-foreground": "#166534",
  "diff-removed": "#fee2e2",
  "diff-removed-foreground": "#991b1b",
  radius: "0.5rem",
};

/**
 * The page's HTML without what could take a browser elsewhere when the file is
 * opened: a `<meta http-equiv>` (refresh), `<base>` and `<link>` (prefetch),
 * which CSP doesn't stop. The pane's frame drops meta and base too (ui/frame.ts). Each
 * tag is renamed rather than cut, so a tag the pattern misreads stays inert.
 */
export function withoutNavigation(html: string): string {
  return html
    .replace(/<(\/?)(meta|base|link)\b/gi, "<$1x-dropped-$2")
    .replace(/(<[^>]*?)\bhttp-equiv\s*=/gi, "$1data-dropped=");
}

const escapeHtml = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** The page's file: its current revision as a standalone document. */
export function exportDocument(page: Page): string {
  const vars = Object.entries(TOKENS)
    .map(([k, v]) => `--${k}: ${v};`)
    .join(" ");
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${CSP}">` +
    `<title>${escapeHtml(page.title)}</title>` +
    `<!-- A dev-hub page, revision ${page.revision}. dev-hub rewrites this file when the ` +
    `page changes and removes it with the page; edits here don't reach dev-hub. -->` +
    `<style>:root { ${vars} color-scheme: light; }\n${PAGE_BASE_CSS}</style>` +
    `</head><body>${withoutNavigation(page.html)}</body></html>`
  );
}

/**
 * Writes through a file beside it and a rename, so a reader never sees half a
 * document and a symlink planted at the path is replaced, not written through.
 */
function writeFile(path: string, page: Page): void {
  const temp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, exportDocument(page), { flag: "w", mode: 0o600 });
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** Writes the page's file and returns its path. */
export function writeExport(page: Page): string {
  const path = exportPath(page.projectId, page.id);
  if (!path) throw new Error(`page "${page.id}" can't be kept as a file`);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFile(path, page);
  return path;
}

/** Rewrites the page's file when it has one; best-effort, so a save never fails on it. */
export function syncExport(page: Page): void {
  const path = exportPath(page.projectId, page.id);
  if (!path) return;
  try {
    // Only a file pages.reveal wrote: a symlink or anything else there is left alone.
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return;
    writeFile(path, page);
  } catch (error) {
    console.warn(`dev-hub: couldn't update ${path}:`, (error as Error).message);
  }
}

/** Removes a page's file, or with no id the project's folder of them; best-effort. */
export function removeExport(projectId: string, id?: string): void {
  const path = id
    ? exportPath(projectId, id)
    : SAFE.test(projectId)
      ? join(exportsDir(), projectId)
      : null;
  if (!path) return;
  try {
    rmSync(path, { recursive: true, force: true });
  } catch (error) {
    console.warn(`dev-hub: couldn't remove ${path}:`, (error as Error).message);
  }
}
