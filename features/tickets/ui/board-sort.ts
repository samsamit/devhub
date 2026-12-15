// Ticket order on the board: a sort key's comparison and a list of keys in
// turn, then the key (number). Pure; placeTree orders each list with it.

import type { Facts } from "@dev-hub/core/client";
import { SESSIONS_ORDER, type SortKey } from "../board-tree.ts";
import type { Ticket } from "../contract.ts";
import { optionsOf, type Structure } from "../structure.ts";

const LAST = Number.MAX_SAFE_INTEGER;

type Compare = (a: Ticket, b: Ticket) => number;

/** One key's comparison, or null for a key naming something gone. Empty values sort last both ways. */
export function compareBy(
  key: SortKey,
  structure: Structure,
  facts: (t: Ticket) => Facts,
): Compare | null {
  const dir = key.desc ? -1 : 1;
  const ranked =
    (rank: (t: Ticket) => number): Compare =>
    (a, b) => {
      const [x, y] = [rank(a), rank(b)];
      if (x === y) return 0;
      if (x === LAST) return 1;
      if (y === LAST) return -1;
      return (x - y) * dir;
    };
  const texts =
    (value: (t: Ticket) => string): Compare =>
    (a, b) => {
      const [x, y] = [value(a), value(b)];
      if (x === y) return 0;
      if (x === "") return 1;
      if (y === "") return -1;
      return x.localeCompare(y) * dir;
    };
  switch (key.by) {
    case "key":
      return (a, b) => (a.number - b.number) * dir;
    case "activity":
      return texts((t) => t.updatedAt);
    case "created":
      return texts((t) => t.createdAt);
    case "state": {
      const order = new Map(structure.states.map((s, i) => [s.name, i]));
      return ranked((t) => order.get(t.state) ?? LAST);
    }
    case "sessions":
      return ranked((t) => {
        const i = SESSIONS_ORDER.indexOf(String(facts(t).sessions?.value ?? "none"));
        return i < 0 ? LAST : i;
      });
    case "unread":
      return ranked((t) => (facts(t).unread?.value === "yes" ? 0 : 1));
  }
  if (!key.by.startsWith("field.")) return null;
  const field = structure.fields.find((f) => `field.${f.name}` === key.by);
  if (!field) return null;
  const value = (t: Ticket) => {
    const v = facts(t)[key.by]?.value;
    return typeof v === "string" ? v.trim() : "";
  };
  if (field.type === "choice") {
    const options = optionsOf(field);
    return ranked((t) => {
      const i = options.indexOf(value(t));
      return i < 0 ? LAST : i;
    });
  }
  return texts(value);
}

export function comparer(
  keys: readonly SortKey[],
  structure: Structure,
  facts: (t: Ticket) => Facts,
) {
  const compares = keys.flatMap((k) => compareBy(k, structure, facts) ?? []);
  return (a: Ticket, b: Ticket) => {
    for (const c of compares) {
      const d = c(a, b);
      if (d !== 0) return d;
    }
    return a.number - b.number;
  };
}
