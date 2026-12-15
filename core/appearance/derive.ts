// Resolving an appearance (docs/specs/appearance.md 3): Neutral, then the
// preset's seeds, then the document's, then the tokens derived from them. A
// derived token follows the seeds only when one of the tokens it is derived
// from was set (by the preset or the document) or derived itself, so an
// appearance that sets nothing is exactly core/ui/theme.css. A token set
// explicitly is pinned: it is never derived over.

import { COLOUR_TOKEN_NAMES, NEUTRAL, type Mode } from "./catalogue.ts";
import { contrast, formatColour, parseColour, type Oklch } from "./colour.ts";
import { DEFAULT_APPEARANCE, type Appearance, type Font, type ScalarName } from "./document.ts";
import { presetOf } from "./presets.ts";

/** Where a resolved token's value comes from. */
export type Origin = "default" | "preset" | "set" | "derived";

export type ResolvedMode = {
  values: Readonly<Record<string, string | null>>;
  origin: Readonly<Record<string, Origin>>;
};

export type Scalars = {
  codeColours: "github" | "theme";
  radius: number;
  fontSans: Font;
  fontMono: Font;
  fontHeading: Font | null;
  headingWeight: 500 | 600 | 700;
  textSize: number;
  density: "compact" | "default" | "comfortable";
  shadow: "none" | "subtle" | "default" | "strong";
  scrollbarWidth: "thin" | "auto";
};

export const SCALAR_DEFAULTS: Scalars = {
  codeColours: "github",
  radius: 0.625,
  fontSans: { kind: "system" },
  fontMono: { kind: "system" },
  fontHeading: null,
  headingWeight: 600,
  textSize: 16,
  density: "default",
  shadow: "default",
  scrollbarWidth: "auto",
};

export type Resolved = {
  mode: Appearance["mode"];
  light: ResolvedMode;
  dark: ResolvedMode;
  scalars: Scalars;
  /** Which scalars the document set (the rest are defaults). */
  scalarsSet: readonly ScalarName[];
};

/** A pseudo-input: on when the document asks for code colours from the theme. */
const CODE_THEME = "@code-theme";

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const NEUTRAL_CHROMA = 0.03;
const isNeutral = (c: Oklch) => c.c < NEUTRAL_CHROMA;
const ok = (l: number, c: number, h: number, alpha = 1): Oklch => ({
  l: clamp(l, 0, 1),
  c: Math.max(0, c),
  h,
  alpha,
});

/**
 * `colour` with its lightness moved, away from `backdrop`, until it reaches
 * `target` contrast on it (or the end of the scale). Hue and chroma stay.
 */
export function reachContrast(colour: Oklch, backdrop: Oklch, wanted: number): Oklch {
  // Aim a little above: values are rounded to four places when written.
  const target = wanted * 1.01;
  if (contrast(colour, backdrop) >= wanted) return colour;
  const darker = backdrop.l > 0.6;
  let lo = darker ? 0 : colour.l;
  let hi = darker ? colour.l : 1;
  // The far end itself may not reach it: take the end.
  const end = ok(darker ? 0 : 1, colour.c, colour.h, colour.alpha);
  if (contrast(end, backdrop) < target) return end;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    const passes = contrast(ok(mid, colour.c, colour.h, colour.alpha), backdrop) >= target;
    // Keep the lightness closest to the colour's own that still passes.
    if (darker) {
      if (passes) lo = mid;
      else hi = mid;
    } else if (passes) hi = mid;
    else lo = mid;
  }
  return ok(darker ? lo : hi, colour.c, colour.h, colour.alpha);
}

const parse = (value: string) => parseColour(value)!;

type Get = (token: string) => Oklch;
type Rule = {
  token: string;
  from: readonly string[];
  /** `codeTheme`: the document asks for code colours from the theme. */
  derive: (get: Get, mode: Mode, codeTheme: boolean) => Oklch | null;
};

/** The text end with the most contrast on `surface`, faintly in its hue. */
function textOn(surface: Oklch): Oklch {
  const c = Math.min(surface.c, 0.01);
  const light = ok(0.985, c, surface.h);
  const dark = ok(0.145, c, surface.h);
  return contrast(light, surface) >= contrast(dark, surface) ? light : dark;
}

/** A surface a step off the background, as shadcn's neutral offsets: light −, dark +. */
const step = (light: number, dark: number) => (get: Get, mode: Mode) => {
  const b = get("background");
  return ok(b.l + (mode === "light" ? light : dark), b.c, b.h);
};

/** A hue at a lightness that reads (4.5:1) on the code's backdrop, the background. */
const codeHue =
  (source: string, minChroma = 0.1) =>
  (get: Get) => {
    const s = get(source);
    return reachContrast(ok(s.l, Math.max(s.c, minChroma), s.h), get("background"), 4.5);
  };

const TONES = ["success", "warning", "danger", "info", "waiting", "neutral"] as const;

