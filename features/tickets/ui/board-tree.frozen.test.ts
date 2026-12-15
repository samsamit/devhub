// A5 (T-66): boards from before the tree keep their tickets. Each fixture in
// ../board-tree.frozen.fixture.ts holds an old board document, a structure, a fixed
// set of tickets and where today's placeBoard put each of them (frozen when
// slice 2 was written, so this test outlives placeBoard). The tree the
// document migrates to must put every ticket in the list that matches, named
// by the labels on its way down: "Row > Column", a spanning row alone, "off".

import { describe, expect, it } from "vite-plus/test";
import { checkDocument, offered } from "@dev-hub/core";
import { boardPresets } from "../board.ts";
import { customisations } from "../customisations.ts";
import { type BoardTreeDoc } from "../board-tree.ts";
import { migrate } from "../board-migrate.ts";
import {
  FROZEN,
  LEGACY_DEFAULT,
  STRUCTURES,
  TICKETS,
  type FrozenTicket,
} from "../board-tree.frozen.fixture.ts";
import type { Ticket } from "../contract.ts";
import type { SessionsValue } from "../customisations.ts";
import type { Structure } from "../structure.ts";
import { placeTree } from "./board-tree-layout.ts";
import { factsOf } from "./views.ts";

const registration = customisations.find((c) => c.name === "board")!;

type T = Ticket & { sessions: SessionsValue; unread: boolean };

const ticketOf = (s: FrozenTicket, st: Structure, n: number): T => {
  const def = st.states.find((d) => d.name === s.state);
  return {
    id: s.id,
    projectId: "p",
    number: n,
    key: `T-${n}`,
    title: s.id,
    state: s.state,
    category: def?.category ?? "open",
    stateKnown: def !== undefined,
    createdAt: `2026-12-01T00:00:${String(n % 60).padStart(2, "0")}Z`,
    updatedAt: `2026-12-01T00:00:${String(n % 60).padStart(2, "0")}Z`,
    sessionIds: [],
    roomIds: [],
    fields: s.fields,
    commentCount: 0,
    source: null,
    sessions: s.sessions as SessionsValue,
    unread: s.unread,
  };
};

/** Where each ticket sits on `tree`, by the labels on the way down ("Row > Column", "off"). */
function placements(tree: BoardTreeDoc, structureName: string) {
  const structure = STRUCTURES[structureName]!;
  const tickets = TICKETS[structureName]!.map((s, i) => ticketOf(s, structure, i + 1));
  const layout = placeTree({
    doc: tree,
    structure,
    tickets,
    facts: (t) => factsOf(t, structure, (t as T).sessions, (t as T).unread ? "yes" : "no"),
  });
  const byKey = new Map(layout.containers.map((c) => [c.key, c]));
  const where = (key: string) => {
    const labels: string[] = [];
    for (let c = byKey.get(key); c; c = c.parent === null ? undefined : byKey.get(c.parent))
      if (c.label !== "") labels.unshift(c.label);
    return labels.join(" > ");
  };
  const actual: Record<string, string> = Object.fromEntries(tickets.map((t) => [t.id, "off"]));
  for (const [key, ids] of Object.entries(layout.lists))
    for (const id of ids) actual[id] = where(key);
  return { layout, actual };
}

describe("boards from before the tree keep their tickets (A5)", () => {
  for (const f of FROZEN) {
    it(f.name, () => {
      // As the server reads it: through the registration's reshape, then core's check.
      const structureDoc = STRUCTURES[f.structure] as unknown as Record<string, unknown>;
      const tree = registration.reshape!(f.doc as never, { structure: structureDoc });
      expect(
        checkDocument(
          registration,
          tree,
          offered(registration, { structure: structureDoc }),
          "read",
        ),
        f.name,
      ).toMatchObject({ ok: true });
      const { layout, actual } = placements(tree as unknown as BoardTreeDoc, f.structure);
      expect(actual).toEqual(f.expected);
      // What shows: the rows (the top level when the board has rows), the columns
      // (the lists and copies below them, or the top level when it has none).
      const hasRows = f.shownRows.length > 0;
      const top = layout.containers.filter((c) => c.parent === null && c.label !== "");
      const shownRows = hasRows ? top.map((c) => c.label) : [];
      const shownColumns = layout.containers
        .filter((c) => (c.kind === "list" || c.kind === "copy") && (!hasRows || c.parent !== null))
        .map((c) => c.label);
      expect(shownRows.toSorted()).toEqual(f.shownRows.toSorted());
      // With rows and hideEmptyColumns the columns empty in every row now show (a known change).
      if (!(hasRows && "hideEmptyColumns" in f.doc && f.doc.hideEmptyColumns))
        expect([...new Set(shownColumns)].toSorted()).toEqual(f.shownColumns.toSorted());
      expect(layout.leftOff.count).toBe(
        Object.values(f.expected).filter((w) => w === "off").length,
      );
    });
  }
});

describe("the presets place tickets as the old presets did (T-66)", () => {
  for (const f of FROZEN.filter((x) => x.name.startsWith("preset "))) {
    it(f.name, () => {
      const name = f.name.split(" ")[1]!;
      const preset = boardPresets(STRUCTURES[f.structure]!).find((p) => p.name === name);
      expect(preset, `no preset ${name}`).toBeDefined();
      expect(placements(preset!.document, f.structure).actual).toEqual(f.expected);
    });
  }
});

describe("the one known edge", () => {
  // A ticket a row of columns takes but no column does (Other off) is off today. A
  // spanning row after it takes it only when the negation of the earlier rows doesn't
  // fit core's limits (5 rules of 3 conditions make over 20 rules).
  const is = (on: string, v: string) => ({ on, is: v });
  const mine = [is("state", "todo"), is("sessions", "none"), is("unread", "no")];
  const wide = [
    mine,
    [is("state", "doing"), is("sessions", "running"), is("field.priority", "high")],
    [is("state", "review"), is("sessions", "idle"), is("field.priority", "low")],
    [is("state", "done"), is("sessions", "error"), is("field.priority", "medium")],
    [is("state", "doing"), is("sessions", "needsYou"), is("unread", "yes")],
  ];
  const doc = (wideRules: unknown[][]) => ({
    ...LEGACY_DEFAULT,
    columns: [
      {
        name: "Doing",
        when: [[is("state", "doing")]],
        tone: "",
        folded: false,
        wip: 0,
        sort: "board",
        desc: false,
      },
    ],
    other: false,
    rows: "rules" as const,
    lanes: [
      { name: "Wide", when: wideRules, tone: "", collapsible: true, collapsed: false, span: false },
      {
        name: "All",
        when: [[is("state", "todo")]],
        tone: "",
        collapsible: true,
        collapsed: false,
        span: true,
      },
    ],
  });
  const structure = STRUCTURES.A!;
  const t = ticketOf(
    { id: "x", state: "todo", fields: {}, sessions: "none", unread: false },
    structure,
    1,
  );
  const where = (d: unknown) =>
    Object.entries(
      placeTree({
        doc: migrate(d as never, structure),
        structure,
        tickets: [t],
        facts: (x) => factsOf(x, structure, "none"),
      }).lists,
    ).find(([, ids]) => ids.length > 0)?.[0];

  it("takes it in the spanning row", () => {
    expect(where(doc(wide))).toBe("All");
  });

  it("not when the negation fits: it's off, as it was", () => {
    expect(where(doc([mine]))).toBeUndefined();
  });
});
