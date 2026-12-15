import { describe, expect, it } from "vite-plus/test";
import { NEUTRAL } from "./catalogue.ts";
import { appearanceCss } from "./css.ts";
import { resolveAppearance } from "./derive.ts";
import { DEFAULT_APPEARANCE, type Appearance } from "./document.ts";

const css = (extra: Partial<Appearance> = {}) =>
  appearanceCss(resolveAppearance({ ...DEFAULT_APPEARANCE, ...extra }));
const rule = (text: string, selector: string) => {
  const start = text.indexOf(`${selector} {`);
  return start < 0 ? "" : text.slice(start, text.indexOf("}", start));
};

describe("appearanceCss", () => {
  it("writes theme.css's own values for the default, light and dark, following the computer", () => {
    const out = css();
    expect(rule(out, "html:root")).toContain(`--background: ${NEUTRAL.light.background};`);
    expect(rule(out, "html.dark")).toContain(`--background: ${NEUTRAL.dark.background};`);
    expect(out).toContain("@media (prefers-color-scheme: dark) { html:root {");
    expect(rule(out, "html:root")).toContain("--dh-mode: system;");
    expect(rule(out, "html:root")).toContain("--radius: 0.625rem;");
    // Fonts, the text size, selection and scrollbars stay as they were.
    expect(out).not.toContain("--font-sans");
    expect(out).not.toContain("font-size");
    expect(out).not.toContain("::selection");
    expect(out).not.toContain("scrollbar");
    // Browser-default tokens aren't written.
    expect(out).not.toContain("--selection:");
  });

  it("puts a forced mode's colours on :root, so the page paints in it before any script", () => {
    const dark = css({ mode: "dark" });
    expect(rule(dark, "html:root, html.dark")).toContain(
      `--background: ${NEUTRAL.dark.background};`,
    );
    expect(dark).not.toContain("@media");
    const light = css({ mode: "light" });
    expect(rule(light, "html:root")).toContain(`--background: ${NEUTRAL.light.background};`);
    expect(light).not.toContain("html.dark");
  });

  it("writes the scalars it is given", () => {
    const out = css({
      radius: 0.25,
      density: "compact",
      shadow: "strong",
      textSize: 14,
      headingWeight: 700,
      scrollbarWidth: "thin",
      fontSans: { kind: "installed", family: "Avenir Next" },
      fontMono: { kind: "bundled", id: "jetbrains-mono" },
    });
    expect(out).toContain("--radius: 0.25rem;");
    expect(out).toContain("--spacing: 0.225rem;");
    expect(out).toContain("--shadow-strength: 1.6;");
    expect(out).toContain("html { font-size: 14px; }");
    expect(out).toContain("--font-weight-semibold: 700;");
    expect(out).toContain("html, html * { scrollbar-width: thin; }");
    expect(out).toContain('--font-sans: "Avenir Next", ui-sans-serif');
    expect(out).toContain('--font-mono: "dev-hub JetBrains Mono", ui-monospace');
  });

  it("styles selection and scrollbars only once set", () => {
    const out = css({ light: { selection: "#ffd700", "scrollbar-thumb": "#888" } });
    expect(out).toContain("::selection { background-color: var(--selection, Highlight)");
    expect(out).toContain("scrollbar-color: var(--scrollbar-thumb");
    expect(rule(out, "html:root")).toContain("--selection: oklch(");
  });

  it("holds nothing but declarations a stored document can't break out of", () => {
    const out = css({ light: { primary: "rgb(1 2 3 / 50%)" } });
    // Every rule opens and closes once; no value carries braces or semicolons of its own.
    expect(out.split("{").length).toBe(out.split("}").length);
    expect(out).toContain("--primary: oklch(");
  });
});

describe("bundled fonts (docs/specs/appearance.md 4)", () => {
  it("declares each bundled font in use from dev-hub's own route, once", () => {
    const out = css({
      fontSans: { kind: "bundled", id: "inter" },
      fontHeading: { kind: "bundled", id: "inter" },
      fontMono: { kind: "bundled", id: "ibm-plex-mono" },
    });
    expect(out.match(/@font-face/g)).toHaveLength(3);
    expect(out).toContain(
      'font-family: "dev-hub Inter"; src: url("/api/fonts/inter.woff2") format("woff2"); font-weight: 100 900;',
    );
    expect(out).toContain('url("/api/fonts/ibm-plex-mono-700.woff2")');
    expect(out).toContain(
      "@layer base { h1, h2, h3, h4, h5, h6 { font-family: var(--font-heading); } }",
    );
  });

  it("declares none for system and installed fonts", () => {
    expect(css({ fontSans: { kind: "installed", family: "Avenir Next" } })).not.toContain(
      "@font-face",
    );
  });
});
