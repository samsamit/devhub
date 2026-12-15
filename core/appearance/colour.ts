// Colours for the appearance (docs/specs/appearance.md 5, ADR 0010): any CSS
// colour form a person or agent may type is parsed to numbers, held as OKLCH
// and written back by `formatColour` alone, so no text from a caller reaches
// CSS. Pure: the server and the browser use the same module.

/** A colour in OKLCH: l 0–1, c ≥ 0, h 0–360, alpha 0–1. */
export type Oklch = { l: number; c: number; h: number; alpha: number };

/** The largest chroma accepted; real sRGB and P3 colours stay well under it. */
export const MAX_CHROMA = 0.5;

const NUMBER = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?`;
const PART = String.raw`(${NUMBER})(%|deg)?`;

/** One component: a number with an optional unit, or `none`. */
type Part = { value: number; unit: "" | "%" | "deg" } | { none: true };

const partPattern = new RegExp(`^${PART}$`);

function readPart(token: string): Part | null {
  if (token === "none") return { none: true };
  const m = partPattern.exec(token);
  return m ? { value: Number(m[1]), unit: (m[2] ?? "") as "" | "%" | "deg" } : null;
}

/**
 * A function's arguments in one of CSS's two syntaxes: modern (spaces, an
 * optional `/ alpha`) or, where `legacy` allows, commas (`rgba(1, 2, 3, .5)`,
 * three or four values, no slash). A mix of the two is refused.
 */
function parts(body: string, legacy: boolean): { values: Part[]; alpha: Part | null } | null {
  const read = (tokens: string[]) => {
    const out = tokens.map(readPart);
    return out.every((p): p is Part => p !== null) ? out : null;
  };
  if (body.includes(",")) {
    if (!legacy || body.includes("/")) return null;
    const values = read(body.split(",").map((t) => t.trim()));
    if (!values || (values.length !== 3 && values.length !== 4)) return null;
    return { values: values.slice(0, 3), alpha: values[3] ?? null };
  }
  const [main, alphaText, ...rest] = body.split("/");
  if (rest.length > 0 || main === undefined) return null;
  const words = (text: string) =>
    text
      .trim()
      .split(/\s+/)
      .filter((w) => w !== "");
  const values = read(words(main));
  if (!values || values.length !== 3) return null;
  if (alphaText === undefined) return { values, alpha: null };
  const alpha = read(words(alphaText));
  if (!alpha || alpha.length !== 1) return null;
  return { values, alpha: alpha[0]! };
}

/** A component's number: `%` of `percentOf`; `deg` only for a hue; a hue takes no `%`. */
const num = (part: Part | undefined, percentOf: number, hue = false): number | null => {
  if (!part) return null;
  if ("none" in part) return 0;
  if (part.unit === "%") return hue ? null : (part.value / 100) * percentOf;
  if (part.unit === "deg" && !hue) return null;
  return part.value;
};

const inRange = (x: number | null, lo: number, hi: number): x is number =>
  x !== null && Number.isFinite(x) && x >= lo - 1e-9 && x <= hi + 1e-9;

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const wrapHue = (h: number) => ((h % 360) + 360) % 360;

/** sRGB channel (0–1) to linear light, and back. */
const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const fromLinear = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

function linearToOklab(r: number, g: number, b: number): [number, number, number] {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabToLinear(L: number, a: number, b: number): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

function fromOklab(L: number, a: number, b: number, alpha: number): Oklch {
  const c = Math.hypot(a, b);
  const h = c < 1e-7 ? 0 : wrapHue((Math.atan2(b, a) * 180) / Math.PI);
  return { l: clamp(L, 0, 1), c, h, alpha };
}

/** An sRGB colour (channels 0–1) as OKLCH. */
export function fromSrgb(r: number, g: number, b: number, alpha = 1): Oklch {
  const [L, A, B] = linearToOklab(toLinear(r), toLinear(g), toLinear(b));
  return fromOklab(L, A, B, alpha);
}

/** OKLCH as linear sRGB, each channel clamped to the sRGB gamut. */
export function toLinearSrgb({ l, c, h }: Oklch): [number, number, number] {
  const rad = (h * Math.PI) / 180;
  const [r, g, b] = oklabToLinear(l, c * Math.cos(rad), c * Math.sin(rad));
  return [clamp(r, 0, 1), clamp(g, 0, 1), clamp(b, 0, 1)];
}

function hslToSrgb(h: number, s: number, l: number): [number, number, number] {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0), f(8), f(4)];
}

function parseHex(hex: string): Oklch | null {
  if (!/^[0-9a-f]+$/i.test(hex) || ![3, 4, 6, 8].includes(hex.length)) return null;
  const full = hex.length <= 4 ? hex.replace(/./g, "$&$&") : hex;
  const byte = (i: number) => parseInt(full.slice(i, i + 2), 16) / 255;
  return fromSrgb(byte(0), byte(2), byte(4), full.length === 8 ? byte(6) : 1);
}

/**
 * Reads one CSS colour: `oklch()`, `oklab()`, `#rgb[a]`, `#rrggbb[aa]`,
 * `rgb[a]()`, `hsl[a]()` or `transparent`. Returns null for anything else,
 * including colours out of range and any trailing text.
 */
