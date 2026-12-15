// Keyboard shortcuts, as plain data: parsing, matching key events and showing
// them. Pure; the shell's global key handler wraps `createKeyMatcher`.
//
// A shortcut is one chord ("mod+shift+o", "?") or a sequence of chords
// separated by spaces ("g s"). `mod` is ⌘ on macOS and Ctrl elsewhere.
// Letters and named keys ("enter", "backspace", "f2", "arrowup") compare
// with shift as written; a symbol ("?", "/", ".") compares its character
// only, since which shift state types it depends on the keyboard layout.

/** The fields of a KeyboardEvent the matcher reads. */
export type KeyInput = {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
};

export type Chord = {
  key: string;
  mod: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
};

const MODIFIER_KEYS = new Set(["shift", "control", "alt", "meta", "os", "capslock", "altgraph"]);

export function parseChord(text: string): Chord {
  const parts = text.toLowerCase().split("+");
  // "mod++" names the plus key.
  const key = text.endsWith("++") ? "+" : (parts.pop() ?? "");
  const has = (m: string) => parts.includes(m);
  return {
    key,
    mod: has("mod"),
    ctrl: has("ctrl"),
    alt: has("alt"),
    shift: has("shift"),
    meta: has("meta") || has("cmd"),
  };
}

export const parseShortcut = (shortcut: string): Chord[] =>
  shortcut.trim().split(/\s+/).filter(Boolean).map(parseChord);

/** A key named by its character, not a letter, digit or named key: shift is ignored for it. */
const isSymbol = (key: string) => key.length === 1 && !/[a-z0-9]/.test(key);

const BRACKETS: Record<string, string> = { "[": "BracketLeft", "]": "BracketRight" };

/**
 * "[" and "]" by the key's place (right of P) where the layout puts a letter
 * or a dead key there (Å and ¨ on a Nordic one), and with Alt, which types
 * other characters on a Mac. Another symbol there keeps its own shortcut
 * (⌘+ zooms on a German layout), and so does Shift (⌘⇧[ switches tabs).
 */
const isBracketPlace = (chord: Chord, event: KeyInput) =>
  event.code !== undefined &&
  event.code === BRACKETS[chord.key] &&
  !event.shiftKey &&
  (chord.alt || event.key === "Dead" || /^\p{L}$/u.test(event.key));

export function matchChord(chord: Chord, event: KeyInput, mac: boolean): boolean {
  const wantMeta = chord.meta || (chord.mod && mac);
  const wantCtrl = chord.ctrl || (chord.mod && !mac);
  if (event.metaKey !== wantMeta || event.ctrlKey !== wantCtrl || event.altKey !== chord.alt) {
    return false;
  }
  const key = event.key.toLowerCase();
  if (isSymbol(chord.key)) return key === chord.key || isBracketPlace(chord, event);
  if (event.shiftKey !== chord.shift) return false;
  if (key === chord.key) return true;
  // A letter under a modifier can come out as another character on some
  // layouts; fall back to the physical key then.
  return (
    /^[a-z]$/.test(chord.key) &&
    !/^[a-z]$/.test(key) &&
    event.code === `Key${chord.key.toUpperCase()}`
  );
}

/** Whether a single chord holds Ctrl or ⌘ (so it may fire while the user types). */
export const hasCommandModifier = (chord: Chord) => chord.mod || chord.ctrl || chord.meta;

/**
 * Roles whose element acts on printable keys itself: a closed select's
 * trigger (role combobox) picks an option by typeahead, so a shortcut typed
 * there would change it.
 */
const KEY_ROLES = new Set(["combobox", "textbox", "searchbox", "spinbutton"]);

/**
 * Whether an element takes typed text or acts on printable keys: inputs,
 * textareas, selects, contenteditable and elements with a role like combobox.
 */
export function isTypingTarget(target: unknown): boolean {
  if (typeof target !== "object" || target === null) return false;
  const el = target as {
    tagName?: string;
    type?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
  };
  if (el.isContentEditable) return true;
  const role = el.getAttribute?.("role");
  if (role && KEY_ROLES.has(role.toLowerCase())) return true;
  const tag = el.tagName?.toUpperCase();
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag !== "INPUT") return false;
  const type = (el.type ?? "text").toLowerCase();
  return !["button", "checkbox", "radio", "range", "submit", "reset", "color", "file"].includes(
    type,
  );
}

export const isModifierKey = (key: string) => MODIFIER_KEYS.has(key.toLowerCase());

export type Binding = { id: string; shortcut: string };

export type MatchResult = { kind: "match"; id: string } | { kind: "pending" } | { kind: "none" };

/**
 * Matches key events against bindings, following sequences ("g s") across
 * events. While the user types (`typing`), only single chords with Ctrl or ⌘
 * count. A sequence waits at most `timeout` ms between keys.
 */
