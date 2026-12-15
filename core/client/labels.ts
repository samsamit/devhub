// How a stored name reads to people: `in_progress` is "In progress", `todo`
// is "Todo". Features keep names such as a ticket's state as lowercase words
// joined by `_` (a project's own, or Linear's slugged); every place a person
// reads one shows it through `nameLabel`, so all of them speak one vocabulary.

/**
 * A name as a label: its `_` runs as spaces, the first letter capitalised.
 * The `s_` a slug puts before a leading digit goes (`s_1_ready` is "1 ready").
 */
export function nameLabel(name: string): string {
  const words = name
    .replace(/^s_(?=\d)/, "")
    .replace(/_+/g, " ")
    .trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : name;
}
