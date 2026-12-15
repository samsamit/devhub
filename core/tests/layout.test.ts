// The `layout` kind (ADR 0004, docs/specs/ticket-layouts.md) and a
// registration's `reshape`, at the verb seam: a fake feature with a
// structure of fields and a card laid out in rows of aligned slots.

import { describe, expect, it } from "vite-plus/test";
import {
  createEventBus,
  createFeatureRuntime,
  createRegistry,
  createVerbContext,
  defineFeature,
  openDatabase,
  TONES,
  type Customisation,
  type CustomisationItem,
  type Feature,
} from "../index.ts";
import { LAYOUT_TONES } from "../layout.ts";

const structure: Customisation = {
  name: "structure",
  description: "Fields.",
  schema: {
    fields: {
      kind: "records",
      key: "name",
      fields: {
        name: { kind: "text", format: "name" },
        label: { kind: "text" },
        type: { kind: "enum", values: ["text", "choice", "link"] },
      },
    },
  },
  default: {
    fields: [
      { name: "size", label: "Size", type: "choice" },
      { name: "pr", label: "PR", type: "link" },
    ],
  },
};

const fromFields = {
  customisation: "structure",
  list: "fields",
  name: "name",
  label: "label",
  prefix: "field.",
  type: "type",
  added: true as const,
};

const title = { part: "title", element: "text" };
const key = { part: "key", element: "text", mono: true };
const row = (left: unknown[] = [], right: unknown[] = [], center: unknown[] = []) => ({
  left,
  center,
  right,
});

const card: Customisation = {
  name: "card",
  description: "What a card shows.",
  schema: {
    rows: {
      kind: "layout",
      label: "Rows",
      title: "title",
      elements: {
        title: ["text"],
        key: ["text", "badge"],
        sessions: ["icon", "dot", "chip"],
        choice: ["text", "badge", "chip", "dot"],
        link: ["link", "badge"],
      },
    },
  },
  default: { rows: [row([key, title])] },
  parts: { fixed: ["title", "key", "sessions"], fromRecords: fromFields },
  subjects: {
    fixed: [{ name: "category", type: "enum", values: ["open", "done"] }],
    fromRecords: { ...fromFields, types: { text: "text", choice: "choice", link: "link" } },
  },
};

const demo = (customisations: Customisation[]) =>
  defineFeature({ name: "demo", description: "A demo feature.", verbs: [], customisations });

