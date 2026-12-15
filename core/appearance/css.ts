// The appearance as CSS (docs/specs/appearance.md 6): the one writer of the
// stylesheet `/api/appearance.css` serves and every window puts in its
// `<style id="dh-appearance">`. Pure. It writes only catalogue names, values
// the colour module wrote and fixed strings; fonts come from fontStack.
//
// Selectors carry one more type (`html:root`, `html.dark`) than theme.css's,
// so the appearance wins whichever loads last. The mode is in the CSS too, so
// the page paints in it before any script runs: a forced mode puts its colours
// on :root, and system mode adds the dark colours under the media query.

import { COLOUR_TOKEN_NAMES, type Mode } from "./catalogue.ts";
import type { Resolved } from "./derive.ts";
import { bundledInUse, fontFaces, fontStack } from "./fonts.ts";

const SPACING = { compact: "0.225rem", default: "0.25rem", comfortable: "0.275rem" } as const;
const SHADOW_STRENGTH = { none: "0", subtle: "0.5", default: "1", strong: "1.6" } as const;

/** The CSS-variable name the browser reads the mode from at start. */
export const MODE_VARIABLE = "--dh-mode";

/** A number as CSS writes it: up to four places. */
const n = (x: number) => String(Math.round(x * 10000) / 10000);

function colours(resolved: Resolved, mode: Mode): string {
  const values = resolved[mode].values;
  return COLOUR_TOKEN_NAMES.filter((t) => values[t])
    .map((t) => `--${t}: ${values[t]};`)
    .join(" ");
}

/** The stylesheet for a resolved appearance. */
export function appearanceCss(resolved: Resolved): string {
  const { scalars, mode } = resolved;
  const shared = [
    `${MODE_VARIABLE}: ${mode};`,
    `--radius: ${n(scalars.radius)}rem;`,
    `--spacing: ${SPACING[scalars.density]};`,
    `--shadow-strength: ${SHADOW_STRENGTH[scalars.shadow]};`,
    `--font-weight-semibold: ${scalars.headingWeight};`,
    // The system choice leaves Tailwind's own stacks in place.
    scalars.fontSans.kind === "system"
      ? ""
      : `--font-sans: ${fontStack(scalars.fontSans, "sans")};`,
    scalars.fontMono.kind === "system"
      ? ""
      : `--font-mono: ${fontStack(scalars.fontMono, "mono")};`,
    scalars.fontHeading ? `--font-heading: ${fontStack(scalars.fontHeading, "sans")};` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const light = colours(resolved, "light");
  const dark = colours(resolved, "dark");
  const rules: string[] = [];
  if (mode === "light") {
    rules.push(`html:root { ${shared} ${light} color-scheme: light; }`);
  } else if (mode === "dark") {
    rules.push(`html:root, html.dark { ${shared} ${dark} color-scheme: dark; }`);
  } else {
    rules.push(`html:root { ${shared} ${light} color-scheme: light; }`);
    rules.push(`html.dark { ${dark} color-scheme: dark; }`);
    rules.push(`@media (prefers-color-scheme: dark) { html:root { ${dark} color-scheme: dark; } }`);
  }
  // Unset, the browser's own text size (the person's setting there) stays.
  if (resolved.scalarsSet.includes("textSize"))
    rules.push(`html { font-size: ${scalars.textSize}px; }`);
  // Selection and scrollbars stay the browser's own until set.
  const set = (t: string) => resolved.light.values[t] || resolved.dark.values[t];
  if (set("selection") || set("selection-foreground")) {
    rules.push(
      "::selection { background-color: var(--selection, Highlight); color: var(--selection-foreground, HighlightText); }",
    );
  }
  if (set("scrollbar-thumb") || set("scrollbar-track")) {
    rules.push(
      "html { scrollbar-color: var(--scrollbar-thumb, color-mix(in oklab, currentColor 40%, transparent)) var(--scrollbar-track, transparent); }",
    );
  }
  if (scalars.scrollbarWidth === "thin") rules.push("html, html * { scrollbar-width: thin; }");
  const faces = fontFaces(
    bundledInUse([scalars.fontSans, scalars.fontMono, scalars.fontHeading]),
    (face) => `url("/api/fonts/${face.key}.woff2")`,
  );
  if (faces) rules.unshift(faces);
  // Headings take the heading font where one is set (Tailwind has no heading family),
  // in the base layer, so a heading's own utility class (font-mono) still wins.
  if (scalars.fontHeading) {
    rules.push("@layer base { h1, h2, h3, h4, h5, h6 { font-family: var(--font-heading); } }");
  }
  return `/* dev-hub appearance (docs/specs/appearance.md) */\n${rules.join("\n")}\n`;
}
