// Font stacks for the appearance (docs/specs/appearance.md 4). dev-hub writes
// every stack itself: an installed family is checked against FAMILY_PATTERN
// (document.ts) and quoted here, a bundled font is named by its fixed label,
// and the fallback stacks are Tailwind's own.

import { BUNDLED_FONTS, FAMILY_PATTERN, type Font } from "./document.ts";

/** FAMILY_PATTERN's source, for a browser field's own check. */
export const FAMILY_PATTERN_SOURCE = FAMILY_PATTERN.source;

/** Tailwind's default stacks, which the system choice keeps. */
export const SYSTEM_STACKS = {
  sans: 'ui-sans-serif, system-ui, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"',
  mono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
} as const;

/** The family name a bundled font is registered under (its @font-face). */
export const bundledFamily = (id: string) =>
  `dev-hub ${BUNDLED_FONTS.find((f) => f.id === id)!.label}`;

/** A font's CSS stack: the font first, then the system stack of its kind. */
export function fontStack(font: Font, kind: "sans" | "mono"): string {
  const fallback = SYSTEM_STACKS[kind];
  if (font.kind === "system") return fallback;
  if (font.kind === "bundled") return `"${bundledFamily(font.id)}", ${fallback}`;
  if (!FAMILY_PATTERN.test(font.family)) return fallback;
  return `"${font.family}", ${fallback}`;
}

/** One file of a bundled font: a key the server serves it under, and the weights it covers. */
export type FontFace = {
  /** `/api/fonts/<key>.woff2`; letters, digits and `-` only. */
  key: string;
  /** The npm module path of the woff2 (Latin only: about 40 to 50 KB each). */
  module: string;
  /** A variable font's range ("100 900") or one weight ("400"). */
  weight: string;
};

/** The files of each bundled font, from @fontsource (OFL-1.1). */
export const BUNDLED_FACES: Readonly<Record<string, readonly FontFace[]>> = {
  inter: [
    {
      key: "inter",
      module: "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2",
      weight: "100 900",
    },
  ],
  "ibm-plex-sans": [
    {
      key: "ibm-plex-sans",
      module: "@fontsource-variable/ibm-plex-sans/files/ibm-plex-sans-latin-wght-normal.woff2",
      weight: "100 700",
    },
  ],
  "source-serif-4": [
    {
      key: "source-serif-4",
      module: "@fontsource-variable/source-serif-4/files/source-serif-4-latin-wght-normal.woff2",
      weight: "200 900",
    },
  ],
  "jetbrains-mono": [
    {
      key: "jetbrains-mono",
      module: "@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2",
      weight: "100 800",
    },
  ],
  "ibm-plex-mono": [
    {
      key: "ibm-plex-mono-400",
      module: "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2",
      weight: "400",
    },
    {
      key: "ibm-plex-mono-700",
      module: "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-700-normal.woff2",
      weight: "700",
    },
  ],
};

/** Every bundled file by its key, for the server's route. */
export const FACE_BY_KEY: ReadonlyMap<string, FontFace> = new Map(
  Object.values(BUNDLED_FACES)
    .flat()
    .map((f) => [f.key, f]),
);

/** The bundled fonts an appearance uses, by id, each once. */
export function bundledInUse(fonts: readonly (Font | null)[]): string[] {
  return [...new Set(fonts.flatMap((f) => (f?.kind === "bundled" ? [f.id] : [])))];
}

/** `@font-face` rules for the bundled fonts in use; `src` names each file's URL. */
export function fontFaces(ids: readonly string[], src: (face: FontFace) => string): string {
  return ids
    .flatMap((id) =>
      (BUNDLED_FACES[id] ?? []).map(
        (face) =>
          `@font-face { font-family: "${bundledFamily(id)}"; src: ${src(face)} format("woff2"); ` +
          `font-weight: ${face.weight}; font-style: normal; font-display: swap; }`,
      ),
    )
    .join("\n");
}
