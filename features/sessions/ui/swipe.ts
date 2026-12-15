// The Needs you deck's drag rules (docs/specs/needs-you.md, 4), pure so they
// can be tested alone. A right release on a permission grants it, so a
// horizontal release counts only when it is far enough, long enough and not
// a fling; anything less springs back. Up and down only step, so they need
// distance alone.

/** How far a press moves before it is a drag, and locks to an axis. */
const DEAD_ZONE = 8;
/** A horizontal release needs this long from press to release. */
const MIN_MS = 300;
/** …and the pointer slower than this (px/ms) over its last {@link SPEED_WINDOW} ms. */
const MAX_SPEED = 1.5;
const SPEED_WINDOW = 100;
/** A vertical release steps past this. */
const STEP_PX = 80;
/** The most a card tilts, and how far it may move under reduced motion. */
const MAX_TILT = 12;
const REDUCED_PX = 12;

export type Axis = "x" | "y";
export type Sample = { x: number; y: number; t: number };
export type Release =
  | { kind: "right" | "left" | "up" | "down" }
  /** `why` says what a horizontal release lacked: the distance, or calm (too quick, a fling). */
  | { kind: "spring"; why: "short" | "hurried" | null };

type PointerLike = {
  target: EventTarget | null;
  button: number;
  isPrimary: boolean;
  pointerType: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
};

/**
 * What never starts a drag: whatever takes input or a click, or holds text a
 * person might select. So typing in the Other box, choosing an option or
 * selecting a command never moves the card.
 */
const NO_DRAG = [
  "button",
  "a",
  "input",
  "textarea",
  "select",
  "label",
  "summary",
  "pre",
  "code",
  "[contenteditable]:not([contenteditable=false])",
  "[role=button]",
  "[role=link]",
  "[role=radio]",
  "[role=checkbox]",
  "[role=textbox]",
  "[role=slider]",
  "[role=tab]",
  "[role=menuitem]",
  "[data-slot^=code-block]",
  "[data-deck-nodrag]",
].join(",");

/** Whether a press may start dragging `card`: its main button, on its own surface. */
export function canStartDrag(event: PointerLike, card: Element): boolean {
  if (event.button !== 0 || !event.isPrimary) return false;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  const target = event.target;
  if (!(target instanceof Element) || !card.contains(target)) return false;
  const blocked = target.closest(NO_DRAG);
  return blocked === null || !card.contains(blocked);
}

/** The axis a drag locks to once it has moved past the dead zone; null before. */
export function lockAxis(dx: number, dy: number): Axis | null {
  if (Math.hypot(dx, dy) <= DEAD_ZONE) return null;
  return Math.abs(dx) >= Math.abs(dy) ? "x" : "y";
}

/** Where a horizontal release counts: 40% of the card's width, at least 120px. */
export const thresholdFor = (width: number) => Math.max(120, 0.4 * width);

/** The pointer's speed (px/ms) over its last moments. */
function speedAtEnd(samples: readonly Sample[]): number {
  const last = samples.at(-1)!;
  let from = samples.length - 1;
  while (from > 0 && last.t - samples[from - 1]!.t <= SPEED_WINDOW) from--;
  // With nothing else in the window, measure from the sample before it.
  if (from === samples.length - 1 && from > 0) from--;
  const first = samples[from]!;
  const dt = last.t - first.t;
  return dt <= 0 ? 0 : Math.abs(last.x - first.x) / dt;
}

/** What a release counts as, from the drag's samples (press first). */
export function releaseOf(samples: readonly Sample[], axis: Axis | null, width: number): Release {
  const first = samples[0];
  const last = samples.at(-1);
  if (!first || !last || axis === null) return { kind: "spring", why: null };
  const dx = last.x - first.x;
  const dy = last.y - first.y;
  if (axis === "y") {
    if (Math.abs(dy) < STEP_PX) return { kind: "spring", why: null };
    return { kind: dy < 0 ? "up" : "down" };
  }
  if (Math.abs(dx) < thresholdFor(width)) return { kind: "spring", why: "short" };
  if (last.t - first.t < MIN_MS || speedAtEnd(samples) > MAX_SPEED) {
    return { kind: "spring", why: "hurried" };
  }
  return { kind: dx > 0 ? "right" : "left" };
}

/** The cue a horizontal drag shows: its side, how near the line (0–1), and whether a release now counts. */
export function cueFor(dx: number, width: number, elapsed: number) {
  const progress = Math.min(1, Math.abs(dx) / thresholdFor(width));
  return {
    side: dx > 0 ? ("right" as const) : dx < 0 ? ("left" as const) : null,
    progress,
    armed: progress >= 1 && elapsed >= MIN_MS,
  };
}

const clamp = (n: number, max: number) => Math.max(-max, Math.min(max, n));

/** The front card's transform mid-drag. Reduced motion: a nudge along the axis, no tilt. */
export function dragTransform(dx: number, dy: number, axis: Axis, reduced: boolean): string {
  if (reduced) {
    const x = axis === "x" ? clamp(Math.round(dx / 10), REDUCED_PX) : 0;
    const y = axis === "y" ? clamp(Math.round(dy / 10), REDUCED_PX) : 0;
    return `translate3d(${x}px, ${y}px, 0)`;
  }
  const tilt = axis === "x" ? clamp(Math.round(dx / 20), MAX_TILT) : 0;
  return `translate3d(${dx}px, ${dy}px, 0) rotate(${tilt}deg)`;
}
