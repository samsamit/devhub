import { describe, expect, it } from "vite-plus/test";
import {
  ariaShortcut,
  createKeyMatcher,
  formatShortcut,
  isTypingTarget,
  matchChord,
  parseChord,
  revealLabel,
  shortcutKeys,
  type KeyInput,
} from "./keys.ts";

const key = (k: string, mods: Partial<KeyInput> = {}): KeyInput => ({
  key: k,
  code: /^[a-z]$/i.test(k) ? `Key${k.toUpperCase()}` : undefined,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

describe("matchChord", () => {
  it("maps mod to ⌘ on macOS and Ctrl elsewhere", () => {
    const chord = parseChord("mod+k");
    expect(matchChord(chord, key("k", { metaKey: true }), true)).toBe(true);
    expect(matchChord(chord, key("k", { ctrlKey: true }), true)).toBe(false);
    expect(matchChord(chord, key("k", { ctrlKey: true }), false)).toBe(true);
    expect(matchChord(chord, key("k", { metaKey: true }), false)).toBe(false);
  });

  it("requires exactly the modifiers written", () => {
    const chord = parseChord("mod+shift+o");
    expect(matchChord(chord, key("O", { metaKey: true, shiftKey: true }), true)).toBe(true);
    expect(matchChord(chord, key("o", { metaKey: true }), true)).toBe(false);
    expect(matchChord(parseChord("g"), key("g", { altKey: true }), true)).toBe(false);
  });

  it("matches a symbol by its character, whatever shift typed it", () => {
    // "?" is Shift+/ on US layouts and Shift++ on Nordic ones.
    expect(matchChord(parseChord("?"), key("?", { shiftKey: true }), true)).toBe(true);
    expect(matchChord(parseChord("/"), key("/", { shiftKey: true }), false)).toBe(true);
  });

  it("finds the brackets by their place where a layout has a letter or a dead key there", () => {
    const back = (k: string, more = {}, code = "BracketLeft") =>
      matchChord(parseChord("mod+["), key(k, { metaKey: true, code, ...more }), true);
    expect(back("[")).toBe(true);
    expect(back("å")).toBe(true);
    expect(back("Å", { shiftKey: true })).toBe(false);
    expect(back("ü", {}, "KeyU")).toBe(false);
    const forward = (k: string) =>
      matchChord(parseChord("mod+]"), key(k, { metaKey: true, code: "BracketRight" }), true);
    expect(forward("Dead")).toBe(true);
    // ⌘+ on a German layout zooms.
    expect(forward("+")).toBe(false);
  });

  it("falls back to the physical key when a modifier changes the letter", () => {
    expect(matchChord(parseChord("mod+b"), key("∫", { metaKey: true, code: "KeyB" }), true)).toBe(
      true,
    );
  });
});

describe("ariaShortcut", () => {
  it("says one chord in aria-keyshortcuts' words, and nothing for a sequence", () => {
    expect(ariaShortcut("mod+shift+o", true)).toBe("Shift+Meta+O");
    expect(ariaShortcut("mod+b", false)).toBe("Control+B");
    expect(ariaShortcut("escape", true)).toBe("Escape");
    expect(ariaShortcut("p x", true)).toBeUndefined();
  });
});

describe("isTypingTarget", () => {
  it("is true for text fields, textareas, selects and contenteditable", () => {
    expect(isTypingTarget({ tagName: "INPUT", type: "text" })).toBe(true);
    expect(isTypingTarget({ tagName: "INPUT", type: "search" })).toBe(true);
    expect(isTypingTarget({ tagName: "TEXTAREA" })).toBe(true);
    expect(isTypingTarget({ tagName: "SELECT" })).toBe(true);
    expect(isTypingTarget({ tagName: "DIV", isContentEditable: true })).toBe(true);
  });
  it("is true for elements acting on printable keys, like a select's trigger", () => {
    const withRole = (role: string) => ({
      tagName: "BUTTON",
      getAttribute: (name: string) => (name === "role" ? role : null),
    });
    expect(isTypingTarget(withRole("combobox"))).toBe(true);
    expect(isTypingTarget(withRole("textbox"))).toBe(true);
    expect(isTypingTarget(withRole("tab"))).toBe(false);
  });
  it("is false for buttons, checkboxes and plain elements", () => {
    expect(isTypingTarget({ tagName: "INPUT", type: "checkbox" })).toBe(false);
    expect(isTypingTarget({ tagName: "BUTTON" })).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});

describe("createKeyMatcher", () => {
  const bindings = [
    { id: "palette", shortcut: "mod+k" },
    { id: "help", shortcut: "?" },
    { id: "sidebar", shortcut: "g s" },
    { id: "center", shortcut: "g c" },
  ];

  it("matches single chords", () => {
    const m = createKeyMatcher(bindings, true);
    expect(m.handle(key("k", { metaKey: true }), false, 0)).toEqual({
      kind: "match",
      id: "palette",
    });
    expect(m.handle(key("?", { shiftKey: true }), false, 0)).toEqual({ kind: "match", id: "help" });
    expect(m.handle(key("x"), false, 0)).toEqual({ kind: "none" });
  });

  it("follows a sequence and ignores modifier presses in between", () => {
    const m = createKeyMatcher(bindings, true);
    expect(m.handle(key("g"), false, 0)).toEqual({ kind: "pending" });
    expect(m.handle(key("Shift"), false, 10)).toEqual({ kind: "pending" });
    expect(m.handle(key("c"), false, 20)).toEqual({ kind: "match", id: "center" });
  });

  it("drops a sequence after the timeout or a wrong key", () => {
    const m = createKeyMatcher(bindings, true, 1000);
    m.handle(key("g"), false, 0);
    expect(m.handle(key("s"), false, 2000)).toEqual({ kind: "none" });
    m.handle(key("g"), false, 3000);
    expect(m.handle(key("x"), false, 3100)).toEqual({ kind: "none" });
    // The wrong key may start a new sequence.
    m.handle(key("g"), false, 4000);
    expect(m.handle(key("g"), false, 4100)).toEqual({ kind: "pending" });
    expect(m.handle(key("s"), false, 4200)).toEqual({ kind: "match", id: "sidebar" });
  });

  it("while typing, only takes Ctrl/⌘ chords", () => {
    const m = createKeyMatcher(bindings, false);
    expect(m.handle(key("g"), true, 0)).toEqual({ kind: "none" });
    expect(m.handle(key("s"), true, 10)).toEqual({ kind: "none" });
    expect(m.handle(key("?", { shiftKey: true }), true, 20)).toEqual({ kind: "none" });
    expect(m.handle(key("k", { ctrlKey: true }), true, 30)).toEqual({
      kind: "match",
      id: "palette",
    });
  });
});

describe("showing shortcuts", () => {
  it("uses symbols on macOS and words elsewhere", () => {
    expect(formatShortcut("mod+shift+o", true)).toBe("⇧⌘O");
    expect(formatShortcut("mod+shift+o", false)).toBe("Ctrl+Shift+O");
    expect(formatShortcut("mod+enter", true)).toBe("⌘↵");
    expect(formatShortcut("?", true)).toBe("?");
  });
  it("splits a sequence into chords", () => {
    expect(shortcutKeys("g s", false)).toEqual([["G"], ["S"]]);
    expect(shortcutKeys("mod+backspace", false)).toEqual([["Ctrl", "Backspace"]]);
  });
});

describe("revealLabel", () => {
  it("names the file browser of the browser's platform", () => {
    expect(revealLabel("MacIntel")).toBe("Show in Finder");
    expect(revealLabel("macOS")).toBe("Show in Finder");
    expect(revealLabel("Win32")).toBe("Show in Explorer");
    expect(revealLabel("Windows")).toBe("Show in Explorer");
    expect(revealLabel("Linux x86_64")).toBe("Show in file manager");
    expect(revealLabel("")).toBe("Show in file manager");
  });
});
