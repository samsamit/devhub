// The view's side of a page's frame (ADR 0003), kept pure for tests: which
// messages it trusts, which links it opens, and the randoms each render uses.

import type { FrameMessage, SectionBox } from "../template.ts";

/** Tallest a page's frame grows, in CSS pixels. */
export const MAX_HEIGHT = 200_000;

/** Random hex for a render's nonce and token. */
export function randomHex(bytes = 16): string {
  const values = crypto.getRandomValues(new Uint8Array(bytes));
  return [...values].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The message, when it comes from this render's frame (its window and token)
 * and has a known shape; null for anything else. `leaving` needs the token only.
 */
export function acceptMessage(
  event: { source: unknown; data: unknown },
  frame: unknown,
  token: string,
): FrameMessage | null {
  const d = event.data as Record<string, unknown> | null;
  if (typeof d !== "object" || d === null || d.dh !== token) return null;
  // Sent while its document unloads, it arrives from a window that is gone, so
  // its source no longer matches; the render's token alone proves it, and all
  // it can cause is a redraw.
  if (d.type === "leaving") return { type: "leaving" };
  if (frame === null || frame === undefined || event.source !== frame) return null;
  if (d.type === "height" && typeof d.height === "number" && Number.isFinite(d.height)) {
    return { type: "height", height: Math.min(MAX_HEIGHT, Math.max(0, Math.round(d.height))) };
  }
  if (d.type === "anchor" && typeof d.top === "number" && Number.isFinite(d.top)) {
    return { type: "anchor", top: Math.min(MAX_HEIGHT, Math.max(0, Math.round(d.top))) };
  }
  if (d.type === "link" && typeof d.url === "string" && d.url.length <= 4000) {
    return { type: "link", url: d.url };
  }
  if (d.type === "sections" && Array.isArray(d.boxes) && d.boxes.length <= 500) {
    const boxes = d.boxes.flatMap((b: unknown): SectionBox[] => {
      const box = b as Record<string, unknown> | null;
      if (!box || typeof box.anchor !== "string" || !/^[\w-]{1,80}$/.test(box.anchor)) return [];
      const n = (v: unknown) =>
        typeof v === "number" && Number.isFinite(v) ? Math.min(MAX_HEIGHT, Math.max(0, v)) : null;
      const [top, left, width, height] = [n(box.top), n(box.left), n(box.width), n(box.height)];
      if (top === null || left === null || width === null || height === null) return [];
      return [{ anchor: box.anchor, top, left, width, height }];
    });
    return { type: "sections", boxes };
  }
  return null;
}

/**
 * The link as a URL to open in a new tab: http, https or mailto, and never
 * dev-hub's own address (`appOrigin`); null otherwise.
 */
export function safeLinkUrl(url: string, appOrigin: string): string | null {
  try {
    const parsed = new URL(url);
    if (!["http:", "https:", "mailto:"].includes(parsed.protocol)) return null;
    return parsed.origin === appOrigin ? null : parsed.href;
  } catch {
    return null;
  }
}

/**
 * The agent's HTML without what moves a frame on its own (`<meta http-equiv>`,
 * refresh among them) or changes its links' base (`<base>`). Parsed inert by
 * DOMParser in dev-hub's page: nothing in it runs or loads. DOMParser parses
 * with scripting off and the frame with it on, and the two read `<noscript>`
 * differently (its content is markup in one and text in the other), so a
 * `noscript` could smuggle a meta past this: noscript goes too (the frame
 * never shows it). The navigation guard in PageFrame stays for anything this
 * misses.
 */
export function withoutNavigation(
  html: string,
  options: {
    /** The page's stored files (T-98): `src` and `poster` = `files/<name>` point at them. */
    files?: readonly { name: string; url: string }[];
    /** dev-hub's address the files are loaded from (`filesBase`). */
    filesBase?: string;
    parser?: DOMParser;
  } = {},
): string {
  const parser = options.parser ?? new DOMParser();
  const doc = parser.parseFromString(`<!doctype html><body>${html}`, "text/html");
  for (const el of doc.querySelectorAll("meta[http-equiv], base, noscript")) el.remove();
  // A declarative shadow root would hide its markup from every rule here: kept inert.
  for (const el of doc.querySelectorAll("template[shadowrootmode], template[shadowroot]")) {
    el.removeAttribute("shadowrootmode");
    el.removeAttribute("shadowroot");
  }
  if (options.filesBase) resolveFiles(doc, options.files ?? [], options.filesBase);
  // No sound starts by itself: a player keeps autoplay only when muted, and every
  // player but a muted autoplay gets controls, so none is left that can't be played.
  for (const el of doc.querySelectorAll("video, audio")) {
    const muted = el.hasAttribute("muted");
    if (!muted) el.removeAttribute("autoplay");
    if (!(muted && el.hasAttribute("autoplay"))) el.setAttribute("controls", "");
  }
  return doc.body.innerHTML;
}

/**
 * Points `files/<name>` references at the stored files; where the page has no
 * such file, says so in place (a poster just goes), so a typo shows rather than
 * a broken image.
 */
function resolveFiles(
  doc: Document,
  files: readonly { name: string; url: string }[],
  base: string,
): void {
  const byName = new Map(files.map((f) => [f.name, f.url]));
  for (const [selector, attr] of MEDIA_REFERENCES) {
    for (const el of doc.querySelectorAll(selector)) {
      const name = /^(?:\.\/)?files\/(.+)$/.exec(el.getAttribute(attr) ?? "")?.[1];
      if (name === undefined) continue;
      const url = byName.get(name);
      if (url) {
        el.setAttribute(attr, base + url);
      } else if (attr === "poster") {
        el.removeAttribute("poster");
      } else {
        const shown = el.localName === "source" ? (el.closest("video, audio") ?? el) : el;
        const note = doc.createElement("p");
        note.className = "warn";
        note.textContent = `files/${name} isn't attached to this page.`;
        shown.replaceWith(note);
      }
    }
  }
}

/** Where a page refers to a stored file: the element and its attribute. */
const MEDIA_REFERENCES = [
  ["img[src]", "src"],
  ["video[src]", "src"],
  ["video[poster]", "poster"],
  ["audio[src]", "src"],
  ["source[src]", "src"],
] as const;

/**
 * dev-hub's address a page's frame loads files from (none but over http):
 * always `localhost` and the app's port, since a CSP source with an IP-address host may not match
 * (the app may be open on 127.0.0.1 or [::1]); the server takes either.
 */
export function filesBase(location: { port: string; protocol: string }): string | undefined {
  // Over https an http load would be mixed content: dev-hub serves http on loopback only.
  if (location.protocol !== "http:") return undefined;
  return `http://localhost:${location.port || "80"}`;
}
