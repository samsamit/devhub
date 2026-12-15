// dev-hub's bundled fonts for a page's frame (docs/specs/appearance.md 4): the
// frame loads nothing (ADR 0003), so each font the app uses is fetched once
// from dev-hub's own route and handed in as a `data:` woff2.

import { BUNDLED_FACES, BUNDLED_FONTS, bundledFamily } from "@dev-hub/core/client";
import type { PageFont } from "../template.ts";

/** How long a page waits for a font before it draws without it. */
export const FONT_WAIT_MS = 2000;

const cache = new Map<string, Promise<string | null>>();

async function dataUrl(key: string): Promise<string | null> {
  const res = await fetch(`/api/fonts/${key}.woff2`, { signal: AbortSignal.timeout(FONT_WAIT_MS) });
  if (!res.ok) return null;
  const bytes = new Uint8Array(await res.arrayBuffer());
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return `data:font/woff2;base64,${btoa(text)}`;
}

/** Whether the stacks name any bundled font (one the page must wait for). */
export const namesBundled = (stacks: readonly string[]) =>
  BUNDLED_FONTS.some((f) => stacks.some((s) => s.includes(`"${bundledFamily(f.id)}"`)));

/** The bundled fonts the stacks name (`"dev-hub Inter", …`), ready to embed. */
export async function pageFonts(stacks: readonly string[]): Promise<PageFont[]> {
  const ids = BUNDLED_FONTS.filter((f) =>
    stacks.some((s) => s.includes(`"${bundledFamily(f.id)}"`)),
  ).map((f) => f.id);
  const out: PageFont[] = [];
  for (const id of ids) {
    for (const face of BUNDLED_FACES[id] ?? []) {
      if (!cache.has(face.key))
        cache.set(
          face.key,
          dataUrl(face.key).catch(() => null),
        );
      const data = await cache.get(face.key)!;
      if (data) out.push({ family: bundledFamily(id), weight: face.weight, data });
      else cache.delete(face.key);
    }
  }
  return out;
}
