// Find-and-replace edits: how agents change a long text (a page, the lead's
// notes) without resending it. Server code only.

import { VerbFailure } from "./verbs.ts";

/** One find-and-replace change to a text. */
export type TextEdit = { find: string; replace: string };

/**
 * The text after each edit in turn, all or none: each `find` must be in it
 * exactly once when its turn comes, else a VerbFailure names the edit and
 * `what` the text is ("the page").
 */
export function applyEdits(text: string, edits: readonly TextEdit[], what: string): string {
  let out = text;
  edits.forEach(({ find, replace }, i) => {
    const at = out.indexOf(find);
    const which = `edit ${i + 1} of ${edits.length}`;
    if (find.length === 0) throw new VerbFailure(`${which}: find is empty`);
    if (at < 0)
      throw new VerbFailure(`${which}: its find text isn't in ${what}; nothing was saved`);
    if (out.indexOf(find, at + 1) >= 0) {
      throw new VerbFailure(
        `${which}: its find text is in ${what} more than once; add context to make it unique. ` +
          "Nothing was saved",
      );
    }
    out = out.slice(0, at) + replace + out.slice(at + find.length);
  });
  return out;
}
