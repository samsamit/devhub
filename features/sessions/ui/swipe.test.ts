// @vitest-environment happy-dom
// The deck's drag rules (docs/specs/needs-you.md, 4): what may start a drag,
// the axis it locks to, and what a release counts as. A right release on a
// permission grants it, so the rules refuse a release that is short, hurried
// or flung.

import { describe, expect, it } from "vite-plus/test";
import {
  canStartDrag,
  cueFor,
  dragTransform,
  lockAxis,
  releaseOf,
  thresholdFor,
  type Sample,
} from "./swipe.ts";

function cardWith(html: string) {
  const card = document.createElement("div");
  card.innerHTML = html;
  document.body.replaceChildren(card);
  return card;
}

const pointer = (target: Element, extra: Record<string, unknown> = {}) => ({
  target,
  button: 0,
  isPrimary: true,
  pointerType: "mouse",
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  ...extra,
});

describe("canStartDrag", () => {
  const card = cardWith(`
    <h3 id="title">Task</h3>
    <p id="text">Claude wants to use Bash.</p>
    <button id="allow">Allow</button>
    <a id="link" href="#">link</a>
    <input id="other" placeholder="Other…" />
    <textarea id="area"></textarea>
    <label id="choice"><input type="radio" id="radio" /><span id="choice-text">Yes</span></label>
    <pre id="pre"><code id="code">echo 1</code></pre>
    <div data-slot="code-block"><span id="diff-line">+ x</span></div>
    <div data-deck-nodrag><span id="marked">no</span></div>
    <div role="radio" id="aria-radio">r</div>
    <div contenteditable="true" id="editable">e</div>
  `);
  const el = (id: string) => card.querySelector(`#${id}`)!;

  it("starts on the card's own surface: its heading and text", () => {
    expect(canStartDrag(pointer(el("title")), card)).toBe(true);
    expect(canStartDrag(pointer(el("text")), card)).toBe(true);
    expect(canStartDrag(pointer(card), card)).toBe(true);
  });

  it("never starts on a field, a choice, a button, a link, code or a marked part", () => {
    for (const id of [
      "allow",
      "link",
      "other",
      "area",
      "choice",
      "radio",
      "choice-text",
      "pre",
      "code",
      "diff-line",
      "marked",
      "aria-radio",
      "editable",
    ]) {
      expect(canStartDrag(pointer(el(id)), card), id).toBe(false);
    }
  });

  it("takes only a primary pointer's main button, with no modifier keys", () => {
    expect(canStartDrag(pointer(el("text"), { button: 2 }), card)).toBe(false);
    expect(canStartDrag(pointer(el("text"), { isPrimary: false }), card)).toBe(false);
    for (const key of ["altKey", "ctrlKey", "metaKey", "shiftKey"]) {
      expect(canStartDrag(pointer(el("text"), { [key]: true }), card), key).toBe(false);
    }
    expect(canStartDrag(pointer(el("text"), { pointerType: "touch" }), card)).toBe(true);
  });

  it("never starts outside the card", () => {
    const outside = document.createElement("div");
    document.body.append(outside);
    expect(canStartDrag(pointer(outside), card)).toBe(false);
  });
});

describe("lockAxis", () => {
  it("waits for 8px, then takes the axis moved most along", () => {
    expect(lockAxis(5, 5)).toBeNull();
    expect(lockAxis(7, 0)).toBeNull();
    expect(lockAxis(9, 3)).toBe("x");
    expect(lockAxis(-9, 3)).toBe("x");
    expect(lockAxis(3, -9)).toBe("y");
  });
});

/** A steady drag from 0,0 by dx,dy over `ms`, sampled every 16ms, then held still for `hold` ms. */
function drag(dx: number, dy: number, ms: number, hold = 0): Sample[] {
  const out: Sample[] = [];
  const steps = Math.max(1, Math.round(ms / 16));
  for (let i = 0; i <= steps; i++) {
    out.push({ x: (dx * i) / steps, y: (dy * i) / steps, t: (ms * i) / steps });
  }
  if (hold > 0) out.push({ x: dx, y: dy, t: ms + hold });
  return out;
}

describe("releaseOf", () => {
  const width = 600; // the line is at 240px

  it("puts the line at 40% of the card's width, never under 120px", () => {
    expect(thresholdFor(600)).toBe(240);
    expect(thresholdFor(200)).toBe(120);
    expect(thresholdFor(0)).toBe(120);
  });

  it("counts a slow drag past the line, either way", () => {
    expect(releaseOf(drag(260, 10, 600, 120), "x", width)).toEqual({ kind: "right" });
    expect(releaseOf(drag(-260, 10, 600, 120), "x", width)).toEqual({ kind: "left" });
  });

  it("springs back short of the line", () => {
    expect(releaseOf(drag(200, 0, 800, 120), "x", width)).toEqual({
      kind: "spring",
      why: "short",
    });
  });

  it("springs back from a drag past the line done too quickly", () => {
    // 280ms from press to release, slowing to a stop: still too quick.
    expect(releaseOf(drag(300, 0, 200, 80), "x", width)).toEqual({
      kind: "spring",
      why: "hurried",
    });
  });

  it("springs back from a fling: still moving fast when let go", () => {
    // Long enough overall, but the last 100ms move at 2px/ms.
    const samples: Sample[] = [
      { x: 0, y: 0, t: 0 },
      { x: 40, y: 0, t: 400 },
      { x: 240, y: 0, t: 500 },
    ];
    expect(releaseOf(samples, "x", width)).toEqual({ kind: "spring", why: "hurried" });
  });

  it("steps up or down past 80px, quick or not", () => {
    expect(releaseOf(drag(0, -90, 120), "y", width)).toEqual({ kind: "up" });
    expect(releaseOf(drag(0, 90, 120), "y", width)).toEqual({ kind: "down" });
    expect(releaseOf(drag(0, 60, 500), "y", width)).toEqual({ kind: "spring", why: null });
  });

  it("springs back with no axis locked or no movement", () => {
    expect(releaseOf(drag(4, 4, 500), null, width)).toEqual({ kind: "spring", why: null });
    expect(releaseOf([], "x", width)).toEqual({ kind: "spring", why: null });
  });
});

describe("cueFor", () => {
  it("grows with the drag and arms only past the line after 300ms", () => {
    expect(cueFor(0, 600, 1000)).toEqual({ side: null, progress: 0, armed: false });
    expect(cueFor(120, 600, 1000)).toEqual({ side: "right", progress: 0.5, armed: false });
    expect(cueFor(-480, 600, 1000)).toEqual({ side: "left", progress: 1, armed: true });
    expect(cueFor(300, 600, 200)).toEqual({ side: "right", progress: 1, armed: false });
  });
});

describe("dragTransform", () => {
  it("follows the pointer and tilts with a horizontal drag, at most 12°", () => {
    expect(dragTransform(100, 7, "x", false)).toBe("translate3d(100px, 7px, 0) rotate(5deg)");
    expect(dragTransform(-400, 0, "x", false)).toBe("translate3d(-400px, 0px, 0) rotate(-12deg)");
    expect(dragTransform(3, -50, "y", false)).toBe("translate3d(3px, -50px, 0) rotate(0deg)");
  });

  it("under reduced motion moves at most 12px and never tilts", () => {
    expect(dragTransform(400, 0, "x", true)).toBe("translate3d(12px, 0px, 0)");
    expect(dragTransform(-60, 0, "x", true)).toBe("translate3d(-6px, 0px, 0)");
    expect(dragTransform(0, -300, "y", true)).toBe("translate3d(0px, -12px, 0)");
  });
});
