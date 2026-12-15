// The appearance document (docs/specs/appearance.md 5, ADR 0010): what a
// person or agent set over a preset. Strict: a name outside the catalogue is
// refused. Colours are checked here and stored in the colour module's own
// words (`canonical`), never as the caller wrote them. No transforms: verb
// inputs must stay representable as JSON Schema for the tools.

import { z } from "zod";
import { COLOUR_TOKEN_NAMES } from "./catalogue.ts";
import { formatColour, parseColour } from "./colour.ts";
import { PRESET_IDS } from "./presets.ts";

const COLOUR_HELP =
  "A colour: oklch(L C H), oklab(), #rgb, #rrggbb, rgb(), hsl() or transparent, alpha allowed " +
  "(e.g. oklch(0.55 0.2 260 / 80%)). Stored as oklch.";

export const ColourValue = z
  .string()
  .max(120)
  .refine((v) => parseColour(v) !== null, { message: COLOUR_HELP })
  .describe(COLOUR_HELP);

export const ColourName = z
  .enum(COLOUR_TOKEN_NAMES as [string, ...string[]])
  .describe("A colour token, as hub.appearance's catalogue lists it.");

/** The colours one mode sets, by token. */
export const ModeColours = z.partialRecord(ColourName, ColourValue);

export const BUNDLED_FONTS = [
  { id: "inter", label: "Inter", kind: "sans" },
  { id: "ibm-plex-sans", label: "IBM Plex Sans", kind: "sans" },
  { id: "source-serif-4", label: "Source Serif 4", kind: "serif" },
  { id: "jetbrains-mono", label: "JetBrains Mono", kind: "mono" },
  { id: "ibm-plex-mono", label: "IBM Plex Mono", kind: "mono" },
] as const;
export type BundledFontId = (typeof BUNDLED_FONTS)[number]["id"];

/** An installed font's family name: letters, digits, spaces, `.`, `_` and `-`. */
export const FAMILY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;

export const Font = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("system") }).strict(),
    z
      .object({
        kind: z.literal("bundled"),
        id: z.enum(BUNDLED_FONTS.map((f) => f.id) as [BundledFontId, ...BundledFontId[]]),
      })
      .strict(),
    z
      .object({
        kind: z.literal("installed"),
        family: z
          .string()
          .regex(FAMILY_PATTERN)
          .refine((v) => v.trim() === v && !/\s{2}/.test(v))
          .describe("The family name as the computer lists it, e.g. Menlo."),
      })
      .strict(),
  ])
  .describe(
    "A font: system (dev-hub's default stack), bundled (one dev-hub ships, by id) or " +
      "installed (a font on this computer, by family name). dev-hub adds the fallback stack.",
  );
export type Font = z.infer<typeof Font>;

export const THEME_MODES = ["system", "light", "dark"] as const;
export const DENSITIES = ["compact", "default", "comfortable"] as const;
export const SHADOWS = ["none", "subtle", "default", "strong"] as const;

const CodeColours = z
  .enum(["github", "theme"])
  .describe("Code syntax colours: GitHub's, or derived from the theme's accent and tones.");
const Radius = z
  .number()
  .min(0)
  .max(1.5)
  .describe("Corner radius in rem, 0 to 1.5 (default 0.625).");
const HeadingWeight = z.literal([500, 600, 700]).describe("Heading weight: 500, 600 or 700.");
const TextSize = z
  .number()
  .int()
  .min(13)
  .max(18)
  .describe("The root text size in px, 13 to 18 (default 16): scales the whole UI.");
const Density = z.enum(DENSITIES).describe("Spacing: compact, default or comfortable.");
const Shadow = z.enum(SHADOWS).describe("Shadow strength.");
const ScrollbarWidth = z.enum(["thin", "auto"]).describe("Scrollbar width.");

/** The scalar tokens; each optional, its default in `SCALAR_DEFAULTS` (derive.ts). */
export const SCALAR_NAMES = [
  "codeColours",
  "radius",
  "fontSans",
  "fontMono",
  "fontHeading",
  "headingWeight",
  "textSize",
  "density",
  "shadow",
  "scrollbarWidth",
] as const;
export type ScalarName = (typeof SCALAR_NAMES)[number];

