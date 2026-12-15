// Text helpers shared by the server and the browser (docs/specs/context-picker.md 4).

import { createHash } from "node:crypto";
import { describe, expect, it } from "vite-plus/test";
import { linesHash, shortHash, splitLines, visible } from "../text.ts";

describe("visible", () => {
  it("shows bidirectional and invisible characters as marks", () => {
    expect(visible("ok‮evil​")).toBe("ok⟨U+202E⟩evil⟨U+200B⟩");
    expect(visible("plain")).toBe("plain");
    // Text in tag characters or variation selectors; an emoji's own selector stays.
    expect(visible("a\u{E0041}\u{E0100}\u3164")).toBe("a⟨U+E0041⟩⟨U+E0100⟩⟨U+3164⟩");
    expect(visible("⚠\uFE0F\uFE0E\uFE01")).toBe("⚠\uFE0F⟨U+FE0E⟩⟨U+FE01⟩");
    expect(visible("a\uFE0Fb\u034F")).toBe("a⟨U+FE0F⟩b⟨U+034F⟩");
    expect(visible("a\u00ADb\u061Cc\u180Ed")).toBe("a⟨U+00AD⟩b⟨U+061C⟩c⟨U+180E⟩d");
  });
});

describe("splitLines", () => {
  it("drops one trailing newline and reads CRLF", () => {
    expect(splitLines("a\nb\n")).toEqual(["a", "b"]);
    expect(splitLines("a\r\nb")).toEqual(["a", "b"]);
    expect(splitLines("")).toEqual([""]);
    expect(splitLines("a\n\n")).toEqual(["a", ""]);
  });
});

describe("shortHash", () => {
  it("is the first 8 hex of the text's SHA-256, as node computes it", () => {
    for (const text of ["", "abc", "héllo → 日本語 😀", "x".repeat(1000)]) {
      expect(shortHash(text)).toBe(createHash("sha256").update(text).digest("hex").slice(0, 8));
    }
  });

  it("pads right at the block edges: 55, 56, 63 and 64 bytes", () => {
    for (const n of [0, 1, 54, 55, 56, 57, 63, 64, 65, 119, 120, 128]) {
      const text = "a".repeat(n);
      expect(shortHash(text), String(n)).toBe(
        createHash("sha256").update(text).digest("hex").slice(0, 8),
      );
    }
  });

  it("hashes lines joined by a newline", () => {
    expect(linesHash(["a", "b"])).toBe(shortHash("a\nb"));
  });
});
