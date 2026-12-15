import { DEFAULT_APPEARANCE } from "@dev-hub/core/client";
import { describe, expect, it } from "vite-plus/test";
import { ago, changedWords, exportJson, importJson, whoWords } from "./history.ts";

describe("history words", () => {
  it("names who made a change", () => {
    expect(whoWords({ kind: "person" })).toBe("you");
    expect(whoWords({ kind: "agent", session: "s-1" })).toBe("an agent");
    expect(whoWords(null)).toBe("nobody yet");
  });

  it("says when, relative to now", () => {
    const now = Date.parse("2026-12-11T10:00:00Z");
    expect(ago("2026-12-11T09:59:40Z", now)).toBe("just now");
    expect(ago("2026-12-11T09:58:00Z", now)).toBe("2 minutes ago");
    expect(ago("2026-12-11T07:00:00Z", now)).toBe("3 hours ago");
  });

  it("says what changed in words, grouping colours by mode", () => {
    expect(changedWords(["mode", "light.primary", "light.ring", "dark.primary", "radius"])).toBe(
      "mode, 2 light colours, 1 dark colour, radius",
    );
    expect(changedWords([])).toBe("nothing");
    expect(changedWords(null)).toBe("not known (the revision before is gone)");
  });
});

describe("import and export", () => {
  it("round-trips a document as JSON", () => {
    const doc = { ...DEFAULT_APPEARANCE, mode: "dark" as const, radius: 0.25 };
    expect(importJson(exportJson(doc))).toEqual({ ok: true, appearance: doc });
  });

  it("refuses what isn't an appearance, saying why", () => {
    expect(importJson("{")).toMatchObject({ ok: false, error: expect.stringMatching(/not JSON/) });
    const bad = importJson(JSON.stringify({ ...DEFAULT_APPEARANCE, light: { nope: "#fff" } }));
    expect(bad).toMatchObject({ ok: false, error: expect.stringMatching(/not an appearance/) });
    const css = importJson(
      JSON.stringify({ ...DEFAULT_APPEARANCE, light: { primary: "red; } body {" } }),
    );
    expect(css.ok).toBe(false);
  });

  it("re-writes imported colours as oklch", () => {
    const out = importJson(JSON.stringify({ ...DEFAULT_APPEARANCE, light: { primary: "#fff" } }));
    expect(out).toEqual({
      ok: true,
      appearance: { ...DEFAULT_APPEARANCE, light: { primary: "oklch(1 0 0)" } },
    });
  });
});
