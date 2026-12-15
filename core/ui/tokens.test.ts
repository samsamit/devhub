// Status text must stay readable (WCAG AA, 4.5:1) on every surface it sits
// on, in light and dark. Checked once here instead of by eye in screenshots.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";

const css = readFileSync(join(import.meta.dirname, "theme.css"), "utf8");
const TONES = ["success", "warning", "danger", "info", "waiting", "neutral"];

function block(selector: string): Map<string, string> {
  const start = css.indexOf(`${selector} {`);
  const body = css.slice(start, css.indexOf("}", start));
  return new Map([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}

/** Relative luminance of an `oklch(L C H)` colour (opaque only). */
function luminance(value: string): number {
  const m = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(value);
  if (!m) throw new Error(`not an opaque oklch colour: ${value}`);
  const [l, c, h] = [Number(m[1]), Number(m[2]), (Number(m[3]) * Math.PI) / 180];
  const a = c * Math.cos(h);
  const b = c * Math.sin(h);
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  const r = clamp(4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_);
  const g = clamp(-1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_);
  const bl = clamp(-0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_);
  return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
}

const contrast = (x: string, y: string) => {
  const [a, b] = [luminance(x), luminance(y)].sort((p, q) => q - p);
  return (a! + 0.05) / (b! + 0.05);
};

describe.each([
  ["light", block(":root")],
  ["dark", new Map([...block(":root"), ...block(".dark")])],
])("status tones in %s mode", (_mode, vars) => {
  it.each(TONES)("%s text is readable on background, card and its soft fill", (tone) => {
    const text = vars.get(`status-${tone}`)!;
    for (const surface of ["background", "card", `status-${tone}-soft`]) {
      expect(contrast(text, vars.get(surface)!), `${tone} on ${surface}`).toBeGreaterThanOrEqual(
        4.5,
      );
    }
  });
});