export function createKeyMatcher(bindings: readonly Binding[], mac: boolean, timeout = 1500) {
  const parsed = bindings.map((b) => ({ id: b.id, chords: parseShortcut(b.shortcut) }));
  let partial: { id: string; chords: Chord[] }[] = [];
  let step = 0;
  let at = 0;

  function handle(event: KeyInput, typing: boolean, now: number): MatchResult {
    if (isModifierKey(event.key)) return partial.length ? { kind: "pending" } : { kind: "none" };
    if (partial.length && now - at > timeout) partial = [];
    const candidates = partial.length ? partial : parsed;
    const index = partial.length ? step : 0;
    const hits = candidates.filter((b) => {
      const chord = b.chords[index];
      if (!chord || !matchChord(chord, event, mac)) return false;
      return !typing || (b.chords.length === 1 && hasCommandModifier(chord));
    });
    const done = hits.find((b) => b.chords.length === index + 1);
    if (done) {
      partial = [];
      return { kind: "match", id: done.id };
    }
    if (hits.length) {
      partial = hits;
      step = index + 1;
      at = now;
      return { kind: "pending" };
    }
    // A wrong second key ends the sequence; it may start another one.
    if (partial.length) {
      partial = [];
      return handle(event, typing, now);
    }
    return { kind: "none" };
  }

  return {
    handle,
    reset: () => {
      partial = [];
    },
  };
}

// --- Showing shortcuts --------------------------------------------------------

const MAC_MODS = { ctrl: "⌃", alt: "⌥", shift: "⇧", meta: "⌘" };
const OTHER_MODS = { ctrl: "Ctrl", alt: "Alt", shift: "Shift", meta: "Win" };

const NAMED: Record<string, [mac: string, other: string]> = {
  enter: ["↵", "Enter"],
  escape: ["Esc", "Esc"],
  backspace: ["⌫", "Backspace"],
  delete: ["⌦", "Delete"],
  arrowup: ["↑", "↑"],
  arrowdown: ["↓", "↓"],
  arrowleft: ["←", "←"],
  arrowright: ["→", "→"],
  tab: ["⇥", "Tab"],
  space: ["Space", "Space"],
  // A pointer gesture shown with a modifier, e.g. "alt+click" (a chip's menu).
  click: ["Click", "Click"],
};

/** One chord's keys, each as shown on a key cap: ["⌘", "⇧", "O"] or ["Ctrl", "Shift", "O"]. */
export function chordKeys(chord: Chord, mac: boolean): string[] {
  const mods = mac ? MAC_MODS : OTHER_MODS;
  const keys: string[] = [];
  // macOS order: ⌃ ⌥ ⇧ ⌘.
  if (chord.ctrl || (chord.mod && !mac)) keys.push(mods.ctrl);
  if (chord.alt) keys.push(mods.alt);
  if (chord.shift && !isSymbol(chord.key)) keys.push(mods.shift);
  if (chord.meta || (chord.mod && mac)) keys.push(mods.meta);
  const named = NAMED[chord.key];
  keys.push(named ? named[mac ? 0 : 1] : chord.key.toUpperCase());
  return keys;
}

/** Each chord's keys, for key caps: [["G"], ["S"]] for "g s". */
export const shortcutKeys = (shortcut: string, mac: boolean): string[][] =>
  parseShortcut(shortcut).map((c) => chordKeys(c, mac));

/** As text, e.g. "⇧⌘O" on macOS, "Ctrl+Shift+O" elsewhere, "G S" for a sequence. */
export const formatShortcut = (shortcut: string, mac: boolean): string =>
  shortcutKeys(shortcut, mac)
    .map((keys) => keys.join(mac ? "" : "+"))
    .join(" ");

/**
 * A shortcut as `aria-keyshortcuts` reads it ("Meta+Shift+O", "Control+B"),
 * or undefined for a sequence ("p x"): spaces there separate alternatives, so
 * "P X" would mean P or X.
 */
export function ariaShortcut(shortcut: string, mac: boolean): string | undefined {
  const chords = parseShortcut(shortcut);
  if (chords.length !== 1) return undefined;
  const chord = chords[0]!;
  const keys: string[] = [];
  if (chord.ctrl || (chord.mod && !mac)) keys.push("Control");
  if (chord.alt) keys.push("Alt");
  if (chord.shift && !isSymbol(chord.key)) keys.push("Shift");
  if (chord.meta || (chord.mod && mac)) keys.push("Meta");
  const named: Record<string, string> = {
    enter: "Enter",
    escape: "Escape",
    backspace: "Backspace",
    delete: "Delete",
    arrowup: "ArrowUp",
    arrowdown: "ArrowDown",
    arrowleft: "ArrowLeft",
    arrowright: "ArrowRight",
    tab: "Tab",
    space: "Space",
  };
  keys.push(named[chord.key] ?? chord.key.toUpperCase());
  return keys.join("+");
}

/** The browser's platform as it names it (`MacIntel`, `Win32`, `Linux x86_64`); "" outside one. */
const browserPlatform = (): string =>
  typeof navigator === "undefined"
    ? ""
    : ((navigator as { userAgentData?: { platform?: string } }).userAgentData?.platform ??
      navigator.platform ??
      navigator.userAgent);

/** Whether this browser runs on Apple's platforms, where `mod` is ⌘. */
export const isMac: boolean = /mac|iphone|ipad|ipod/i.test(browserPlatform());

/**
 * The label of a "reveal in the file browser" action, after the platform:
 * Show in Finder on macOS, Show in Explorer on Windows, Show in file manager
 * elsewhere. dev-hub runs on the person's own machine, so the browser's
 * platform is the one the file browser opens on.
 */
export function revealLabel(platform: string = browserPlatform()): string {
  if (/mac/i.test(platform)) return "Show in Finder";
  if (/win/i.test(platform)) return "Show in Explorer";
  return "Show in file manager";
}
