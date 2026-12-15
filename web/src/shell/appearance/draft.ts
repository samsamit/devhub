// The Settings page's draft of the appearance (docs/specs/appearance.md 8):
// edits stay here, with undo and redo, until Save sends the whole document
// through hub.setAppearance. Pure; colours are re-written by core's colour
// module, as the server does.

import {
  formatColour,
  parseColour,
  type Appearance,
  type AppearanceMode,
  type PresetId,
} from "@dev-hub/core/client";

export type Draft = {
  doc: Appearance;
  past: readonly Appearance[];
  future: readonly Appearance[];
  /** The key of the last edit, when it gave one: edits with the same key in a row are one step (a drag). */
  last?: string;
};

const LIMIT = 100;

export const draftOf = (doc: Appearance): Draft => ({ doc, past: [], future: [] });

/** Key order doesn't make a draft dirty. */
function canonical(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((k) => [k, canonical((value as Record<string, unknown>)[k])]),
  );
}
export const sameDoc = (a: Appearance, b: Appearance) =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

export const isDirty = (draft: Draft, saved: Appearance) => !sameDoc(draft.doc, saved);

/**
 * Applies one change; a change that changes nothing adds no undo step. With
 * `key`, a run of edits under the same key (a slider dragged, a picker moved)
 * is one step.
 */
export function edit(draft: Draft, change: (doc: Appearance) => Appearance, key?: string): Draft {
  const next = change(draft.doc);
  if (sameDoc(next, draft.doc)) return draft;
  if (key !== undefined && draft.last === key) return { ...draft, doc: next, future: [] };
  return {
    doc: next,
    past: [...draft.past, draft.doc].slice(-LIMIT),
    future: [],
    ...(key !== undefined ? { last: key } : {}),
  };
}

export function undo(draft: Draft): Draft {
  const previous = draft.past.at(-1);
  if (!previous) return draft;
  return { doc: previous, past: draft.past.slice(0, -1), future: [draft.doc, ...draft.future] };
}

export function redo(draft: Draft): Draft {
  const [next, ...rest] = draft.future;
  if (!next) return draft;
  return { doc: next, past: [...draft.past, draft.doc], future: rest };
}

/** A colour set (as oklch) or, with null, unpinned. An unreadable value changes nothing. */
export function setColour(
  doc: Appearance,
  mode: AppearanceMode,
  token: string,
  value: string | null,
): Appearance {
  const colours = { ...doc[mode] };
  if (value === null) delete colours[token];
  else {
    const parsed = parseColour(value);
    if (!parsed) return doc;
    colours[token] = formatColour(parsed);
  }
  return { ...doc, [mode]: colours };
}

/** A seed set in both modes (Settings' basics), each value optional. */
export function withColourInBoth(
  doc: Appearance,
  token: string,
  light: string | null,
  dark: string | null,
): Appearance {
  return setColour(setColour(doc, "light", token, light), "dark", token, dark);
}

type Field = Exclude<keyof Appearance, "light" | "dark" | "preset">;

/** A scalar or the mode; undefined clears a scalar back to its default. */
export function setField<K extends Field>(
  doc: Appearance,
  name: K,
  value: Appearance[K] | undefined,
): Appearance {
  const next = { ...doc } as Record<string, unknown>;
  if (value === undefined) delete next[name];
  else next[name] = value;
  return next as Appearance;
}

/** Starts over from a preset: the colours set go, the mode and scalars stay. */
export const pickPreset = (doc: Appearance, preset: PresetId): Appearance => ({
  ...doc,
  preset,
  light: {},
  dark: {},
});