const ThemeMode = z.enum(THEME_MODES).describe("Light, dark, or system (follow the computer).");
const Preset = z.enum(PRESET_IDS).describe("The preset the theme starts from.");

export const Appearance = z
  .object({
    preset: Preset,
    mode: ThemeMode,
    light: ModeColours.describe("Colours set for light mode, over the preset."),
    dark: ModeColours.describe("Colours set for dark mode, over the preset."),
    codeColours: CodeColours.optional(),
    radius: Radius.optional(),
    fontSans: Font.optional().describe("The UI font."),
    fontMono: Font.optional().describe("The code font."),
    fontHeading: Font.optional().describe("The heading font; unset: the UI font."),
    headingWeight: HeadingWeight.optional(),
    textSize: TextSize.optional(),
    density: Density.optional(),
    shadow: Shadow.optional(),
    scrollbarWidth: ScrollbarWidth.optional(),
  })
  .strict();
export type Appearance = z.infer<typeof Appearance>;

const PatchColours = z.partialRecord(ColourName, ColourValue.nullable());

/** Fields a change may set: a colour or scalar set to null goes back to its default. */
export const AppearancePatch = z
  .object({
    preset: Preset.optional().describe(
      "Start over from this preset: clears every colour set before (other fields stay).",
    ),
    mode: ThemeMode.optional(),
    light: PatchColours.optional().describe(
      "Light colours to set; null unpins one (it goes back to auto).",
    ),
    dark: PatchColours.optional().describe(
      "Dark colours to set; null unpins one (it goes back to auto).",
    ),
    codeColours: CodeColours.nullable().optional(),
    radius: Radius.nullable().optional(),
    fontSans: Font.nullable().optional().describe("The UI font; null: the system stack."),
    fontMono: Font.nullable().optional().describe("The code font; null: the system stack."),
    fontHeading: Font.nullable().optional().describe("The heading font; null: the UI font."),
    headingWeight: HeadingWeight.nullable().optional(),
    textSize: TextSize.nullable().optional(),
    density: Density.nullable().optional(),
    shadow: Shadow.nullable().optional(),
    scrollbarWidth: ScrollbarWidth.nullable().optional(),
  })
  .strict();
export type AppearancePatch = z.infer<typeof AppearancePatch>;

export const DEFAULT_APPEARANCE: Appearance = {
  preset: "neutral",
  mode: "system",
  light: {},
  dark: {},
};

const canonical = (value: string) => formatColour(parseColour(value)!);

const canonicalColours = (colours: Readonly<Record<string, string | undefined>>) =>
  Object.fromEntries(
    Object.entries(colours)
      .filter((e): e is [string, string] => typeof e[1] === "string")
      .map(([name, value]) => [name, canonical(value)]),
  );

/** A checked document with every colour re-written by the colour module. */
export function canonicalAppearance(doc: Appearance): Appearance {
  return { ...doc, light: canonicalColours(doc.light), dark: canonicalColours(doc.dark) };
}

/** `doc` with `patch` applied: a preset starts over, null clears, the rest sets. */
export function applyPatch(doc: Appearance, patch: AppearancePatch): Appearance {
  const base: Appearance = patch.preset
    ? { ...doc, preset: patch.preset, light: {}, dark: {} }
    : doc;
  const next: Record<string, unknown> = { ...base };
  if (patch.mode) next.mode = patch.mode;
  for (const mode of ["light", "dark"] as const) {
    const colours: Record<string, string | undefined> = { ...base[mode] };
    for (const [name, value] of Object.entries(patch[mode] ?? {})) {
      if (value === null || value === undefined) delete colours[name];
      else colours[name] = canonical(value);
    }
    next[mode] = colours;
  }
  for (const name of SCALAR_NAMES) {
    const value = patch[name];
    if (value === null) delete next[name];
    else if (value !== undefined) next[name] = value;
  }
  return Appearance.parse(next);
}
