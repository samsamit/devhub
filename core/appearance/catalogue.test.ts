// The catalogue and core/ui/theme.css hold the same tokens and values (ADR
// 0010): theme.css paints the app before any appearance applies, and the
// catalogue is what the verbs, the derivation and Settings know.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { COLOUR_TOKENS, NEUTRAL } from "./catalogue.ts";
import { formatColour, parseColour } from "./colour.ts";

const css = readFileSync(join(import.meta.dirname, "../ui/theme.css"), "utf8");

function block(selector: string): Map<string, string> {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, selector).toBeGreaterThan(-1);
  const body = css.slice(start, css.indexOf("\n}", start));
  return new Map([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}

/** Variables theme.css sets per mode that are not colour tokens. */
const NOT_COLOURS = new Set(["radius", "shadow-strength"]);

describe.each([
  ["light", ":root", NEUTRAL.light],
  ["dark", ".dark", NEUTRAL.dark],
] as const)("%s mode", (_mode, selector, values) => {
  const declared = block(selector);

  it("declares every colour token with the catalogue's value", () => {
    for (const { name } of COLOUR_TOKENS) {
      expect(declared.get(name), name).toBe(values[name] ?? undefined);
    }
  });

  it("declares no colour the catalogue doesn't know", () => {
    const known = new Set(COLOUR_TOKENS.map((t) => t.name));
    for (const name of declared.keys()) {
      if (!NOT_COLOURS.has(name)) expect(known.has(name), name).toBe(true);
    }
  });

  it("writes each value as the colour module does", () => {
    for (const [name, value] of Object.entries(values)) {
      if (value === null) continue;
      const parsed = parseColour(value);
      expect(parsed, name).not.toBeNull();
      expect(formatColour(parsed!), name).toBe(value);
    }
  });
});

it("maps every colour token to a Tailwind colour", () => {
  // The shadow colour is used by --shadow-*, not as a colour utility.
  for (const { name, group } of COLOUR_TOKENS) {
    if (NEUTRAL.light[name] === null || group === "shadow") continue;
    expect(css, name).toContain(`--color-${name}: var(--${name});`);
  }
});
