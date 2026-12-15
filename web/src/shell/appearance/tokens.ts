// The "All tokens" section's model (docs/specs/appearance.md 8.4): the
// catalogue grouped and searched, the surface each text token is read on,
// and the Fix that moves a failing one until it reads. Pure.

import {
  COLOUR_GROUPS,
  COLOUR_TOKENS,
  CONTRAST_PAIRS,
  contrast,
  formatColour,
  GROUP_LABELS,
  parseColour,
  reachContrast,
  type AppearanceMode,
  type ColourGroup,
  type ColourTokenInfo,
  type ResolvedAppearance,
} from "@dev-hub/core/client";

export type TokenGroup = { group: ColourGroup; label: string; tokens: ColourTokenInfo[] };

/** Every colour token by group; `query` keeps those whose name, label or group holds every word. */
export function tokenGroups(query: string): TokenGroup[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (t: ColourTokenInfo) => {
    const text = `${t.name} ${t.label} ${GROUP_LABELS[t.group]}`.toLowerCase();
    return words.every((w) => text.includes(w));
  };
  return COLOUR_GROUPS.map((group) => ({
    group,
    label: GROUP_LABELS[group],
    tokens: COLOUR_TOKENS.filter((t) => t.group === group && matches(t)),
  })).filter((g) => g.tokens.length > 0);
}

/** The pair a text (or ring) token is measured in, its main surface first. */
export const pairFor = (token: string) =>
  CONTRAST_PAIRS.find((p) => p.fg === token && p.bg === "background") ??
  CONTRAST_PAIRS.find((p) => p.fg === token);

/** A token's value; selected text is the page's text until its own is set (as contrast.ts). */
const valueOf = (values: Readonly<Record<string, string | null>>, token: string) =>
  values[token] ?? (token === "selection-foreground" ? values.foreground : null);

/**
 * The ratio of a token on the surface it reads worst on (of those it is
 * measured on, e.g. muted text on the background, muted and cards), in one
 * mode, when it is set.
 */
export function ratioFor(resolved: ResolvedAppearance, mode: AppearanceMode, token: string) {
  const values = resolved[mode].values;
  const fg = valueOf(values, token);
  if (!fg) return undefined;
  const backdrop = parseColour(values.background!)!;
  let worst: { pair: (typeof CONTRAST_PAIRS)[number]; ratio: number } | undefined;
  for (const pair of CONTRAST_PAIRS) {
    const bg = pair.fg === token ? values[pair.bg] : null;
    if (!bg) continue;
    const ratio = contrast(parseColour(fg)!, parseColour(bg)!, backdrop);
    if (!worst || ratio / pair.min < worst.ratio / worst.pair.min) worst = { pair, ratio };
  }
  return worst;
}

/**
 * A value that makes a failing token read on every surface it is measured on
 * (muted text on the background, on muted and on cards), or null when it
 * reads already.
 */
export function fixFor(
  resolved: ResolvedAppearance,
  mode: AppearanceMode,
  token: string,
): string | null {
  const values = resolved[mode].values;
  const own = valueOf(values, token);
  if (!own) return null;
  const backdrop = parseColour(values.background!)!;
  const surfaces = CONTRAST_PAIRS.filter((p) => p.fg === token && values[p.bg]).map((p) => ({
    bg: parseColour(values[p.bg]!)!,
    min: p.min,
  }));
  const fails = (c: ReturnType<typeof parseColour>) =>
    surfaces.filter((s) => contrast(c!, s.bg, backdrop) < s.min);
  let colour = parseColour(own)!;
  if (fails(colour).length === 0) return null;
  for (let i = 0; i < 4; i++) {
    const failing = fails(colour);
    if (failing.length === 0) break;
    // The surface it reads worst on first.
    const worst = failing.sort(
      (a, b) => contrast(colour, a.bg, backdrop) - contrast(colour, b.bg, backdrop),
    )[0]!;
    colour = reachContrast(colour, worst.bg, worst.min);
  }
  // No lightness reads on every surface (the surfaces are too close): nothing to offer.
  return fails(colour).length === 0 ? formatColour(colour) : null;
}

export type Measured = {
  ratio: number;
  /** The surface it reads worst on, and what it needs there. */
  bg: string;
  min: number;
  /** A value that reads on all of them, or null: none needed, or none found. */
  fix: string | null;
};

/** Every token's measure in both modes, once per resolved draft. */
export function measureAll(
  resolved: ResolvedAppearance,
): Record<AppearanceMode, ReadonlyMap<string, Measured>> {
  const one = (mode: AppearanceMode) => {
    const out = new Map<string, Measured>();
    for (const { name } of COLOUR_TOKENS) {
      const found = ratioFor(resolved, mode, name);
      if (!found) continue;
      out.set(name, {
        ratio: found.ratio,
        bg: found.pair.bg,
        min: found.pair.min,
        fix: found.ratio >= found.pair.min ? null : fixFor(resolved, mode, name),
      });
    }
    return out;
  };
  return { light: one("light"), dark: one("dark") };
}
