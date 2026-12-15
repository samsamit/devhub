// The ticket card's and row's layouts (T-19, docs/specs/ticket-layouts.md 2):
// old `{ start, end, below }` documents read as layouts that draw as before,
// and the unset row following the card as T-12 had it.

import type { Customisation } from "@dev-hub/core";
import { describe, expect, it } from "vite-plus/test";
import { customisations } from "./customisations.ts";
import {
  DEFAULT_CARD,
  DEFAULT_ROW,
  layoutFromSlots,
  reshapeSlots,
  rowFromCard,
  TITLE_ITEM,
  type CardDoc,
} from "./layouts.ts";
import type { LayoutItem } from "@dev-hub/core";
import { DEFAULT_STRUCTURE, type Structure } from "./structure.ts";

const structure: Structure = {
  ...DEFAULT_STRUCTURE,
  fields: [
    ...DEFAULT_STRUCTURE.fields,
    { name: "size", label: "Size", type: "choice", options: "s, m, l" },
    { name: "owner", label: "Owner", type: "text", options: "" },
  ],
};
const sources = { structure };
const reg = (name: string) => customisations.find((c) => c.name === name) as Customisation;

const key: LayoutItem = { part: "key", element: "text", mono: true, tone: "muted" };
const state: LayoutItem = { part: "state", element: "text" };
const sessions: LayoutItem = { part: "sessions", element: "icon", weight: "medium" };
const blocked = [{ on: "field.size", is: "l" }];

describe("reading an old card or row", () => {
  it("puts start before the title, end at the row's right, below on a row under it", () => {
    expect(
      layoutFromSlots(
        { start: ["key"], end: ["field.plan"], below: ["state", "sessions"] },
        structure,
      ),
    ).toEqual([
      { left: [key, TITLE_ITEM], center: [], right: [{ part: "field.plan", element: "link" }] },
      { left: [state, sessions], center: [], right: [] },
    ]);
  });

  it("draws each part in its natural element, a toned one as a soft badge in its tone", () => {
    const rows = layoutFromSlots(
      {
        start: [{ part: "key", tone: "info" }],
        end: [],
        below: [
          { part: "field.size", when: blocked, tone: "danger" },
          { part: "field.owner", when: [{ on: "field.owner", empty: false }] },
          { part: "sessions", tone: "waiting" },
          { part: "field.plan", tone: "success" },
          "field.size",
        ],
      },
      structure,
    );
    expect(rows).toEqual([
      { left: [{ ...key, element: "badge", tone: "info" }, TITLE_ITEM], center: [], right: [] },
      {
        left: [
          { part: "field.size", element: "badge", tone: "danger", when: blocked },
          { part: "field.owner", element: "text", when: [{ on: "field.owner", empty: false }] },
          { ...sessions, element: "badge", tone: "waiting" },
          { part: "field.plan", element: "badge", tone: "success" },
          { part: "field.size", element: "text" },
        ],
        center: [],
        right: [],
      },
    ]);
  });

  it("leaves out an entry no check would have written", () => {
    expect(
      layoutFromSlots({ start: [null, 3, { tone: "info" }, "key"], below: "x" }, structure),
    ).toEqual([{ left: [key, TITLE_ITEM], center: [], right: [] }]);
  });

  it("leaves out the row under the title when below is empty, and reads a gone field as text", () => {
    expect(layoutFromSlots({ start: [], end: [], below: [] }, structure)).toEqual([
      { left: [TITLE_ITEM], center: [], right: [] },
    ]);
    expect(
      layoutFromSlots({ start: ["field.gone"], end: [], below: [] }, structure)[0]!.left,
    ).toEqual([{ part: "field.gone", element: "text" }, TITLE_ITEM]);
  });

  // That the result fits the schema is checked at the verb seam (tickets.test.ts).
  it("reshapes only the old shape, the same for the card and the row", () => {
    const old = {
      start: ["key"],
      end: [{ part: "field.size", when: blocked, tone: "danger" }],
      below: ["state", "sessions", { part: "field.owner", when: [{ on: "state", is: "todo" }] }],
    };
    for (const name of ["card", "row"]) {
      const c = reg(name);
      const now = reshapeSlots(old, sources);
      expect(now).toEqual({ rows: layoutFromSlots(old, structure) });
      expect(reshapeSlots(now, sources)).toBe(now);
      expect(c.reshape).toBe(reshapeSlots);
    }
  });

  it("keeps the defaults: the key before the title, the state and sessions under it", () => {
    expect(DEFAULT_CARD).toEqual({
      rows: layoutFromSlots({ start: ["key"], end: [], below: ["state", "sessions"] }, structure),
    });
    expect(reg("card").default).toBe(DEFAULT_CARD);
    expect(reg("row").default).toBe(DEFAULT_ROW);
  });
});

describe("the unset row follows the card", () => {
  /** T-12's old rule, on old documents: the card's end parts on the meta line, after below's. */
  const oldRowFromCard = (card: { start: unknown[]; end: unknown[]; below: unknown[] }) => ({
    start: card.start,
    end: [],
    below: [...card.below, ...card.end],
  });

  it("draws an upgraded card as the old rule did", () => {
    const cards = [
      { start: ["key"], end: [], below: ["state", "sessions"] },
      { start: ["key"], end: ["field.size", "sessions"], below: ["state"] },
      { start: [], end: [{ part: "field.size", tone: "danger", when: blocked }], below: [] },
      { start: ["key", "state"], end: ["field.plan"], below: [] },
    ];
    for (const card of cards) {
      const upgraded: CardDoc = { rows: layoutFromSlots(card, structure) };
      expect(rowFromCard(upgraded)).toEqual({
        rows: layoutFromSlots(oldRowFromCard(card), structure),
      });
    }
  });

  it("moves the title row's right items under it, into a new row when the next has a when", () => {
    const size = { part: "field.size", element: "chip" } as const;
    const card: CardDoc = {
      rows: [
        { left: [], center: [], right: [size] },
        { left: [TITLE_ITEM], center: [], right: [key] },
        { left: [state], center: [], right: [], when: [{ on: "state", is: "todo" }] },
      ],
    };
    expect(rowFromCard(card).rows).toEqual([
      { left: [], center: [], right: [size] },
      { left: [TITLE_ITEM], center: [], right: [] },
      { left: [key], center: [], right: [] },
      card.rows[2],
    ]);
    // The title on the right: what follows it there is its trail.
    const right: CardDoc = {
      rows: [{ left: [state], center: [], right: [TITLE_ITEM, key] }],
    };
    expect(rowFromCard(right).rows).toEqual([
      { left: [state], center: [], right: [TITLE_ITEM] },
      { left: [key], center: [], right: [] },
    ]);
    expect(rowFromCard(DEFAULT_CARD)).toEqual(DEFAULT_CARD);
  });
});
