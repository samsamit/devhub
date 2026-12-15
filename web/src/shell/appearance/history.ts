// Words for the appearance's history, and its import and export as JSON
// (docs/specs/appearance.md 8.1, 8.8). Pure.

import {
  AppearanceSchema,
  formatColour,
  parseColour,
  type Appearance,
  type AppearanceBy,
} from "@dev-hub/core/client";

export const whoWords = (by: AppearanceBy | null) =>
  by === null ? "nobody yet" : by.kind === "person" ? "you" : "an agent";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function ago(iso: string, now: number): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${plural(Math.floor(s / 60), "minute")} ago`;
  if (s < 86_400) return `${plural(Math.floor(s / 3600), "hour")} ago`;
  return `${plural(Math.floor(s / 86_400), "day")} ago`;
}

const SCALAR_WORDS: Record<string, string> = {
  codeColours: "code colours",
  fontSans: "UI font",
  fontMono: "code font",
  fontHeading: "heading font",
  headingWeight: "heading weight",
  textSize: "text size",
  scrollbarWidth: "scrollbar width",
};

/** A revision's changed fields in words; null when the one before is gone. */
export function changedWords(fields: readonly string[] | null): string {
  if (fields === null) return "not known (the revision before is gone)";
  if (fields.length === 0) return "nothing";
  const light = fields.filter((f) => f.startsWith("light.")).length;
  const dark = fields.filter((f) => f.startsWith("dark.")).length;
  const out: string[] = [];
  for (const f of fields) {
    if (f.startsWith("light.") || f.startsWith("dark.")) continue;
    out.push(SCALAR_WORDS[f] ?? f);
  }
  const colours = [
    light ? plural(light, "light colour") : null,
    dark ? plural(dark, "dark colour") : null,
  ].filter((x): x is string => x !== null);
  // Mode and preset first, then colours, then the rest, as they read best.
  const lead = out.filter((w) => w === "mode" || w === "preset");
  const rest = out.filter((w) => w !== "mode" && w !== "preset");
  return [...lead, ...colours, ...rest].join(", ");
}

export const exportJson = (doc: Appearance) => `${JSON.stringify(doc, null, 2)}\n`;

export type Imported = { ok: true; appearance: Appearance } | { ok: false; error: string };

/** A theme file read back: checked by the same schema the server uses, colours as oklch. */
export function importJson(text: string): Imported {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, error: "That file is not JSON." };
  }
  const parsed = AppearanceSchema.safeParse(value);
  if (!parsed.success) {
    const where = parsed.error.issues[0]?.path.join(".") || "the file";
    return { ok: false, error: `That file is not an appearance dev-hub reads (at ${where}).` };
  }
  const recolour = (colours: Readonly<Record<string, string | undefined>>) =>
    Object.fromEntries(
      Object.entries(colours).flatMap(([k, v]) =>
        typeof v === "string" ? [[k, formatColour(parseColour(v)!)]] : [],
      ),
    );
  const doc = parsed.data;
  return { ok: true, appearance: { ...doc, light: recolour(doc.light), dark: recolour(doc.dark) } };
}
