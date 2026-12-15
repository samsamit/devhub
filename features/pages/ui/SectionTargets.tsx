// A page's sections as pick targets (page-context.md 4, ADR 0008): while a
// composer picks and takes page sections, a box per section over the page's
// frame, drawn in dev-hub's own DOM from the boxes dev-hub's script measured.
// The frame takes no pointer while picking (theme.css), so a click on what
// the person sees lands on its box. Bigger boxes come first, so the chart in a
// section is the one on top.

import { pickable, usePicking } from "@dev-hub/core/client";
import { useMemo } from "react";
import { findSections } from "../sections.ts";
import type { SectionBox } from "../template.ts";
import { sectionOption } from "./context.ts";

export function SectionTargets({
  page,
  html,
  boxes,
}: {
  page: { id: string; projectId: string; title: string };
  html: string;
  boxes: readonly SectionBox[];
}) {
  const picking = usePicking();
  const sections = useMemo(() => findSections(html), [html]);
  const targets = useMemo(() => {
    const byAnchor = new Map(sections.map((s) => [s.anchor, s] as const));
    const seen = new Set<string>();
    return boxes
      .flatMap((box) => {
        const section = byAnchor.get(box.anchor);
        // Only anchors dev-hub's own scanner found, each once, and only boxes one can see.
        if (!section || seen.has(box.anchor) || box.width < 4 || box.height < 4) return [];
        seen.add(box.anchor);
        return [{ box, option: sectionOption(page, section) }];
      })
      .toSorted((a, b) => b.box.width * b.box.height - a.box.width * a.box.height);
  }, [boxes, sections, page]);
  if (!picking || targets.length === 0 || !picking.accepts(targets[0]!.option)) return null;
  return (
    // Clipped to the frame: a box the page's CSS puts far outside draws nothing there.
    <div
      className="pointer-events-none absolute inset-0 overflow-hidden"
      aria-label="Sections of the page"
    >
      {targets.map(({ box, option }) => (
        <div
          key={option.target}
          {...pickable(option)}
          role="button"
          aria-label={option.title}
          title={option.title}
          className="pointer-events-auto absolute rounded-sm"
          style={{ top: box.top, left: box.left, width: box.width, height: box.height }}
        />
      ))}
    </div>
  );
}
