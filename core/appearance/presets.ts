// The appearance's presets (docs/specs/appearance.md 5): each a few seeds per
// mode over Neutral, which is core/ui/theme.css itself. The rest of a preset
// comes from the derivation (derive.ts). Values are written as the colour
// module writes them (a test checks), mostly Tailwind's palette.

export const PRESET_IDS = [
  "neutral",
  "slate",
  "blue",
  "green",
  "violet",
  "rose",
  "warm",
  "high-contrast",
] as const;
export type PresetId = (typeof PRESET_IDS)[number];

export type Preset = {
  id: PresetId;
  label: string;
  description: string;
  light: Readonly<Record<string, string>>;
  dark: Readonly<Record<string, string>>;
};

export const PRESETS: readonly Preset[] = [
  {
    id: "neutral",
    label: "Neutral",
    description: "dev-hub's own greys with a near-black accent (light) or near-white (dark).",
    light: {},
    dark: {},
  },
  {
    id: "slate",
    label: "Slate",
    description: "Cool blue-grey surfaces and text.",
    light: {
      foreground: "oklch(0.129 0.042 264.695)",
      primary: "oklch(0.208 0.042 265.755)",
      sidebar: "oklch(0.984 0.003 247.858)",
    },
    dark: {
      background: "oklch(0.129 0.042 264.695)",
      foreground: "oklch(0.984 0.003 247.858)",
      primary: "oklch(0.929 0.013 255.508)",
      sidebar: "oklch(0.208 0.042 265.755)",
    },
  },
  {
    id: "blue",
    label: "Blue",
    description: "Neutral surfaces with a blue accent.",
    light: { primary: "oklch(0.546 0.245 262.881)" },
    dark: { primary: "oklch(0.623 0.214 259.815)" },
  },
  {
    id: "green",
    label: "Green",
    description: "Neutral surfaces with a green accent.",
    light: { primary: "oklch(0.527 0.154 150.069)" },
    dark: { primary: "oklch(0.723 0.219 149.579)" },
  },
  {
    id: "violet",
    label: "Violet",
    description: "Neutral surfaces with a violet accent.",
    light: { primary: "oklch(0.541 0.281 293.009)" },
    dark: { primary: "oklch(0.606 0.25 292.717)" },
  },
  {
    id: "rose",
    label: "Rose",
    description: "Neutral surfaces with a rose accent.",
    light: { primary: "oklch(0.514 0.222 16.935)" },
    dark: { primary: "oklch(0.645 0.246 16.439)" },
  },
  {
    id: "warm",
    label: "Warm",
    description: "Stone surfaces and an orange accent.",
    light: {
      background: "oklch(0.987 0.008 75)",
      foreground: "oklch(0.216 0.006 56.043)",
      primary: "oklch(0.553 0.195 38.402)",
    },
    dark: {
      background: "oklch(0.147 0.004 49.25)",
      foreground: "oklch(0.985 0.001 106.423)",
      primary: "oklch(0.705 0.213 47.604)",
      sidebar: "oklch(0.216 0.006 56.043)",
    },
  },
  {
    id: "high-contrast",
    label: "High contrast",
    description: "Black and white, with stronger lines and muted text.",
    light: {
      foreground: "oklch(0 0 0)",
      primary: "oklch(0 0 0)",
      "muted-foreground": "oklch(0.4 0 0)",
      border: "oklch(0.55 0 0)",
      input: "oklch(0.55 0 0)",
      ring: "oklch(0.3 0 0)",
    },
    dark: {
      background: "oklch(0 0 0)",
      foreground: "oklch(1 0 0)",
      primary: "oklch(1 0 0)",
      "muted-foreground": "oklch(0.82 0 0)",
      border: "oklch(1 0 0 / 40%)",
      input: "oklch(1 0 0 / 50%)",
      ring: "oklch(0.82 0 0)",
    },
  },
];

export const presetOf = (id: PresetId): Preset => PRESETS.find((p) => p.id === id)!;
