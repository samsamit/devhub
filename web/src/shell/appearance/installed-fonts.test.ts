import { describe, expect, it } from "vite-plus/test";
import { checkFamily, localFamilies } from "./installed-fonts.ts";

/** A pretend computer with these fonts installed: each draws at its own width. */
const computer =
  (installed: string[]): ((font: string) => number) =>
  (font) => {
    const first = /"([^"]+)"/.exec(font)?.[1];
    if (first && installed.includes(first)) return 100 + first.length;
    return font.includes("monospace") ? 80 : font.includes("serif") ? 70 : 60;
  };

describe("checkFamily", () => {
  it("says installed when the family changes the width, missing when it falls back", () => {
    const measure = computer(["Menlo"]);
    expect(checkFamily("Menlo", measure)).toBe("installed");
    expect(checkFamily("Not A Font", measure)).toBe("missing");
  });

  it("can't tell without a way to measure", () => {
    expect(checkFamily("Menlo", null)).toBe("unknown");
  });
});

describe("localFamilies", () => {
  it("lists each family once, sorted, and only names the appearance accepts", async () => {
    const pattern = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;
    const out = await localFamilies(
      async () => [
        { family: "Menlo" },
        { family: "Avenir Next" },
        { family: "Menlo" },
        { family: 'Bad"; }' },
        { family: "Ünicode Sans" },
      ],
      pattern,
    );
    expect(out).toEqual(["Avenir Next", "Menlo"]);
  });
});
