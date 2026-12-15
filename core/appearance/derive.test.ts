import { describe, expect, it } from "vite-plus/test";
import { COLOUR_TOKEN_NAMES, NEUTRAL } from "./catalogue.ts";
import { contrast, formatColour, parseColour } from "./colour.ts";
import { contrastReport, newlyFailing } from "./contrast.ts";
import { drivenBy, resolveAppearance } from "./derive.ts";
import { DEFAULT_APPEARANCE, type Appearance } from "./document.ts";
import { PRESETS } from "./presets.ts";

const doc = (extra: Partial<Appearance>): Appearance => ({ ...DEFAULT_APPEARANCE, ...extra });
const colour = (v: string | null | undefined) => parseColour(v!)!;

describe("resolveAppearance", () => {
  it("is core/ui/theme.css exactly when nothing is set", () => {
    const r = resolveAppearance();
    expect(r.light.values).toEqual(NEUTRAL.light);
    expect(r.dark.values).toEqual(NEUTRAL.dark);
    expect(new Set(Object.values(r.light.origin))).toEqual(new Set(["default"]));
    expect(r.scalars.radius).toBe(0.625);
    expect(r.scalarsSet).toEqual([]);
  });

  it("derives what an accent drives, and leaves the rest as it was", () => {
    const blue = "oklch(0.546 0.245 262.881)";
    const r = resolveAppearance(doc({ light: { primary: blue } }));
    expect(r.light.values.primary).toBe(blue);
    expect(r.light.origin.primary).toBe("set");
    expect(r.light.origin["primary-foreground"]).toBe("derived");
    expect(colour(r.light.values["primary-foreground"]).l).toBeGreaterThan(0.9);
    expect(r.light.values["sidebar-primary"]).toBe(blue);
    expect(colour(r.light.values.ring).h).toBeCloseTo(262.881, 0);
    expect(colour(r.light.values["chart-2"]).h).toBeCloseTo((262.881 + 72) % 360, 0);
    // Not driven by the accent: as theme.css.
    expect(r.light.values.card).toBe(NEUTRAL.light.card);
    expect(r.light.origin.card).toBe("default");
  });

  it("carries a light accent into dark mode when dark sets none", () => {
    const r = resolveAppearance(doc({ light: { primary: "oklch(0.546 0.245 262.881)" } }));
    expect(r.dark.origin.primary).toBe("derived");
    const p = colour(r.dark.values.primary);
    expect(p.h).toBeCloseTo(262.881, 0);
    expect(p.l).toBeGreaterThanOrEqual(0.62);
    // A grey is mirrored.
    const grey = resolveAppearance(doc({ light: { primary: "oklch(0.3 0 0)" } }));
    expect(colour(grey.dark.values.primary).l).toBeCloseTo(0.83, 2);
  });

  it("lets a pinned token win over its derivation, and an unpinned one follow again", () => {
    const pinned = resolveAppearance(
      doc({ light: { primary: "oklch(0.5 0.2 30)", "primary-foreground": "oklch(0 0 0)" } }),
    );
    expect(pinned.light.values["primary-foreground"]).toBe("oklch(0 0 0)");
    expect(pinned.light.origin["primary-foreground"]).toBe("set");
    // What the pin drives follows the pin.
    expect(pinned.light.values["sidebar-primary-foreground"]).toBe("oklch(0 0 0)");
  });

  it("steps surfaces off a new background, per mode", () => {
    const r = resolveAppearance(
      doc({
        light: { background: "oklch(0.98 0.01 80)" },
        dark: { background: "oklch(0.2 0.01 80)" },
      }),
    );
    expect(colour(r.light.values.muted).l).toBeCloseTo(0.95, 3);
    expect(colour(r.light.values.muted).h).toBeCloseTo(80, 0);
    expect(colour(r.dark.values.card).l).toBeCloseTo(0.26, 3);
    expect(colour(r.dark.values.border).alpha).toBeCloseTo(0.1, 3);
  });

  it("keeps muted text readable on muted after the surfaces move", () => {
    const r = resolveAppearance(
      doc({ light: { background: "oklch(0.85 0.02 250)", foreground: "oklch(0.35 0.02 250)" } }),
    );
    const ratio = contrast(
      colour(r.light.values["muted-foreground"]),
      colour(r.light.values.muted),
    );
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });

  it("derives a tone's soft fill and the diff colours from its text", () => {
    const r = resolveAppearance(doc({ light: { "status-success": "oklch(0.45 0.15 160)" } }));
    expect(colour(r.light.values["status-success-soft"]).h).toBeCloseTo(160, 0);
    expect(r.light.values["diff-added-foreground"]).toBe("oklch(0.45 0.15 160)");
    expect(r.light.values["diff-added"]).toBe(r.light.values["status-success-soft"]);
  });

  it("derives readable code colours from the theme only when asked", () => {
    expect(resolveAppearance(doc({})).light.origin["code-keyword"]).toBe("default");
    const r = resolveAppearance(doc({ codeColours: "theme" }));
    for (const mode of ["light", "dark"] as const) {
      const bg = colour(r[mode].values.background);
      for (const t of [
        "code-keyword",
        "code-string-expression",
        "code-function",
        "code-constant",
      ]) {
        expect(r[mode].origin[t], t).toBe("derived");
        expect(contrast(colour(r[mode].values[t]), bg), `${mode} ${t}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("writes every value as the colour module does", () => {
    const r = resolveAppearance(doc({ preset: "warm", codeColours: "theme" }));
    for (const mode of ["light", "dark"] as const) {
      for (const t of COLOUR_TOKEN_NAMES) {
        const v = r[mode].values[t];
        if (v) expect(formatColour(parseColour(v)!), t).toBe(v);
      }
    }
  });
});

describe("presets", () => {
  const neutral = contrastReport(resolveAppearance());

  it.each(PRESETS.map((p) => p.id))("%s fails no pair that Neutral passes", (id) => {
    const failing = newlyFailing(neutral, contrastReport(resolveAppearance(doc({ preset: id }))));
    expect(failing).toEqual([]);
  });

  it("are written as the colour module writes them, with catalogue names", () => {
    for (const p of PRESETS) {
      for (const values of [p.light, p.dark]) {
        for (const [t, v] of Object.entries(values)) {
          expect(COLOUR_TOKEN_NAMES, `${p.id} ${t}`).toContain(t);
          expect(formatColour(parseColour(v)!), `${p.id} ${t}`).toBe(v);
        }
      }
    }
  });
});

describe("contrast report", () => {
  it("knows Neutral's own failures: GitHub's comment colour in dark mode", () => {
    const failing = contrastReport(resolveAppearance()).filter((p) => !p.passes);
    expect(failing.map((p) => `${p.mode} ${p.fg} ${p.bg}`)).toContain(
      "dark code-comment background",
    );
  });

  it("names a pair a change makes fail, and not one that stayed as it was", () => {
    const before = contrastReport(resolveAppearance());
    const after = contrastReport(
      resolveAppearance(doc({ light: { "muted-foreground": "oklch(0.8 0 0)" } })),
    );
    const names = newlyFailing(before, after).map((p) => `${p.mode} ${p.fg} ${p.bg}`);
    expect(names).toContain("light muted-foreground background");
    expect(names).not.toContain("dark code-comment background");
  });
});

describe("drivenBy", () => {
  it("follows a seed through everything it drives", () => {
    expect(drivenBy("primary")).toEqual(
      expect.arrayContaining([
        "primary-foreground",
        "ring",
        "sidebar-ring",
        "sidebar-primary-foreground",
        "chart-1",
      ]),
    );
    expect(drivenBy("background")).toEqual(
      expect.arrayContaining(["card", "muted", "muted-foreground", "border", "sidebar-border"]),
    );
    expect(drivenBy("chart-1")).toEqual([]);
  });
});

describe("carrying light seeds to dark (review)", () => {
  it("carries the document's own light accent over the preset's dark one", () => {
    const r = resolveAppearance(doc({ preset: "blue", light: { primary: "oklch(0.55 0.2 27)" } }));
    expect(colour(r.dark.values.primary).h).toBeCloseTo(27, 0);
    // Without the document's own, the preset's dark accent stays.
    expect(resolveAppearance(doc({ preset: "blue" })).dark.values.primary).toBe(
      "oklch(0.623 0.214 259.815)",
    );
  });
});