export function parseColour(input: string): Oklch | null {
  if (typeof input !== "string" || input.length > 120) return null;
  const text = input.trim().toLowerCase();
  if (text === "transparent") return { l: 0, c: 0, h: 0, alpha: 0 };
  if (text.startsWith("#")) return parseHex(text.slice(1));
  const fn = /^(oklch|oklab|rgba?|hsla?)\(([^()]*)\)$/.exec(text);
  if (!fn) return null;
  const name = fn[1]!;
  const legacy = /^(rgba?|hsla?)$/.test(name);
  const read = parts(fn[2]!, legacy);
  if (!read) return null;
  const { values } = read;
  const alpha = read.alpha === null ? 1 : num(read.alpha, 1);
  if (!inRange(alpha, 0, 1)) return null;

  if (name === "oklch") {
    const l = num(values[0], 1);
    const c = num(values[1], 0.4);
    const h = num(values[2], 0, true);
    if (!inRange(l, 0, 1) || !inRange(c, 0, MAX_CHROMA) || h === null || !Number.isFinite(h)) {
      return null;
    }
    return { l, c, h: c < 1e-7 ? 0 : wrapHue(h), alpha };
  }
  if (name === "oklab") {
    const L = num(values[0], 1);
    const a = num(values[1], 0.4);
    const b = num(values[2], 0.4);
    if (!inRange(L, 0, 1) || a === null || b === null) return null;
    if (!inRange(Math.hypot(a, b), 0, MAX_CHROMA)) return null;
    return fromOklab(L, a, b, alpha);
  }
  if (name === "rgb" || name === "rgba") {
    const channels = values.map((p) => num(p, 255));
    if (!channels.every((v) => inRange(v, 0, 255))) return null;
    const [r, g, b] = channels as number[];
    return fromSrgb(r! / 255, g! / 255, b! / 255, alpha);
  }
  // hsl / hsla: saturation and lightness are percentages; the modern syntax
  // also takes them as plain numbers on the same 0–100 scale.
  const comma = fn[2]!.includes(",");
  const percent = (part: Part | undefined) => {
    if (!part) return null;
    if ("none" in part) return 0;
    if (part.unit === "%") return part.value / 100;
    return part.unit === "" && !comma ? part.value / 100 : null;
  };
  const h = num(values[0], 0, true);
  const s = percent(values[1]);
  const l = percent(values[2]);
  if (h === null || !Number.isFinite(h) || !inRange(s, 0, 1) || !inRange(l, 0, 1)) return null;
  const [r, g, b] = hslToSrgb(wrapHue(h), s, l);
  return fromSrgb(r, g, b, alpha);
}

const trim = (x: number, digits: number) => {
  const fixed = x.toFixed(digits);
  return fixed.includes(".") ? fixed.replace(/\.?0+$/, "") : fixed;
};

/** The one way a colour becomes CSS text: `oklch(L C H)` or `oklch(L C H / A%)`. */
export function formatColour({ l, c, h, alpha }: Oklch): string {
  if (![l, c, h, alpha].every(Number.isFinite)) {
    throw new Error(`not a colour: oklch(${l} ${c} ${h} / ${alpha})`);
  }
  const L = trim(clamp(l, 0, 1), 4);
  const C = trim(clamp(c, 0, MAX_CHROMA), 4);
  const H = C === "0" ? "0" : trim(wrapHue(h), 3);
  const body = `${L === "-0" ? "0" : L} ${C} ${H === "360" ? "0" : H}`;
  if (alpha >= 1) return `oklch(${body})`;
  return `oklch(${body} / ${trim(clamp(alpha, 0, 1) * 100, 3)}%)`;
}

/** `fg` drawn over an opaque `bg`, composited in sRGB as browsers do. */
export function over(fg: Oklch, bg: Oklch): Oklch {
  if (fg.alpha >= 1) return fg;
  const f = toLinearSrgb(fg).map(fromLinear);
  const b = toLinearSrgb(bg).map(fromLinear);
  const mix = f.map((v, i) => v * fg.alpha + b[i]! * (1 - fg.alpha)) as [number, number, number];
  return fromSrgb(mix[0], mix[1], mix[2], 1);
}

/** WCAG 2 relative luminance (opaque; clamped to sRGB). */
export function luminance(colour: Oklch): number {
  const [r, g, b] = toLinearSrgb(colour);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const WHITE: Oklch = { l: 1, c: 0, h: 0, alpha: 1 };

/**
 * WCAG 2 contrast ratio of two colours, 1 to 21. A translucent `backdrop` is
 * first drawn over `base` (the mode's background; white when not given), and
 * a translucent `a` over the result.
 */
export function contrast(a: Oklch, backdrop: Oklch, base: Oklch = WHITE): number {
  const under = backdrop.alpha >= 1 ? backdrop : over(backdrop, over(base, WHITE));
  const [x, y] = [luminance(over(a, under)), luminance(under)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
}
