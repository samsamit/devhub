// Conditions (P8): whether a customisation's entry shows now. Evaluated by one
// pure function, in the browser and, for triggers, on the server (ADR 0014);
// customisation.ts validates (`checkConditions`).
//
// A view builds a small facts object for its item: each of the customisation
// item's subjects (its type and values, as the item resolves them) with the
// item's value, e.g.
//   Object.fromEntries(c.subjects.map((s) => [s.name, { ...s, value: values[s.name] }]))
// and asks `holds(when, facts)`. All of `when` must hold. A `rules` field
// asks `passes(rules, facts)`: any one rule holding is enough. The stale-name rule:
// a condition on a subject that no longer exists, with an operator its type no
// longer allows, or naming a value its subject no longer offers, does not
// hold, so its entry shows nothing. That is why a fact carries its type and
// values, not just its value.

import {
  OPERATORS,
  type Condition,
  type Entry,
  type SubjectType,
  type Tone,
} from "./customisation.ts";
import { SLOTS, type LayoutItem, type LayoutRow, type Slot } from "./layout.ts";

export type FactValue = string | number | boolean | null | undefined;

/** One subject's value now, with its type and, for enum and choice, the values it offers. */
export type Fact = { type: SubjectType; value: FactValue; values?: readonly string[] };

/** Per subject name, its fact. A subject left out reads as gone. */
export type Facts = Readonly<Record<string, Fact>>;

/** No value, an empty or blank text, zero (a thread with no comments) or false. */
const isEmpty = (value: FactValue) =>
  value === undefined ||
  value === null ||
  value === false ||
  value === 0 ||
  (typeof value === "string" && value.trim() === "");

function holdsOne(condition: Condition, facts: Facts): boolean {
  const fact = Object.hasOwn(facts, condition.on) ? facts[condition.on] : undefined;
  if (!fact) return false;
  const op = "is" in condition ? "is" : "not" in condition ? "not" : "empty";
  if (!(OPERATORS[fact.type] as readonly string[]).includes(op)) return false;
  if ("empty" in condition) return isEmpty(fact.value) === condition.empty;
  const want = ("is" in condition ? condition.is : condition.not).trim();
  if (fact.values && !fact.values.includes(want)) return false;
  const have = isEmpty(fact.value) ? undefined : String(fact.value).trim();
  return "is" in condition ? have === want : have !== want;
}

/** Whether every condition holds; no conditions always hold. */
export function holds(when: readonly Condition[] | undefined, facts: Facts): boolean {
  return (when ?? []).every((c) => holdsOne(c, facts));
}

/** Whether any rule holds (a `rules` field): an empty rule always does, no rules never. */
export function passes(rules: readonly (readonly Condition[])[], facts: Facts): boolean {
  return rules.some((rule) => holds(rule, facts));
}

export type Shown = { part: string; tone?: Tone };

/**
 * The entries of a condition list that show now, in order: those naming one
 * of `parts` (a gone part shows nothing) whose `when` holds. A part listed
 * more than once (each copy with its own `when`, e.g. a tone per state)
 * shows once, as its first copy that holds.
 */
export function shownEntries(
  entries: readonly Entry[],
  facts: Facts,
  parts: readonly string[],
): Shown[] {
  const shown: Shown[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const { part, when, tone }: Exclude<Entry, string> =
      typeof entry === "string" ? { part: entry } : entry;
    if (seen.has(part) || !parts.includes(part) || !holds(when, facts)) continue;
    seen.add(part);
    shown.push(tone ? { part, tone } : { part });
  }
  return shown;
}

/** A layout item that shows now, with where it sits (`row.slot.index`) as a stable key. */
export type ShownItem = LayoutItem & { key: string };
/** A row that shows now: its index in the layout and its items that show, per slot. */
export type ShownRow = { row: number } & Record<Slot, ShownItem[]>;

/**
 * The rows of a `layout` field that show now, and in each the items that
 * show: a row whose `when` holds, an item naming one of `parts` whose `when`
 * holds. Within a slot a part shows once, as its first copy that holds (as in
 * a conditions list). A row with nothing that shows is left out.
 */
export function shownLayout(
  rows: readonly LayoutRow[],
  facts: Facts,
  parts: readonly string[],
): ShownRow[] {
  const shown: ShownRow[] = [];
  for (const [r, row] of rows.entries()) {
    if (!holds(row.when, facts)) continue;
    const slots = Object.fromEntries(
      SLOTS.map((slot) => {
        const seen = new Set<string>();
        return [
          slot,
          (row[slot] ?? []).flatMap((item, i): ShownItem[] => {
            if (seen.has(item.part) || !parts.includes(item.part) || !holds(item.when, facts))
              return [];
            seen.add(item.part);
            return [{ ...item, key: `${r}.${slot}.${i}` }];
          }),
        ];
      }),
    ) as Record<Slot, ShownItem[]>;
    if (SLOTS.some((slot) => slots[slot].length > 0)) shown.push({ row: r, ...slots });
  }
  return shown;
}