/** In order: a rule may read tokens resolved by the rules before it. */
const RULES: readonly Rule[] = [
  { token: "primary-foreground", from: ["primary"], derive: (get) => textOn(get("primary")) },
  {
    token: "ring",
    from: ["primary", "background"],
    derive: (get, mode) => {
      const p = get("primary");
      const b = get("background");
      if (isNeutral(p)) return ok(mode === "light" ? 0.708 : 0.556, 0, 0);
      // A focus indicator: 3:1 on the background (WCAG 1.4.11).
      return reachContrast(ok((p.l + b.l) / 2, p.c * 0.6, p.h), b, 3);
    },
  },
  { token: "sidebar-ring", from: ["ring"], derive: (get) => get("ring") },
  { token: "sidebar-primary", from: ["primary"], derive: (get) => get("primary") },
  {
    token: "sidebar-primary-foreground",
    from: ["primary-foreground"],
    derive: (get) => get("primary-foreground"),
  },
  { token: "card", from: ["background"], derive: step(0, 0.06) },
  { token: "popover", from: ["background"], derive: step(0, 0.06) },
  { token: "sidebar", from: ["background"], derive: step(-0.015, 0.06) },
  { token: "secondary", from: ["background"], derive: step(-0.03, 0.124) },
  { token: "muted", from: ["background"], derive: step(-0.03, 0.124) },
  { token: "accent", from: ["background"], derive: step(-0.03, 0.124) },
  { token: "sidebar-accent", from: ["background"], derive: step(-0.03, 0.124) },
  ...["card-foreground", "popover-foreground", "sidebar-foreground"].map((token): Rule => ({
    token,
    from: ["foreground"],
    derive: (get) => get("foreground"),
  })),
  ...[
    ["secondary-foreground", "secondary"],
    ["accent-foreground", "accent"],
    ["sidebar-accent-foreground", "sidebar-accent"],
  ].map(([token, surface]): Rule => ({
    token: token!,
    from: ["primary", "foreground", surface!],
    // shadcn: the accent's dark end on a light quiet fill, the text in dark mode.
    derive: (get, mode) =>
      mode === "light" && contrast(get("primary"), get(surface!)) >= 4.5
        ? get("primary")
        : get("foreground"),
  })),
  {
    token: "muted-foreground",
    from: ["foreground", "background", "muted"],
    derive: (get) => {
      const f = get("foreground");
      const b = get("background");
      const mixed = ok(f.l + (b.l - f.l) * 0.45, f.c + (b.c - f.c) * 0.45, f.c >= b.c ? f.h : b.h);
      return reachContrast(mixed, get("muted"), 4.5);
    },
  },
  {
    token: "border",
    from: ["background", "foreground"],
    derive: (get, mode) => {
      if (mode === "dark") {
        const f = get("foreground");
        return ok(f.l, f.c, f.h, 0.1);
      }
      const b = get("background");
      return ok(b.l - 0.078, b.c, b.h);
    },
  },
  {
    token: "input",
    from: ["background", "foreground"],
    derive: (get, mode) => {
      if (mode === "dark") {
        const f = get("foreground");
        return ok(f.l, f.c, f.h, 0.15);
      }
      return get("border");
    },
  },
  { token: "sidebar-border", from: ["border"], derive: (get) => get("border") },
  ...TONES.map((tone): Rule => ({
    token: `status-${tone}-soft`,
    from: [`status-${tone}`],
    derive: (get, mode) => {
      const t = get(`status-${tone}`);
      return mode === "light"
        ? ok(0.96, Math.min(t.c, 0.03), t.h)
        : ok(0.28, Math.min(t.c, 0.05), t.h);
    },
  })),
  {
    token: "diff-added",
    from: ["status-success-soft"],
    derive: (get) => get("status-success-soft"),
  },
  {
    token: "diff-added-foreground",
    from: ["status-success"],
    derive: (get) => get("status-success"),
  },
  {
    token: "diff-removed",
    from: ["status-danger-soft"],
    derive: (get) => get("status-danger-soft"),
  },
  {
    token: "diff-removed-foreground",
    from: ["status-danger"],
    derive: (get) => get("status-danger"),
  },
  ...[1, 2, 3, 4, 5].map((n): Rule => ({
    token: `chart-${n}`,
    from: ["primary"],
    // A neutral accent keeps shadcn's charts; a coloured one spreads its hue.
    derive: (get, mode) => {
      const p = get("primary");
      if (isNeutral(p)) return null;
      return ok(mode === "light" ? 0.65 : 0.7, Math.max(p.c, 0.12), (p.h + 72 * (n - 1)) % 360);
    },
  })),
  // Code colours: from the theme when asked for (codeColours "theme"); else
  // GitHub's, kept at least as readable on a new background as on Neutral's.
  ...(
    [
      ["code-foreground", (get: Get) => get("foreground")],
      ["code-punctuation", (get: Get) => get("foreground")],
      ["code-comment", (get: Get) => get("muted-foreground")],
      ["code-keyword", codeHue("primary")],
      ["code-link", codeHue("primary")],
      ["code-string", codeHue("status-success")],
      ["code-string-expression", codeHue("status-success")],
      ["code-constant", codeHue("status-info")],
      ["code-function", codeHue("status-waiting")],
      ["code-parameter", codeHue("status-warning")],
      ["code-inserted", codeHue("status-success")],
      ["code-deleted", codeHue("status-danger")],
      ["code-changed", codeHue("status-warning")],
    ] as const
  ).map(([token, fromTheme]): Rule => ({
    token,
    from: [CODE_THEME, "background"],
    derive: (get, mode, codeTheme) => {
      if (codeTheme) return fromTheme(get);
      const github = parse(NEUTRAL[mode][token]!);
      const was = contrast(github, parse(NEUTRAL[mode].background!));
      return reachContrast(github, get("background"), Math.min(4.5, was));
    },
  })),
];

