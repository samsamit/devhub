// The `layout` customisation kind's vocabulary (P8, ADR 0005,
// docs/specs/ticket-layouts.md): rows of three aligned slots, each holding
// items that name a part, the element drawing it and that element's options.
// Pure and browser-safe; `customisation.ts` checks documents against it and
// the generic form offers only what it allows.

import type { Condition } from "./customisation.ts";

/** What can draw a part. */
export const ELEMENTS = ["text", "badge", "chip", "dot", "icon", "link"] as const;
export type Element = (typeof ELEMENTS)[number];

/** A row's slots, in the order they sit. */
export const SLOTS = ["left", "center", "right"] as const;
export type Slot = (typeof SLOTS)[number];

/** core's status tones (`TONES`), plus `auto` (the part's own meaning, else the row's colour) and `muted`. */
export const LAYOUT_TONES = [
  "auto",
  "neutral",
  "info",
  "success",
  "warning",
  "danger",
  "waiting",
  "muted",
] as const;
export type LayoutTone = (typeof LAYOUT_TONES)[number];

export const SIZES = ["xs", "sm", "base"] as const;
export const WEIGHTS = ["normal", "medium", "semibold"] as const;
export const BADGE_STYLES = ["soft", "outline"] as const;
/** What shrinks and hides first when a row runs out of room: low first; keep never. */
export const PRIORITIES = ["keep", "high", "normal", "low"] as const;
export type Priority = (typeof PRIORITIES)[number];

/** Each option's values; true/false for a switch. */
export const LAYOUT_OPTIONS = {
  size: SIZES,
  weight: WEIGHTS,
  tone: LAYOUT_TONES,
  style: BADGE_STYLES,
  mono: "boolean",
  label: "boolean",
  lines: [1, 2],
} as const;
export type LayoutOption = keyof typeof LAYOUT_OPTIONS;

/** The options each element supports (the plan's table); `lines` only on the title part. */
export const ELEMENT_OPTIONS: Readonly<Record<Element, readonly LayoutOption[]>> = {
  text: ["size", "weight", "tone", "mono", "label", "lines"],
  badge: ["size", "weight", "tone", "style", "mono", "label"],
  chip: ["size", "weight", "tone", "label"],
  dot: ["size", "tone"],
  icon: ["size", "weight", "tone", "label"],
  // A link keeps a text's look (T-23): the key as a link stays mono and muted.
  link: ["size", "weight", "tone", "mono", "label"],
};

export type LayoutItem = {
  part: string;
  element: Element;
  size?: (typeof SIZES)[number];
  weight?: (typeof WEIGHTS)[number];
  tone?: LayoutTone;
  style?: (typeof BADGE_STYLES)[number];
  mono?: boolean;
  label?: boolean;
  lines?: 1 | 2;
  when?: Condition[];
  priority?: Priority;
};

export type LayoutRow = {
  left: LayoutItem[];
  center: LayoutItem[];
  right: LayoutItem[];
  when?: Condition[];
};

/** A `layout` field's value: its rows, in order. */
export type Layout = LayoutRow[];

/** What a `layout` kind declares: the part held exactly once, and the elements each part may use. */
export type LayoutKind = {
  kind: "layout";
  /** The part every layout holds exactly once (always shown: no `when`, no priority). */
  title: string;
  /**
   * The elements a part may use, by a fixed part's name or by the type of a
   * part read from records; the first is a newly placed part's. A part with
   * no entry may use `text` only.
   */
  elements: Readonly<Record<string, readonly Element[]>>;
};

export const MAX_ROWS = 6;
/** As many as a conditions list held, and the title: every old slot reads. */
export const MAX_ITEMS = 101;

/** The elements `part` may use, given its type when it is read from records. */
export function elementsFor(
  kind: Pick<LayoutKind, "elements">,
  part: string,
  partTypes: Readonly<Record<string, string>> | undefined,
): readonly Element[] {
  const type = partTypes?.[part];
  return (
    (Object.hasOwn(kind.elements, part) ? kind.elements[part] : undefined) ??
    (type !== undefined && Object.hasOwn(kind.elements, type)
      ? kind.elements[type]
      : undefined) ?? ["text"]
  );
}

/** Whether `element` supports `option` on `part` (`lines` only on the title). */
export const supports = (
  kind: Pick<LayoutKind, "title">,
  part: string,
  element: Element,
  option: LayoutOption,
): boolean =>
  ELEMENT_OPTIONS[element].includes(option) &&
  // The title alone has lines, and no name to show.
  (option === "lines" ? part === kind.title : option !== "label" || part !== kind.title);
