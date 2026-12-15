import { contrast, DEFAULT_APPEARANCE, parseColour, resolveAppearance } from "@dev-hub/core/client";
import { describe, expect, it } from "vite-plus/test";
import { fixFor, pairFor, ratioFor, tokenGroups } from "./tokens.ts";

describe("tokenGroups", () => {
  it("lists every colour token in its group, and filters by name, label or group", () => {
    const all = tokenGroups("");
    expect(all.map((g) => g.group)).toContain("code");
    expect(all.flatMap((g) => g.tokens).length).toBe(65);
    const muted = tokenGroups("muted");
    expect(muted.flatMap((g) => g.tokens.map((t) => t.name))).toEqual([
      "muted",
      "muted-foreground",
    ]);
    expect(tokenGroups("sidebar").map((g) => g.group)).toEqual(["sidebar"]);
    expect(tokenGroups("code syntax")[0]!.tokens.length).toBe(13);
    expect(tokenGroups("nothing like this")).toEqual([]);
  });
});

describe("pairFor, ratioFor and fixFor", () => {
  it("names the surface a token reads worst on", () => {
    // shadcn's muted text passes on the background and fails on muted.
    const found = ratioFor(resolveAppearance(), "light", "muted-foreground")!;
    expect(found.pair.bg).toBe("muted");
    expect(found.ratio).toBeLessThan(4.5);
  });

  it("finds the surface a text token is read on", () => {
    expect(pairFor("muted-foreground")).toMatchObject({ bg: "background", min: 4.5 });
    expect(pairFor("ring")).toMatchObject({ bg: "background", min: 3 });
    expect(pairFor("card")).toBeUndefined();
  });

  it("moves a failing text colour until it reads, and leaves a passing one", () => {
    const doc = { ...DEFAULT_APPEARANCE, light: { "muted-foreground": "oklch(0.85 0 0)" } };
    const resolved = resolveAppearance(doc);
    const fixed = fixFor(resolved, "light", "muted-foreground")!;
    const ratio = contrast(parseColour(fixed)!, parseColour(resolved.light.values.background!)!);
    expect(ratio).toBeGreaterThanOrEqual(4.5);
    const onMuted = contrast(parseColour(fixed)!, parseColour(resolved.light.values.muted!)!);
    expect(onMuted).toBeGreaterThanOrEqual(4.5);
    expect(fixFor(resolveAppearance(), "light", "foreground")).toBeNull();
  });

  it("offers no Fix when no lightness reads on every surface", () => {
    const resolved = resolveAppearance({
      ...DEFAULT_APPEARANCE,
      light: { muted: "oklch(0.55 0 0)" },
    });
    expect(fixFor(resolved, "light", "muted-foreground")).toBeNull();
  });

  it("measures selected text with the page's text until its own is set", () => {
    const resolved = resolveAppearance({
      ...DEFAULT_APPEARANCE,
      light: { selection: "oklch(0.2 0 0)" },
    });
    expect(ratioFor(resolved, "light", "selection-foreground")!.ratio).toBeLessThan(4.5);
    expect(fixFor(resolved, "light", "selection-foreground")).not.toBeNull();
  });
});