/** What each seed drives, for Settings and hub.appearance's catalogue. */
export function drivenBy(token: string): string[] {
  const out = new Set<string>();
  const walk = (t: string) => {
    for (const rule of RULES) {
      if (rule.from.includes(t) && !out.has(rule.token)) {
        out.add(rule.token);
        walk(rule.token);
      }
    }
  };
  walk(token);
  return [...out];
}

/** Seeds carried from light to dark when only light sets them (surfaces aren't). */
const CARRIED = ["primary", "destructive", ...TONES.map((t) => `status-${t}`)];

/** A light seed's dark counterpart: same hue; a grey mirrored, a colour brought to the middle. */
function toDark(light: Oklch, token: string, darkBackground: Oklch): Oklch {
  const moved = isNeutral(light)
    ? ok(1.13 - light.l, light.c, light.h, light.alpha)
    : ok(clamp(light.l, 0.62, 0.75), light.c, light.h, light.alpha);
  return token.startsWith("status-") ? reachContrast(moved, darkBackground, 4.5) : moved;
}

function resolveMode(doc: Appearance, mode: Mode, lightSet: ReadonlySet<string>): ResolvedMode {
  const preset = presetOf(doc.preset);
  const values = new Map<string, Oklch | null>(
    COLOUR_TOKEN_NAMES.map((t) => [t, NEUTRAL[mode][t] ? parse(NEUTRAL[mode][t]!) : null]),
  );
  const origin: Record<string, Origin> = Object.fromEntries(
    COLOUR_TOKEN_NAMES.map((t) => [t, "default" as Origin]),
  );
  const touched = new Set<string>();
  const set = (token: string, value: Oklch, from: Origin) => {
    values.set(token, value);
    origin[token] = from;
    touched.add(token);
  };
  for (const [t, v] of Object.entries(preset[mode])) set(t, parse(v), "preset");
  for (const [t, v] of Object.entries(doc[mode])) if (v) set(t, parse(v), "set");
  if (mode === "dark") {
    const background = values.get("background")!;
    for (const token of CARRIED) {
      // The document's own light seed carries over the preset's dark one; the
      // preset's light seed only where its dark one is unset. Dark set in the
      // document always wins.
      if (doc.dark[token] || !lightSet.has(token)) continue;
      const own = doc.light[token];
      if (!own && touched.has(token)) continue;
      const fromLight = own ?? presetOf(doc.preset).light[token];
      if (fromLight) set(token, toDark(parse(fromLight), token, background), "derived");
    }
  }
  if (doc.codeColours === "theme") touched.add(CODE_THEME);

  const get: Get = (token) => values.get(token) ?? parse(NEUTRAL.light[token] ?? "oklch(0 0 0)");
  for (const rule of RULES) {
    if (origin[rule.token] === "set" || origin[rule.token] === "preset") continue;
    if (!rule.from.some((f) => touched.has(f))) continue;
    const value = rule.derive(get, mode, doc.codeColours === "theme");
    if (value) set(rule.token, value, "derived");
  }
  return {
    values: Object.fromEntries(
      COLOUR_TOKEN_NAMES.map((t) => {
        const v = values.get(t);
        return [t, v ? formatColour(v) : null];
      }),
    ),
    origin,
  };
}

/** Everything an appearance paints: both modes' colours with their origins, and the scalars. */
export function resolveAppearance(doc: Appearance = DEFAULT_APPEARANCE): Resolved {
  const preset = presetOf(doc.preset);
  const lightSet = new Set([...Object.keys(preset.light), ...Object.keys(doc.light)]);
  const scalars = { ...SCALAR_DEFAULTS } as Record<string, unknown>;
  const scalarsSet: ScalarName[] = [];
  for (const name of Object.keys(SCALAR_DEFAULTS) as ScalarName[]) {
    if (doc[name] !== undefined) {
      scalars[name] = doc[name];
      scalarsSet.push(name);
    }
  }
  return {
    mode: doc.mode,
    light: resolveMode(doc, "light", lightSet),
    dark: resolveMode(doc, "dark", lightSet),
    scalars: scalars as Scalars,
    scalarsSet,
  };
}
