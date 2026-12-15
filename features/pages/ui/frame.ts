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
export function withoutNavigation(html: string, parser: DOMParser = new DOMParser()): string {
  const doc = parser.parseFromString(`<!doctype html><body>${html}`, "text/html");
  for (const el of doc.querySelectorAll("meta[http-equiv], base, noscript")) el.remove();
  return doc.body.innerHTML;
}
