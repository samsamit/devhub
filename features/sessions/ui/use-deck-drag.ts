// Dragging the deck's front card (docs/specs/needs-you.md, 4) with plain
// pointer events. Mid-drag it writes the card's transform and cue straight to
// the element (CSS variables and data attributes), so a drag never re-renders
// the card; the release is decided by swipe.ts's rules and handed to the deck.
//
// A drag belongs to one pointer on one card element, from its press to its
// release. Anything that breaks that (the pointer lost or let go out of
// sight, a second pointer, another card in front) ends it with no answer.

import { useCallback, useEffect, useRef, type PointerEvent } from "react";
import {
  canStartDrag,
  cueFor,
  dragTransform,
  lockAxis,
  releaseOf,
  type Axis,
  type Release,
  type Sample,
} from "./swipe.ts";

type Drag = {
  pointerId: number;
  /** The card pressed: a drag never carries over to another card. */
  card: HTMLElement;
  samples: Sample[];
  axis: Axis | null;
  width: number;
};

const reducedMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

function sample(event: PointerEvent): Sample {
  return { x: event.clientX, y: event.clientY, t: performance.now() };
}

/** Puts the card back where it rests, springing unless `still`. */
export function rest(card: HTMLElement, still = false) {
  card.style.transition = still ? "" : "transform 200ms ease-out";
  card.style.transform = "";
  card.style.removeProperty("--deck-right");
  card.style.removeProperty("--deck-left");
  delete card.dataset.cue;
  delete card.dataset.armed;
  delete card.dataset.dragging;
  document.body.style.removeProperty("user-select");
}

/**
 * The front card's pointer handlers. `onRelease` gets what a drag counted as;
 * a release that answers or steps (it returns true) leaves the card where it
 * was let go, for its exit to start from; anything else springs back here.
 */
export function useDeckDrag(onRelease: (release: Release) => boolean) {
  const drag = useRef<Drag | null>(null);

  /** Ends the drag with no answer, the card back at rest. */
  const drop = useCallback(() => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.card.hasPointerCapture?.(d.pointerId)) d.card.releasePointerCapture(d.pointerId);
    rest(d.card, !d.card.isConnected);
  }, []);
  // The deck going away mid-drag leaves nothing behind (the page's text stays selectable).
  useEffect(() => drop, [drop]);

  /** The drag an event belongs to; any other pointer or card ends it. */
  const ours = (event: PointerEvent<HTMLElement>): Drag | null => {
    const d = drag.current;
    if (!d) return null;
    if (d.pointerId !== event.pointerId || d.card !== event.currentTarget) {
      drop();
      return null;
    }
    return d;
  };

  const onPointerDown = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      // A second pointer, or a press the last drag never saw end: no drag goes on.
      if (drag.current) {
        drop();
        return;
      }
      const card = event.currentTarget;
      if (!canStartDrag(event, card)) return;
      drag.current = {
        pointerId: event.pointerId,
        card,
        samples: [sample(event)],
        axis: null,
        width: card.getBoundingClientRect().width,
      };
      // Held from the press, so the release always comes back here.
      card.setPointerCapture?.(event.pointerId);
    },
    [drop],
  );

  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const d = ours(event);
    if (!d) return;
    // A mouse let go where the card didn't hear it: the drag is over.
    if (event.pointerType === "mouse" && (event.buttons & 1) === 0) {
      drop();
      return;
    }
    const card = d.card;
    d.samples.push(sample(event));
    const first = d.samples[0]!;
    const dx = event.clientX - first.x;
    const dy = event.clientY - first.y;
    if (d.axis === null) {
      d.axis = lockAxis(dx, dy);
      if (d.axis === null) return;
      card.dataset.dragging = "";
      card.style.transition = "none";
      // No text selection while the card moves.
      document.getSelection()?.removeAllRanges();
      document.body.style.setProperty("user-select", "none");
    }
    event.preventDefault();
    card.style.transform = dragTransform(dx, dy, d.axis, reducedMotion());
    if (d.axis === "x") {
      const cue = cueFor(dx, d.width, performance.now() - first.t);
      card.style.setProperty("--deck-right", String(cue.side === "right" ? cue.progress : 0));
      card.style.setProperty("--deck-left", String(cue.side === "left" ? cue.progress : 0));
      if (cue.side) card.dataset.cue = cue.side;
      else delete card.dataset.cue;
      if (cue.armed) card.dataset.armed = "";
      else delete card.dataset.armed;
    }
  };

  const onPointerUp = (event: PointerEvent<HTMLElement>) => {
    const d = ours(event);
    if (!d) return;
    drag.current = null;
    const card = d.card;
    if (card.hasPointerCapture?.(d.pointerId)) card.releasePointerCapture(d.pointerId);
    if (d.axis === null) return; // A press, not a drag: clicks and focus go on as usual.
    d.samples.push(sample(event));
    const release = releaseOf(d.samples, d.axis, d.width);
    if (release.kind !== "spring" && onRelease(release)) {
      // The card leaves from where it was let go; its exit animation starts there.
      card.style.transition = "";
      delete card.dataset.dragging;
      document.body.style.removeProperty("user-select");
      return;
    }
    if (release.kind === "spring") onRelease(release);
    rest(card);
  };

  /** A cancelled or lost pointer never answers. */
  const onPointerCancel = (event: PointerEvent<HTMLElement>) => {
    if (drag.current?.pointerId === event.pointerId) drop();
  };

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onLostPointerCapture: onPointerCancel,
    /** Ends a drag in progress (the front card changed under it). */
    drop,
  };
}
