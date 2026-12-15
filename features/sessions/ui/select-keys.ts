// A closed Radix Select picks an option when a letter is typed on its trigger
// (typeahead), unseen and unconfirmed. The composer's pickers sit where the
// user also types shortcuts, so their triggers ignore letters: the list opens
// with Space, Enter or the arrows, and typeahead works inside it.

import type { KeyboardEvent } from "react";

/** For a Select trigger's onKeyDown: stops typeahead on the closed trigger. */
export function ignoreTypeahead(event: KeyboardEvent) {
  const printable = event.key.length === 1 && event.key !== " ";
  if (printable && !event.ctrlKey && !event.metaKey && !event.altKey) event.preventDefault();
}
