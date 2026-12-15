// The appearance in the browser (docs/specs/appearance.md 6, D13). The first
// paint comes from `/api/appearance.css`, linked in index.html's head
// (`<link id="dh-appearance">`). From then on each `hub.appearance` event
// carries the document; this window resolves it with core's shared modules
// and puts the CSS in place of the link, and sets the `dark` class on <html>
// from the mode (system follows the computer). No reload.

import { appearanceCss, MODE_VARIABLE } from "../appearance/css.ts";
import { resolveAppearance } from "../appearance/derive.ts";
import type { Appearance } from "../appearance/document.ts";
import type { AppearanceEvent } from "../appearance/verbs.ts";
import type { HubEvent } from "../events.ts";
import { callVerb } from "./call-verb.ts";
import { listenToHub } from "./shared-events.ts";
import { observable } from "./store.ts";

export type ThemeMode = Appearance["mode"];

/** The element the appearance's CSS is in: the head's link at first, then a style. */
export const APPEARANCE_ELEMENT_ID = "dh-appearance";

const DARK_QUERY = "(prefers-color-scheme: dark)";

/** Counts the appearances this window applied; what draws from the tokens (pages) redraws on it. */
export const appearanceVersion = observable(0);

/** The latest change this window heard of, with who made it; null until one arrives. */
export const latestAppearance = observable<AppearanceEvent | null>(null);

let mode: ThemeMode = "system";
let media: MediaQueryList | undefined;

const isMode = (v: string): v is ThemeMode => v === "system" || v === "light" || v === "dark";

function setDarkClass() {
  const dark = mode === "dark" || (mode === "system" && Boolean(media?.matches));
  document.documentElement.classList.toggle("dark", dark);
}

/**
 * Sets the `dark` class from the mode the head's stylesheet names, and keeps
 * it in step with the computer's setting in system mode. Call once, before
 * the first render.
 */
export function startAppearance(): void {
  media ??= typeof matchMedia === "function" ? matchMedia(DARK_QUERY) : undefined;
  media?.addEventListener("change", setDarkClass);
  const named = getComputedStyle(document.documentElement).getPropertyValue(MODE_VARIABLE).trim();
  mode = isMode(named) ? named : "system";
  setDarkClass();
}

/** What this window applied last, so a catch-up that changes nothing redraws nothing. */
let applied: string | undefined;

/** Puts an appearance in force in this window: its CSS, and the mode's class. */
export function applyAppearance(appearance: Appearance): void {
  const css = appearanceCss(resolveAppearance(appearance));
  if (css === applied) return;
  applied = css;
  const existing = document.getElementById(APPEARANCE_ELEMENT_ID);
  if (existing instanceof HTMLStyleElement) {
    existing.textContent = css;
  } else {
    const style = document.createElement("style");
    style.id = `${APPEARANCE_ELEMENT_ID}-next`;
    style.textContent = css;
    // In before the link goes, so nothing paints without either.
    if (existing) existing.after(style);
    else document.head.append(style);
    existing?.remove();
    style.id = APPEARANCE_ELEMENT_ID;
  }
  mode = appearance.mode;
  setDarkClass();
  appearanceVersion.set(appearanceVersion.get() + 1);
}

/** The latest revision this window heard of, so a catch-up can tell a missed change. */
let heard: number | undefined;

function onEvent(event: HubEvent) {
  if (event.type !== "hub.appearance") return;
  const change = event as unknown as AppearanceEvent;
  applyAppearance(change.appearance);
  heard = change.revision;
  latestAppearance.set(change);
}

/** Catches up after the socket was down: a change may have been missed. */
async function catchUp() {
  try {
    const out = await callVerb<Omit<AppearanceEvent, "type">>("hub.appearance", {});
    applyAppearance(out.appearance);
    // A change made while this window wasn't listening is told as any other
    // (an agent's shows its notice); the first catch-up only notes where it stands.
    const missed = heard !== undefined && out.revision > heard;
    heard = out.revision;
    if (missed) latestAppearance.set({ type: "hub.appearance", ...out });
  } catch {
    // The next event or reconnect tries again; the page keeps what it shows.
  }
}

/**
 * Applies every change from now on, in this window. Call once a paired app
 * starts. It catches up once too: a change may have come between the head's
 * stylesheet and the socket (a page left on the pairing screen).
 */
export function followAppearance(): () => void {
  const stop = listenToHub({ onEvent, onReconnect: () => void catchUp() });
  void catchUp();
  return stop;
}
