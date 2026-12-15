import { describe, expect, it } from "vite-plus/test";
import { contrast, parseColour, type Oklch } from "../../appearance/colour.ts";
import { resolveAppearance } from "../../appearance/derive.ts";
import { DEFAULT_APPEARANCE } from "../../appearance/document.ts";
import { PRESETS } from "../../appearance/presets.ts";
import { loadTokenizer } from "../lib/highlighter.tsx";
import {
  DIFF_CODE_MIX,
  CHUNK_LINES,
  HIGHLIGHT_CAP,
  DIFF_CODE_CLASS,
  highlightPatch,
  highlightSteps,
  patchStreams,
  type Token,
  type Tokenizer,
} from "./patch-highlight.ts";
import { parsePatch } from "./PatchView.tsx";

// A TS change whose comment and template string run across lines, with a removed line
// in the middle of the comment and a second hunk after a gap.
const PATCH = [
  "@@ -1,6 +1,7 @@",
  " /*",
  "- * old words",
  "+ * new words",
  "+ * more words",
  "  */",
  " const s = `a",
  "-b`;",
  "+c`;",
  "@@ -40,2 +41,2 @@",
  "-let x = 1;",
  "+let x = 2;",
  " export {};",
  "",
].join("\n");

const text = (tokens: Token[] | undefined) => tokens?.map((t) => t.content).join("");
const colours = (tokens: Token[] | undefined) => new Set(tokens?.map((t) => t.color));

describe("patchStreams", () => {
  it("reads each side as its own text, hunk by hunk: old is context and removed, new is context and added", () => {
    const { old, new: next } = patchStreams(parsePatch(PATCH));
    expect(old).toEqual([
      { numbers: [1, 2, 3, 4, 5], texts: ["/*", " * old words", " */", "const s = `a", "b`;"] },
      { numbers: [40, 41], texts: ["let x = 1;", "export {};"] },
    ]);
    expect(next).toEqual([
      {
        numbers: [1, 2, 3, 4, 5, 6],
        texts: ["/*", " * new words", " * more words", " */", "const s = `a", "c`;"],
      },
      { numbers: [41, 42], texts: ["let x = 2;", "export {};"] },
    ]);
  });
});

describe("highlightPatch", () => {
  it("colours a comment and a string that run across lines, on both sides", async () => {
    const tokenizer = (await loadTokenizer("typescript"))!;
    const out = highlightPatch(parsePatch(PATCH), tokenizer)!;
    // The comment's middle lines are comment on each side, removed and added alike.
    expect(colours(out.old.get(2))).toEqual(new Set(["var(--code-comment)"]));
    expect(colours(out.new.get(3))).toEqual(new Set(["var(--code-comment)"]));
    // The template string's second line is still string.
    expect(out.old.get(5)![0]!.color).toBe("var(--code-string-expression)");
    expect(out.new.get(6)![0]!.color).toBe("var(--code-string-expression)");
    expect(text(out.new.get(6))).toBe("c`;");
    // A new hunk starts afresh: `let` is a keyword, not string or comment.
    expect(out.new.get(41)![0]).toMatchObject({ content: "let", color: "var(--code-keyword)" });
    expect(text(out.old.get(40))).toBe("let x = 1;");
  });

  it("carries the grammar across chunks of a long side, so a comment stays a comment", async () => {
    const tokenizer = (await loadTokenizer("typescript"))!;
    const body = Array.from({ length: CHUNK_LINES + 5 }, (_, i) => `+ * line ${i}`);
    const patch = [`@@ -0,0 +1,${body.length + 2} @@`, "+/*", ...body, "+ */ const x = 1;", ""];
    const out = highlightPatch(parsePatch(patch.join("\n")), tokenizer)!;
    expect(colours(out.new.get(CHUNK_LINES + 3))).toEqual(new Set(["var(--code-comment)"]));
    expect(out.new.get(CHUNK_LINES + 7)!.at(-2)).toMatchObject({ content: "1" });
    expect(out.new.get(CHUNK_LINES + 7)!.find((t) => t.content === "const")).toMatchObject({
      color: "var(--code-keyword)",
    });
  });

  it("splits a side into chunks, each its own step", async () => {
    const tokenizer = (await loadTokenizer("typescript"))!;
    const n = CHUNK_LINES * 2 + 1;
    const patch = `@@ -0,0 +1,${n} @@\n${"+x;\n".repeat(n)}`;
    const steps = [...highlightSteps(parsePatch(patch), tokenizer)];
    expect(steps).toHaveLength(3);
  });

  it("reads a hunk with nothing on one side", async () => {
    const tokenizer = (await loadTokenizer("typescript"))!;
    const out = highlightPatch(parsePatch("@@ -0,0 +1,2 @@\n+let a;\n+let b;\n"), tokenizer)!;
    expect(out.old.size).toBe(0);
    expect(text(out.new.get(2))).toBe("let b;");
    expect(patchStreams(parsePatch("@@ -1,1 +0,0 @@\n-gone\n")).new).toEqual([]);
  });

  it("falls back to one line at a time when a side's text can't be tokenized whole", () => {
    const tokenizer: Tokenizer = {
      tokenize(code) {
        if (code.includes("\n")) throw new Error("too big");
        return { lines: [[{ content: code, color: "var(--code-keyword)" }]] };
      },
    };
    const out = highlightPatch(parsePatch(PATCH), tokenizer)!;
    expect(out.new.get(2)).toEqual([{ content: " * new words", color: "var(--code-keyword)" }]);
    expect(out.old.get(41)).toEqual([{ content: "export {};", color: "var(--code-keyword)" }]);
  });

  it("leaves a line plain when even that line fails", () => {
    const tokenizer: Tokenizer = {
      tokenize() {
        throw new Error("no");
      },
    };
    const out = highlightPatch(parsePatch(PATCH), tokenizer)!;
    expect(out.new.get(2)).toEqual([{ content: " * new words" }]);
  });

  it("gives nothing past the size cap, so the file shows plain", async () => {
    const tokenizer = (await loadTokenizer("typescript"))!;
    const long = `@@ -1,${HIGHLIGHT_CAP.lines + 1} +1,${HIGHLIGHT_CAP.lines + 1} @@\n${" x;\n".repeat(HIGHLIGHT_CAP.lines + 1)}`;
    expect(highlightPatch(parsePatch(long), tokenizer)).toBeNull();
    const wide = `@@ -1 +1 @@\n+${"y".repeat(HIGHLIGHT_CAP.chars + 1)}\n`;
    expect(highlightPatch(parsePatch(wide), tokenizer)).toBeNull();
    expect(highlightPatch(parsePatch("@@ -1 +1 @@\n+ok\n"), tokenizer)).not.toBeNull();
  });
});