async function hub(customisations: Customisation[] = [structure, card], others: Feature[] = []) {
  const db = openDatabase(":memory:");
  const registry = createRegistry([]);
  const runtime = createFeatureRuntime({ registry, db, bus: createEventBus() });
  await runtime.apply([demo(customisations), ...others]);
  const ctx = createVerbContext({ registry, db, bus: createEventBus() });
  const read = async (name = "card") => {
    const out = (await ctx.call!("hub.customisations", {
      project: "p1",
      feature: "demo",
      name,
    })) as { customisations: CustomisationItem[] };
    return out.customisations[0]!;
  };
  const write = async (document: unknown, name = "card") =>
    (
      (await ctx.call!("hub.customise", {
        project: "p1",
        feature: "demo",
        name,
        document,
      })) as { customisation: CustomisationItem }
    ).customisation;
  const store = (document: unknown, name = "card") =>
    db
      .prepare(
        "INSERT INTO hub_customisations (feature, name, project, document, updated_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run("demo", name, "p1", JSON.stringify(document), "t");
  // Core makes its table on the first read.
  await read();
  return { db, read, write, store };
}

describe("the layout kind's vocabulary", () => {
  it("has core's status tones plus auto and muted", () => {
    expect(LAYOUT_TONES).toEqual(["auto", ...TONES, "muted"]);
  });
});

describe("registering a layout", () => {
  const register = (c: Customisation) => () => createRegistry([demo([structure, c])]);

  it("accepts a default holding the title once", () => {
    expect(register(card)).not.toThrow();
  });

  it("refuses a default without the title, or with it twice", () => {
    expect(register({ ...card, default: { rows: [row([key])] } })).toThrow(
      /default doesn't fit.*holds "title" exactly once/,
    );
    expect(register({ ...card, default: { rows: [row([title]), row([title])] } })).toThrow(
      /exactly once/,
    );
  });

  it("refuses elements that aren't core's, and a title that isn't a part", () => {
    const odd = { ...card.schema.rows, elements: { key: ["sparkle"] } } as never;
    expect(register({ ...card, schema: { rows: odd } })).toThrow(/unknown element "sparkle"/);
    expect(register({ ...card, parts: { fixed: ["key"] } })).toThrow(/"title" is no part/);
  });

  it("refuses a reshape that changes a current document", () => {
    expect(register({ ...card, reshape: (doc) => doc })).not.toThrow();
    expect(register({ ...card, reshape: () => ({ rows: [row([title])] }) })).toThrow(
      /reshape must return a current document unchanged/,
    );
  });
});

describe("writing a layout", () => {
  const refused = async (rows: unknown, why: RegExp) => {
    const { write } = await hub();
    await expect(write({ rows })).rejects.toThrow(why);
  };

  it("writes rows of three slots, an item's options and conditions, and reads them back", async () => {
    const { write, read } = await hub();
    const rows = [
      {
        ...row(
          [key, { ...title, lines: 2, size: "sm", weight: "medium" }],
          [
            {
              part: "field.size",
              element: "chip",
              tone: "warning",
              label: true,
              priority: "low",
              when: [{ on: "category", is: "open" }],
            },
          ],
        ),
      },
      {
        ...row(
          [{ part: "sessions", element: "dot", tone: "auto" }],
          [{ part: "field.pr", element: "badge", style: "outline", mono: true }],
          [{ part: "field.size", element: "text", when: [{ on: "field.size", empty: false }] }],
        ),
        when: [{ on: "category", is: "open" }],
      },
      // A link keeps a text's look (T-23): its tone and mono.
      row([{ part: "field.pr", element: "link", tone: "muted", mono: true }]),
    ];
    await write({ rows });
    expect((await read()).document).toEqual({ rows });
  });

  it("refuses a misshapen layout, naming where", async () => {
    await refused("x", /rows: must be a list/);
    await refused([], /rows: needs 1 to 6 rows/);
    await refused([row([title]), ...Array(6).fill(row())], /needs 1 to 6 rows/);
    await refused([{ left: [title], center: [] }], /rows\[0\]: needs "right"/);
    await refused([{ ...row([title]), top: [] }], /rows\[0\]: unknown key "top"/);
    await refused([row([title, "key"])], /rows\[0\].left\[1\]: must be an item/);
    await refused([row([title, { part: "key" }])], /left\[1\]: needs an element/);
  });

  it("refuses an unknown part, and an element its part or its type doesn't allow", async () => {
    await refused([row([title, { part: "nope", element: "text" }])], /"nope" is no part/);
    await refused([row([title, { part: "key", element: "dot" }])], /"key" may be text, badge/);
    await refused(
      [row([title, { part: "field.pr", element: "chip" }])],
      /"field.pr" may be link, badge/,
    );
    await refused([row([title, { part: "sessions", element: "sparkle" }])], /element must be one/);
  });

  it("refuses an option its element doesn't support, and an option's odd value", async () => {
    await refused(
      [row([title, { part: "sessions", element: "dot", mono: true }])],
      /dot has no "mono"/,
    );
    await refused(
      [row([title, { part: "field.pr", element: "link", style: "outline" }])],
      /link has no "style"/,
    );
    await refused([row([title, { part: "key", element: "text", lines: 2 }])], /no "lines"/);
    await refused([row([title, { part: "key", element: "text", size: "xl" }])], /size must be one/);
    await refused([row([title, { part: "key", element: "text", tone: "pink" }])], /tone must be/);
    await refused([row([title, { part: "key", element: "text", mono: "yes" }])], /true or false/);
    await refused([row([{ ...title, lines: 3 }])], /lines must be one of: 1, 2/);
    await refused([row([{ ...title, label: true }])], /text has no "label"/);
    await refused([row([title, { ...key, priority: "top" }])], /priority must be one/);
  });

  it("holds as many items in a slot as an old conditions list did, and the title", async () => {
    const { write } = await hub();
    const when = [{ on: "category", is: "open" }];
    const keys = Array.from({ length: 100 }, () => ({ ...key, when }));
    await write({ rows: [row([...keys, title])] });
    await refused([row([...keys, { ...key, when }, title])], /left: at most 101 items/);
  });

  it("keeps the title always shown: no when, no priority, and its row no when", async () => {
    await refused([row([{ ...title, when: [{ on: "category", is: "open" }] }])], /always shows/);
    await refused([row([{ ...title, priority: "low" }])], /always shows/);
    await refused([{ ...row([title]), when: [{ on: "category", is: "open" }] }], /title's row/);
  });

  it("needs a when on every copy of a part in one slot, and checks every condition", async () => {
    await refused([row([title, key, key])], /left: "key" appears more than once/);
    const { write } = await hub();
    const when = [{ on: "category", is: "open" }];
    // In another slot a part shows again, as in another conditions list.
    await write({ rows: [row([title, key], [key])] });
    await write({ rows: [row([title, { ...key, when }, { ...key, when }])] });
    await refused([row([title, { ...key, when: [{ on: "nope", is: "x" }] }])], /is no subject/);
    await refused(
      [{ ...row([key]), when: [{ on: "category", is: "x" }] }, row([title])],
      /no value/,
    );
  });
});

describe("reading a layout", () => {
  it("offers each part's type read from records", async () => {
    const { read } = await hub();
    expect((await read()).partTypes).toEqual({ "field.size": "choice", "field.pr": "link" });
  });

  it("keeps a layout naming a gone field in force, marked stale", async () => {
    const { read, store } = await hub();
    const rows = [row([title, { part: "field.gone", element: "text" }])];
    store({ rows });
    expect(await read()).toMatchObject({
      document: { rows },
      setAside: null,
      stale: ["field.gone"],
    });
  });

  it("keeps a layout whose field changed type, though its element no longer fits", async () => {
    const { read, store } = await hub();
    const rows = [row([title, { part: "field.pr", element: "chip", tone: "info" }])];
    store({ rows });
    expect(await read()).toMatchObject({ document: { rows }, setAside: null, stale: [] });
  });
});

describe("reshape", () => {
  /** The old shape: one conditions list, read as a single row with the title after its parts. */
  const reshaped: Customisation = {
    ...card,
    reshape: (doc) =>
      Array.isArray(doc.start)
        ? {
            rows: [
              row([...(doc.start as string[]).map((part) => ({ part, element: "text" })), title]),
            ],
          }
        : doc,
  };

  it("reads a stored document of an older shape as the current one, never rewriting the row", async () => {
    const { read, store, db } = await hub([structure, reshaped]);
    await read();
    store({ start: ["key"] });
    expect(await read()).toMatchObject({
      document: { rows: [row([{ part: "key", element: "text" }, title])] },
      set: true,
      setAside: null,
    });
    const stored = db.prepare("SELECT document FROM hub_customisations").get() as {
      document: string;
    };
    expect(JSON.parse(stored.document)).toEqual({ start: ["key"] });
  });

  it("sets aside a document its reshape can't read, saying why, rather than failing the read", async () => {
    const throwing: Customisation = {
      ...card,
      reshape: (doc) => {
        if ("start" in doc) throw new Error("odd");
        return doc;
      },
    };
    const { read, store } = await hub([structure, throwing]);
    store({ start: ["key"] });
    expect((await read()).setAside).toMatch(/no longer fits.*odd/);
  });

  it("leaves a current document as it is, and sets aside the old shape without one", async () => {
    const { read, store, db } = await hub([structure, reshaped]);
    const rows = [row([title], [key])];
    store({ rows });
    expect((await read()).document).toEqual({ rows });
    db.prepare("DELETE FROM hub_customisations").run();
    const plain = await hub();
    plain.store({ start: ["key"] });
    expect((await plain.read()).setAside).toMatch(/no longer fits.*unknown key "start"/);
  });
});

describe("a contribution to a layout's default", () => {
  const pr = { part: "field.gh.pr", element: "link", when: [{ on: "field.gh.pr", empty: false }] };
  const giver = (items: unknown[]) =>
    defineFeature({
      name: "gh",
      description: "Adds a field.",
      verbs: [],
      contributes: [
        {
          feature: "demo",
          customisation: "structure",
          records: { fields: [{ name: "gh.pr", label: "PR", type: "link" }] },
        },
        { feature: "demo", customisation: "card", defaults: { rows: items as never } },
      ],
    });

  it("adds items at the layout's end: a new row under the title's, then after its items", async () => {
    const { read, write } = await hub(
      [structure, card],
      [giver([pr, { part: "nope", element: "text" }])],
    );
    // The unknown part doesn't fit, so it is left out.
    const rows = [row([key, title]), row([pr])];
    expect((await read()).document).toEqual({ rows });
    expect((await read()).default).toEqual({ rows });
    // A saved document wins whole.
    await write({ rows: [row([title])] });
    expect((await read()).document).toEqual({ rows: [row([title])] });
  });

  it("adds them after the last row's items when it doesn't hold the title", async () => {
    const two = { ...card, default: { rows: [row([title]), row([], [key])] } };
    const { read } = await hub([structure, two], [giver([pr])]);
    expect((await read()).document).toEqual({ rows: [row([title]), row([], [key, pr])] });
  });
});

describe("a part another feature contributes (T-24)", () => {
  const chip = { part: "gh.pr", element: "chip" };
  const elements = { ...(card.schema.rows as { elements: object }).elements, drawn: ["chip"] };
  const drawing: Customisation = {
    ...card,
    schema: { rows: { ...(card.schema.rows as object), elements } as never },
  };
  const giver = (parts: unknown[], items: unknown[] = []) =>
    defineFeature({
      name: "gh",
      description: "Adds a part.",
      verbs: [],
      contributes: [
        {
          feature: "demo",
          customisation: "card",
          parts: parts as never,
          defaults: { rows: items as never },
        },
      ],
    });

  it("offers it while the contributor runs, with its label and type", async () => {
    const { read } = await hub(
      [structure, drawing],
      [giver([{ name: "gh.pr", label: "Pull request", type: "drawn" }])],
    );
    const item = await read();
    expect(item.parts).toContain("gh.pr");
    expect(item.labels["gh.pr"]).toBe("Pull request");
    expect(item.partTypes?.["gh.pr"]).toBe("drawn");
  });

  it("lets the default and a saved layout place it in the elements its type allows", async () => {
    const { read, write } = await hub(
      [structure, drawing],
      [giver([{ name: "gh.pr", label: "Pull request", type: "drawn" }], [chip])],
    );
    expect((await read()).default).toEqual({ rows: [row([key, title]), row([chip])] });
    const rows = [
      row([title], [{ ...chip, priority: "low", when: [{ on: "category", is: "open" }] }]),
    ];
    expect((await write({ rows })).document).toEqual({ rows });
    await expect(
      write({ rows: [row([title], [{ part: "gh.pr", element: "text" }])] }),
    ).rejects.toThrow(/may be chip, not text/);
  });

  it("drops it when the contributor stops: a saved item naming it goes stale", async () => {
    const gh = giver([{ name: "gh.pr", label: "Pull request", type: "drawn" }]);
    const db = openDatabase(":memory:");
    const registry = createRegistry([]);
    const runtime = createFeatureRuntime({ registry, db, bus: createEventBus() });
    await runtime.apply([demo([structure, drawing]), gh]);
    const ctx = createVerbContext({ registry, db, bus: createEventBus() });
    const target = { project: "p1", feature: "demo", name: "card" };
    await ctx.call!("hub.customise", { ...target, document: { rows: [row([title], [chip])] } });
    await runtime.apply([demo([structure, drawing])]);
    const out = (await ctx.call!("hub.customisations", target)) as {
      customisations: CustomisationItem[];
    };
    expect(out.customisations[0]!.parts).not.toContain("gh.pr");
    expect(out.customisations[0]!.stale).toEqual(["gh.pr"]);
  });

  it("leaves out a part not named after its contributor or naming one already offered", async () => {
    const { read } = await hub(
      [structure, drawing],
      [
        giver([
          { name: "other.pr", label: "PR", type: "drawn" },
          { name: "gh", label: "PR", type: "drawn" },
          { name: "gh.Bad name", label: "PR", type: "drawn" },
          { name: "gh.pr", label: "PR", type: "drawn" },
          { name: "gh.pr", label: "Again", type: "drawn" },
        ]),
      ],
    );
    const item = await read();
    expect(
      item.parts.filter(
        (p) => !["title", "key", "sessions"].includes(p) && !p.startsWith("field."),
      ),
    ).toEqual(["gh.pr"]);
    expect(item.labels["gh.pr"]).toBe("PR");
  });
});
