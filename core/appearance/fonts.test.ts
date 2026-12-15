import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vite-plus/test";
import { BUNDLED_FONTS } from "./document.ts";
import { BUNDLED_FACES, FACE_BY_KEY, fontStack } from "./fonts.ts";

describe("bundled fonts", () => {
  it("has files for every bundled font, installed, with keys the route can serve", () => {
    for (const font of BUNDLED_FONTS) {
      const faces = BUNDLED_FACES[font.id]!;
      expect(faces.length, font.id).toBeGreaterThan(0);
      for (const face of faces) {
        expect(face.key).toMatch(/^[a-z0-9-]+$/);
        expect(existsSync(fileURLToPath(import.meta.resolve(face.module))), face.module).toBe(true);
      }
    }
    expect(FACE_BY_KEY.get("inter")?.weight).toBe("100 900");
  });

  it("writes stacks dev-hub quotes itself, falling back to the system's", () => {
    expect(fontStack({ kind: "bundled", id: "inter" }, "sans")).toMatch(
      /^"dev-hub Inter", ui-sans-serif/,
    );
    expect(fontStack({ kind: "installed", family: "Fira Code" }, "mono")).toMatch(
      /^"Fira Code", ui-monospace/,
    );
    expect(fontStack({ kind: "installed", family: 'X"; }' }, "sans")).toMatch(/^ui-sans-serif/);
  });
});
