// Fonts on this computer (docs/specs/appearance.md 4). The list comes from
// queryLocalFonts where the browser has it (Chromium, after the person allows
// local fonts); a family typed by name is checked by measuring text in it
// against three fallbacks: an installed font draws at least one of them
// differently. Pure apart from the browser calls passed in.

export type FontCheck = "installed" | "missing" | "unknown";

/** Text whose width differs between almost any two fonts. */
const SAMPLE = "mmmmmmmmmmlli1WQ@#";
const FALLBACKS = ["monospace", "serif", "sans-serif"] as const;

export type Measure = (font: string) => number;

/** A canvas text measurer, or null where there is no canvas (tests, very old browsers). */
export function canvasMeasure(): Measure | null {
  if (typeof document === "undefined") return null;
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return null;
  return (font) => {
    context.font = font;
    return context.measureText(SAMPLE).width;
  };
}

/** Whether `family` is installed: it changes the width against some fallback. */
export function checkFamily(family: string, measure: Measure | null): FontCheck {
  if (!measure) return "unknown";
  const quoted = `"${family.replace(/["\\]/g, "")}"`;
  for (const fallback of FALLBACKS) {
    const base = measure(`32px ${fallback}`);
    if (measure(`32px ${quoted}, ${fallback}`) !== base) return "installed";
  }
  return "missing";
}

type LocalFont = { family: string };
type QueryLocalFonts = () => Promise<LocalFont[]>;

/** The browser's queryLocalFonts, where it has one. */
export const localFontsQuery = (): QueryLocalFonts | null => {
  const q = (globalThis as { queryLocalFonts?: QueryLocalFonts }).queryLocalFonts;
  return typeof q === "function" ? q.bind(globalThis) : null;
};

/** The computer's font families, each once, sorted; only names the appearance accepts. */
export async function localFamilies(query: QueryLocalFonts, pattern: RegExp): Promise<string[]> {
  const fonts = await query();
  return [...new Set(fonts.map((f) => f.family))]
    .filter((f) => pattern.test(f) && f.trim() === f && !/\s{2}/.test(f))
    .sort((a, b) => a.localeCompare(b));
}