describe("code colours in a diff", () => {
  // CSS's color-mix in oklab, as diffCodeColour writes it.
  const mixOklab = (a: Oklch, b: Oklch, share: number): Oklch => {
    const lab = (c: Oklch) => [
      c.l,
      c.c * Math.cos((c.h * Math.PI) / 180),
      c.c * Math.sin((c.h * Math.PI) / 180),
    ];
    const [la, aa, ba] = lab(a);
    const [lb, ab, bb] = lab(b);
    const L = la! * (1 - share) + lb! * share;
    const A = aa! * (1 - share) + ab! * share;
    const B = ba! * (1 - share) + bb! * share;
    return {
      l: L,
      c: Math.hypot(A, B),
      h: ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360,
      alpha: 1,
    };
  };
  const CODE = [
    "code-foreground",
    "code-keyword",
    "code-string",
    "code-string-expression",
    "code-comment",
    "code-function",
    "code-constant",
    "code-parameter",
    "code-punctuation",
    "code-link",
    "code-inserted",
    "code-deleted",
    "code-changed",
  ];

  it("mixes a token's colour toward the text colour by DIFF_CODE_MIX", () => {
    expect(DIFF_CODE_CLASS).toContain("color-mix(in_oklab,var(--token");
    expect(DIFF_CODE_CLASS).toContain(`_${100 - DIFF_CODE_MIX * 100}%,var(--foreground))`);
  });

  it.each(PRESETS.flatMap((p) => (["github", "theme"] as const).map((c) => [p.id, c] as const)))(
    "%s, %s code colours: each reads at 4.5:1 on added, removed and context lines",
    (preset, codeColours) => {
      const resolved = resolveAppearance({ ...DEFAULT_APPEARANCE, preset, codeColours });
      const failing: string[] = [];
      for (const mode of ["light", "dark"] as const) {
        const values = resolved[mode].values;
        const page = parseColour(values.background!)!;
        const fg = parseColour(values.foreground!)!;
        for (const bg of ["diff-added", "diff-removed", "background"]) {
          for (const token of CODE) {
            const colour = mixOklab(parseColour(values[token]!)!, fg, DIFF_CODE_MIX);
            const ratio = contrast(colour, parseColour(values[bg]!)!, page);
            if (ratio < 4.5) failing.push(`${mode} ${token} on ${bg}: ${ratio.toFixed(2)}`);
          }
        }
      }
      expect(failing).toEqual([]);
    },
  );
});
