// A canonical JSON and its SHA-256, for approvals that pin exactly what the
// person was shown (ADR 0016's setting proposals; triggers keep their own copy
// of the same shape, ADR 0014): the same value always gives the same text,
// whatever the order of its keys.

import { createHash } from "node:crypto";

/** JSON with every object's keys sorted and undefined values left out. */
export function canonicalJson(value: unknown): string {
  // As JSON.stringify sees it: a Date (or anything with toJSON) by what it gives.
  if (value !== null && typeof value === "object" && "toJSON" in value) {
    const json = (value as { toJSON: () => unknown }).toJSON();
    if (json !== value) return canonicalJson(json);
  }
  if (value instanceof Map || value instanceof Set) {
    throw new Error("canonicalJson takes plain JSON values, not a Map or Set");
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** The SHA-256 of a text, in hex. */
export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
