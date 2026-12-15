// Customisations (P8) at the verb seam, with a fake feature shaped like the
// tickets spec's registration: a structure of records, and a card whose
// parts and subjects come from the structure's fields.

import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import {
  createEventBus,
  createFeatureRuntime,
  createRegistry,
  createVerbContext,
  defineFeature,
  defineVerb,
  openDatabase,
  type Customisation,
  type CustomisationItem,
  type Feature,
  type HubEvent,
} from "../index.ts";
import { customisationVerbs } from "../customisations.ts";

const fromFields = {
  customisation: "structure",
  list: "fields",
  name: "name",
  label: "label",
  prefix: "field.",
  type: "type",
  options: "options",
};

const structure: Customisation = {
  name: "structure",
  description: "States and fields.",
  schema: {
    states: {
      kind: "records",
      key: "name",
      covers: "category",
      fields: {
        name: { kind: "text", format: "name" },
        category: { kind: "enum", values: ["open", "done"] },
      },
    },
    fields: {
      kind: "records",
      key: "name",
      fields: {
        name: { kind: "text", format: "name" },
        label: { kind: "text" },
        type: { kind: "enum", values: ["markdown", "link", "text", "choice"] },
        options: { kind: "text" },
      },
    },
  },
  default: {
    states: [
      { name: "todo", category: "open" },
      { name: "done", category: "done" },
    ],
    fields: [
      { name: "description", label: "Description", type: "markdown", options: "" },
      { name: "plan", label: "Plan", type: "link", options: "" },
    ],
  },
};

const subjects: Customisation["subjects"] = {
  fixed: [
    {
      name: "state",
      type: "enum",
      values: { fromRecords: { customisation: "structure", list: "states", name: "name" } },
    },
    { name: "category", type: "enum", values: ["open", "done"] },
  ],
  fromRecords: {
    ...fromFields,
    added: true,
    types: { text: "text", choice: "choice", link: "link", markdown: "presence" },
  },
};

const card: Customisation = {
  name: "card",
  label: "Card",
  description: "What a card shows.",
  schema: {
    below: { kind: "conditions", label: "Below" },
    dense: { kind: "boolean" },
    size: { kind: "enum", values: ["s", "m"] },
    note: { kind: "text" },
  },
  default: { below: ["state"], dense: false, size: "m", note: "" },
  parts: {
    fixed: ["key", "state"],
    fromRecords: { ...fromFields, onlyTypes: ["text", "choice", "link"], added: true },
  },
  subjects,
};

/** Which items a list holds: rules of conditions, upgraded from an older `{ show: "all" | "some" }`. */
const filter: Customisation = {
  name: "filter",
  description: "Which items a list holds.",
  schema: { show: { kind: "rules", label: "Show when" } },
  default: { show: [[{ on: "category", is: "open" }]] },
  subjects,
  upgrade: { show: { all: [[]], some: [[{ on: "category", is: "open" }]] } },
};

const demo = (customisations: Customisation[] = [structure, card]) =>
  defineFeature({ name: "demo", description: "A demo feature.", verbs: [], customisations });

async function hub(features: Feature[] = [demo()]) {
  const db = openDatabase(":memory:");
  const bus = createEventBus();
  const events: HubEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const registry = createRegistry([]);
  const runtime = createFeatureRuntime({ registry, db, bus });
  await runtime.apply(features);
  const ctx = createVerbContext({ registry, db, bus });
  const call = async (name: string, input: unknown) =>
    ((await ctx.call!(name, input)) as { customisation: CustomisationItem }).customisation;
  const read = async (name: string, project = "p1") => {
    const out = (await ctx.call!("hub.customisations", { project, feature: "demo", name })) as {
      customisations: CustomisationItem[];
    };
    expect(out.customisations).toHaveLength(1);
    return out.customisations[0]!;
  };
  const write = (name: string, document: unknown, project = "p1") =>
    call("hub.customise", { project, feature: "demo", name, document });
  return { db, registry, runtime, events, ctx, read, write, features };
}

const withFields = (fields: unknown[]) => ({ ...structure.default, fields });

describe("registration", () => {
  const register = (customisations: Customisation[]) => () =>
    createRegistry([demo(customisations)]);

  it("accepts each schema kind and a default that fits", () => {
    expect(register([structure, card])).not.toThrow();
  });

  it("refuses a default that doesn't fit its schema", () => {
    expect(register([structure, { ...card, default: { ...card.default, size: "xl" } }])).toThrow(
      /default doesn't fit.*size/,
    );
    expect(
      register([structure, { ...card, default: { ...card.default, below: ["nope"] } }]),
    ).toThrow(/"nope" is no part/);
  });

  it("refuses records read from a missing list, a key records lack, and a second step", () => {
    const bad = (from: object) => ({ ...card, parts: { fromRecords: { ...fromFields, ...from } } });
    expect(register([structure, bad({ list: "nope" })])).toThrow(/isn't a records field/);
    expect(register([structure, bad({ name: "title" })])).toThrow(/no key "title"/);
    expect(register([card])).toThrow(/isn't a records field/);
    const chained = {
      ...card,
      name: "chained",
      parts: { fromRecords: { ...fromFields, customisation: "card", list: "below" } },
    };
    expect(register([structure, card, chained])).toThrow(
      /reads records itself|isn't a records field/,
    );
  });

  it("refuses an upgrade naming a field the schema lacks", () => {
    expect(register([structure, card, filter])).not.toThrow();
    expect(register([structure, { ...filter, upgrade: { gone: { a: 1 } } }])).toThrow(
      /upgrade names "gone", which isn't a field/,
    );
    expect(register([structure, { ...filter, upgrade: { show: { all: "everything" } } }])).toThrow(
      /upgrade's "show" "all" doesn't fit: show: must be a list/,
    );
  });

  it("refuses a name used twice and a records key that isn't a field", () => {
    expect(register([structure, structure])).toThrow(/registered twice/);
    const keyless: Customisation = {
      ...structure,
      schema: { states: { kind: "records", key: "id", fields: {} } },
      default: { states: [] },
    };
    expect(register([keyless])).toThrow(/no key "id"/);
  });
});

describe("hub.customisations and hub.customise", () => {
  it("reads the default when nothing is set, with what it offers resolved from records", async () => {
    const { read } = await hub();
    const item = await read("card");
    expect(item).toMatchObject({
      document: card.default,
      default: card.default,
      set: false,
      setAside: null,
      stale: [],
      label: "Card",
      parts: ["key", "state", "field.plan"],
      labels: { "field.plan": "Plan", "field.description": "Description" },
    });
    expect(item.subjects).toEqual([
      { name: "state", type: "enum", values: ["todo", "done"] },
      { name: "category", type: "enum", values: ["open", "done"] },
      { name: "field.description", type: "presence", label: "Description" },
      { name: "field.plan", type: "link", label: "Plan" },
    ]);
  });

  it("serves the sentence a registration gives for the parts no conditions list names", async () => {
    const { read } = await hub([demo([structure, { ...card, unplaced: "Hidden from the card." }])]);
    expect((await read("card")).unplaced).toBe("Hidden from the card.");
    expect((await read("structure")).unplaced).toBeUndefined();
  });

  it("writes a whole document, reads it back, and resets with null", async () => {
    const { read, write } = await hub();
    const doc = {
      below: [{ part: "state", when: [{ on: "category", is: "open" }], tone: "info" }, "key"],
      dense: true,
      size: "s",
      note: "hi",
    };
    expect(await write("card", doc)).toMatchObject({ document: doc, set: true });
    expect(await read("card")).toMatchObject({ document: doc, set: true });
    expect(await read("card", "p2")).toMatchObject({ document: card.default, set: false });
    expect(await write("card", null)).toMatchObject({ document: card.default, set: false });
  });

  it("refuses a document that doesn't fit, naming where", async () => {
    const { write } = await hub();
    const bad = (patch: object) => write("card", { ...card.default, ...patch });
    await expect(bad({ dense: "yes" })).rejects.toThrow(/dense: must be true or false/);
    await expect(bad({ size: "xl" })).rejects.toThrow(/size: must be one of: s, m/);
    await expect(bad({ note: "x".repeat(201) })).rejects.toThrow(/at most 200/);
    await expect(bad({ note: "a\nb" })).rejects.toThrow(/one line/);
    await expect(bad({ extra: 1 })).rejects.toThrow(/unknown key "extra"/);
    await expect(write("card", { below: [] })).rejects.toThrow(/dense: is missing/);
  });

  it("checks records: keys, flat values, a unique key and covered values", async () => {
    const { write } = await hub();
    const states = (s: unknown[]) => write("structure", { ...structure.default, states: s });
    await expect(states([{ name: "todo", category: "open" }])).rejects.toThrow(/category "done"/);
    await expect(
      states([
        { name: "a", category: "open" },
        { name: "a", category: "done" },
      ]),
    ).rejects.toThrow(/"name" must be unique/);
    await expect(states([{ name: "Bad", category: "open" }])).rejects.toThrow(/must be a name/);
    await expect(states([{ name: "a" }])).rejects.toThrow(/needs "category"/);
    await expect(states([{ name: "a", category: "open", x: 1 }])).rejects.toThrow(
      /unknown key "x"/,
    );
  });

  it("checks condition lists: parts, subjects, operators per type, values, tones, repeats", async () => {
    const { write } = await hub();
    const below = (b: unknown[]) => write("card", { ...card.default, below: b });
    const when = (c: object) => below([{ part: "key", when: [c] }]);
    await expect(below(["nope"])).rejects.toThrow(/"nope" is no part/);
    await expect(below([{ part: "key", tone: "pink" }])).rejects.toThrow(/tone must be one of/);
    await expect(below([{ part: "key", size: 2 }])).rejects.toThrow(/unknown key "size"/);
    await expect(when({ on: "nope", is: "x" })).rejects.toThrow(/"nope" is no subject/);
    await expect(when({ on: "state", empty: true })).rejects.toThrow(/allows is, not, not "empty"/);
    await expect(when({ on: "field.description", is: "x" })).rejects.toThrow(/allows empty/);
    await expect(when({ on: "state", is: "review" })).rejects.toThrow(/"review" is no value/);
    await expect(when({ on: "state", is: "todo", not: "done" })).rejects.toThrow(/exactly one/);
    await expect(when({ on: "state", is: 3 })).rejects.toThrow(/must be text/);
    await expect(below(["key", "key"])).rejects.toThrow(/every copy needs a "when"/);
    await expect(
      below(["key", { part: "key", when: [{ on: "category", is: "done" }] }]),
    ).rejects.toThrow(/every copy/);
    // Every copy with a when, trimmed values, and free text on a link subject are fine.
    await below([
      { part: "key", when: [{ on: "state", is: " todo " }], tone: "danger" },
      {
        part: "key",
        when: [
          { on: "state", not: "todo" },
          { on: "field.plan", not: "x y" },
        ],
      },
      { part: "field.plan", when: [{ on: "field.plan", empty: false }] },
    ]);
  });

  it("lists every customisation, or one feature's", async () => {
    const { ctx } = await hub();
    const names = async (input: object) =>
      (
        (await ctx.call!("hub.customisations", { project: "p1", ...input })) as {
          customisations: CustomisationItem[];
        }
      ).customisations.map((c) => c.name);
    expect(await names({})).toEqual(["structure", "card"]);
    expect(await names({ feature: "demo" })).toEqual(["structure", "card"]);
    expect(await names({ feature: "other" })).toEqual([]);
  });

  it("counts the size limit in bytes, not characters", async () => {
    const { write } = await hub();
    // 40,000 three-byte characters: under 64k characters, over 64 KiB.
    const fields = Array.from({ length: 100 }, (_, i) => ({
      name: `f${i}`,
      label: "€".repeat(200),
      type: "text",
      options: "€".repeat(200),
    }));
    await expect(write("structure", withFields(fields))).rejects.toThrow(/at most 65536 bytes/);
  });

  it("is refused for a feature that isn't running or a name it doesn't register", async () => {
    const { ctx } = await hub();
    await expect(
      ctx.call!("hub.customisations", { project: "p1", feature: "demo", name: "nope" }),
    ).rejects.toThrow(/no running feature "demo" registers a customisation "nope"/);
  });
});

describe("stale names and the fallback", () => {
  it("keeps a valid document naming a removed field in force, marking the names stale", async () => {
    const { read, write } = await hub();
    await write(
      "structure",
      withFields([
        ...(structure.default.fields as unknown[]),
        { name: "size", label: "Size", type: "choice", options: "s, m ,l" },
      ]),
    );
    const doc = {
      ...card.default,
      below: [{ part: "field.size", when: [{ on: "field.size", is: "m" }] }, "field.plan"],
    };
    await write("card", doc);
    expect((await read("card")).subjects).toContainEqual({
      name: "field.size",
      type: "choice",
      label: "Size",
      values: ["s", "m", "l"],
    });
    // The field goes: the card stays in force, naming it stale.
    await write("structure", structure.default);
    expect(await read("card")).toMatchObject({
      document: doc,
      set: true,
      setAside: null,
      stale: ["field.size"],
    });
  });

  it("marks a removed state stale, and a subject whose type no longer allows the operator", async () => {
    const { read, write } = await hub();
    const states = [
      { name: "todo", category: "open" },
      { name: "review", category: "open" },
      { name: "done", category: "done" },
    ];
    await write("structure", { ...structure.default, states });
    await write("card", {
      ...card.default,
      below: [
        { part: "key", when: [{ on: "state", is: "review" }] },
        { part: "state", when: [{ on: "field.plan", is: "x" }] },
      ],
    });
    const fields = [{ name: "plan", label: "Plan", type: "markdown", options: "" }];
    await write("structure", { states: structure.default.states, fields });
    expect((await read("card")).stale.toSorted()).toEqual(["field.plan", "review"]);
  });

  it("sets aside a stored document that no longer fits, saying why, and never rewrites it", async () => {
    const { read, db } = await hub();
    await read("card"); // Creates the table.
    db.prepare(
      "INSERT INTO hub_customisations (feature, name, project, document, updated_at) VALUES (?, ?, ?, ?, ?)",
    ).run("demo", "card", "p1", JSON.stringify({ ...card.default, size: "xl" }), "t");
    const item = await read("card");
    expect(item).toMatchObject({ document: card.default, set: true });
    expect(item.setAside).toMatch(/no longer fits.*size: must be one of/);
    const row = db.prepare("SELECT document FROM hub_customisations").get() as { document: string };
    expect(JSON.parse(row.document).size).toBe("xl");
  });

  it("reads a field the schema gained since as the default's", async () => {
    const { read, db } = await hub();
    await read("card");
    const older: Record<string, unknown> = { ...card.default, dense: true };
    delete older.note;
    db.prepare(
      "INSERT INTO hub_customisations (feature, name, project, document, updated_at) VALUES (?, ?, ?, ?, ?)",
    ).run("demo", "card", "p1", JSON.stringify(older), "t");
    expect(await read("card")).toMatchObject({
      document: { ...card.default, dense: true },
      setAside: null,
    });
  });
});

describe("rules and upgrade", () => {
  const withFilter = () => hub([demo([structure, card, filter])]);
  const store = (db: Awaited<ReturnType<typeof hub>>["db"], document: unknown) =>
    db
      .prepare(
        "INSERT INTO hub_customisations (feature, name, project, document, updated_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run("demo", "filter", "p1", JSON.stringify(document), "t");

  it("checks rules: a list of condition lists, each condition as in a when", async () => {
    const { write } = await withFilter();
    const show = (v: unknown) => write("filter", { show: v });
    await expect(show("all")).rejects.toThrow(/show: must be a list/);
    await expect(show([{ on: "state", is: "todo" }])).rejects.toThrow(/show\[0\]: must be a list/);
    await expect(show([[{ on: "nope", is: "x" }]])).rejects.toThrow(/"nope" is no subject/);
    await expect(show([[{ on: "state", is: "review" }]])).rejects.toThrow(/"review" is no value/);
    await expect(show([[{ on: "state", empty: true }]])).rejects.toThrow(/allows is, not/);
    // Any number of rules (none: nothing), an empty rule (always), several conditions.
    for (const ok of [[], [[]], [[{ on: "state", is: "todo" }], [{ on: "category", not: "done" }]]])
      expect((await show(ok)).document).toEqual({ show: ok });
  });

  it("marks a rule's gone value stale on read and keeps the document", async () => {
    const { read, db } = await withFilter();
    await read("filter");
    store(db, { show: [[{ on: "state", is: "gone" }]] });
    expect(await read("filter")).toMatchObject({ setAside: null, stale: ["gone"] });
  });

  it("reads a stored field's old value as the one the registration's upgrade names", async () => {
    const { read, db } = await withFilter();
    await read("filter");
    store(db, { show: "all" });
    expect(await read("filter")).toMatchObject({
      document: { show: [[]] },
      set: true,
      setAside: null,
    });
    db.prepare("DELETE FROM hub_customisations").run();
    store(db, { show: "some" });
    expect((await read("filter")).document).toEqual(filter.default);
    // What the upgrade leaves unfit is set aside as before, and the row is never rewritten.
    db.prepare("DELETE FROM hub_customisations").run();
    store(db, { show: "odd" });
    expect((await read("filter")).setAside).toMatch(/no longer fits.*show: must be a list/);
    const row = db.prepare("SELECT document FROM hub_customisations").get() as { document: string };
    expect(JSON.parse(row.document)).toEqual({ show: "odd" });
  });
});

describe("hub.customised", () => {
  it("carries the written item, and each item reading records from it", async () => {
    const { write, events } = await hub();
    await write("card", { ...card.default, dense: true });
    expect(events.filter((e) => e.type === "hub.customised")).toEqual([
      {
        type: "hub.customised",
        customisation: expect.objectContaining({ name: "card", set: true }),
      },
    ]);
    events.length = 0;
    await write("structure", withFields([]));
    const items = events.map((e) => e.customisation as CustomisationItem);
    expect(items.map((i) => i.name)).toEqual(["structure", "card"]);
    expect(items[1]).toMatchObject({ parts: ["key", "state"] });
  });
});

describe("a feature switched off", () => {
  it("keeps its documents stored, offers nothing meanwhile, and brings them back", async () => {
    const { runtime, write, ctx, features } = await hub();
    await write("card", { ...card.default, dense: true });
    await runtime.apply([]);
    const listed = (await ctx.call!("hub.customisations", { project: "p1" })) as {
      customisations: CustomisationItem[];
    };
    expect(listed.customisations).toEqual([]);
    await expect(
      ctx.call!("hub.customisations", { project: "p1", feature: "demo", name: "card" }),
    ).rejects.toThrow(/no running feature/);
    await runtime.apply(features);
    const back = (await ctx.call!("hub.customisations", { project: "p1" })) as {
      customisations: CustomisationItem[];
    };
    expect(back.customisations.map((c) => [c.name, c.set, c.document.dense])).toEqual([
      ["structure", false, undefined],
      ["card", true, true],
    ]);
  });
});

describe("who may call them", () => {
  it("lets agents read and write through the usual rules, kept to a project", async () => {
    const { registry, ctx } = await hub();
    for (const name of ["hub.customisations", "hub.customise"]) {
      const verb = registry.verbs.get(name)!;
      expect(verb.scope).toEqual({ project: "project" });
      expect(verb.agents).toBeUndefined();
      expect(verb.risk).toBe(name === "hub.customise" ? "write" : "read");
    }
    const agent = ctx.as!("agent");
    await expect(
      agent.call!("hub.customise", {
        project: "p1",
        feature: "demo",
        name: "card",
        document: null,
      }),
    ).resolves.toBeDefined();
  });
});

// Ticket integrations (docs/specs/ticket-integrations.md 4): a feature that requires `demo`
// maps outside values onto demo's structure, with picks, `needs` and a `try` verb.
describe("pick, needs and names from a required feature", () => {
  const mapping: Customisation = {
    name: "mapping",
    label: "Mapping",
    description: "Which outside value feeds which field.",
    group: "Tickets",
    order: 11,
    try: { verb: "sync.test" },
    schema: {
      links: {
        kind: "records",
        key: "field",
        needs: { key: "field", values: ["title"] },
        fields: {
          field: {
            kind: "pick",
            values: {
              fixed: ["title", "state"],
              labels: { title: "Title", state: "State" },
              fromRecords: { ...fromFields, feature: "demo", onlyTypes: ["text", "markdown"] },
            },
          },
          from: { kind: "pick", values: { fixed: ["name", "body"], labels: { body: "Body" } } },
        },
      },
      states: {
        kind: "records",
        key: "from",
        fields: {
          from: { kind: "text" },
          to: {
            kind: "pick",
            values: {
              fromRecords: {
                feature: "demo",
                customisation: "structure",
                list: "states",
                name: "name",
              },
            },
          },
        },
      },
    },
    default: { links: [{ field: "title", from: "name" }], states: [] },
  };
  const tested = defineVerb({
    name: "sync.test",
    scope: { project: "project" },
    risk: "read",
    description: "Tests a draft.",
    input: z.object({ project: z.string() }),
    output: z.object({}),
    run: async () => ({}),
  });
  const sync = (c: Customisation = mapping, requires = ["demo"]) =>
    defineFeature({
      name: "sync",
      description: "An outside tracker.",
      requires,
      verbs: [tested],
      customisations: [c],
    });
  const readSync = async (h: Awaited<ReturnType<typeof hub>>, project = "p1") =>
    (
      (await h.ctx.call!("hub.customisations", { project, feature: "sync", name: "mapping" })) as {
        customisations: CustomisationItem[];
      }
    ).customisations[0]!;
  const writeSync = (h: Awaited<ReturnType<typeof hub>>, document: unknown) =>
    h.ctx.call!("hub.customise", { project: "p1", feature: "sync", name: "mapping", document });

  it("serves each pick's names, fixed and read from the required feature, with labels", async () => {
    const h = await hub([demo(), sync()]);
    const item = await readSync(h);
    expect(item.picks).toEqual({
      "links.field": ["title", "state", "field.description"],
      "links.from": ["name", "body"],
      "states.to": ["todo", "done"],
    });
    expect(item.labels).toMatchObject({
      title: "Title",
      body: "Body",
      "field.description": "Description",
    });
    expect(item).toMatchObject({ try: "sync.test", group: "Tickets", order: 11 });
  });

  it("refuses an unknown pick and a missing needed value on write, naming the choices", async () => {
    const h = await hub([demo(), sync()]);
    const fails = (document: unknown) => writeSync(h, document).catch((e: Error) => e.message);
    expect(await fails({ links: [{ field: "nope", from: "name" }], states: [] })).toMatch(
      /"nope" is no choice here \(one of: title, state, field.description\)/,
    );
    expect(await fails({ links: [{ field: "state", from: "name" }], states: [] })).toMatch(
      /needs at least one with field "title"/,
    );
    expect(
      await fails({
        links: [{ field: "title", from: "name" }],
        states: [{ from: "x", to: "gone" }],
      }),
    ).toMatch(/"gone" is no choice/);
    const ok = {
      links: [
        { field: "title", from: "name" },
        { field: "field.description", from: "body" },
      ],
      states: [{ from: "In Review", to: "todo" }],
    };
    await writeSync(h, ok);
    expect((await readSync(h)).document).toEqual(ok);
  });

  it("marks a pick stale when the required feature's record goes, and emits for it", async () => {
    const h = await hub([demo(), sync()]);
    await writeSync(h, {
      links: [
        { field: "title", from: "name" },
        { field: "field.description", from: "body" },
      ],
      states: [],
    });
    h.events.length = 0;
    await h.write(
      "structure",
      withFields([{ name: "plan", label: "Plan", type: "link", options: "" }]),
    );
    const item = await readSync(h);
    expect(item.stale).toEqual(["field.description"]);
    expect(item.setAside).toBeNull();
    // The structure changed: the other feature's mapping is announced again, after demo's own.
    const announced = h.events.map((e) => {
      const c = e.customisation as CustomisationItem;
      return `${c.feature}.${c.name}`;
    });
    expect(announced).toEqual(["demo.structure", "demo.card", "sync.mapping"]);
  });

  it("refuses names read from a feature it doesn't require, and a try verb it lacks", () => {
    expect(() => createRegistry([demo(), sync(mapping, [])])).toThrow(/which it doesn't require/);
    expect(() =>
      createRegistry([demo(), sync({ ...mapping, try: { verb: "sync.nope" } })]),
    ).toThrow(/try names "sync.nope"/);
    expect(() =>
      createRegistry([demo(), sync({ ...mapping, try: { verb: "demo.test" } })]),
    ).toThrow(/isn't one of its verbs/);
  });
});

// A pick whose names the feature supplies per project (docs/specs/connectors.md 6.3).
describe("offered names: a pick a feature fills per project from its own table", () => {
  const catalogue = new Map<string, { name: string; label?: string }[]>([
    ["p1", [{ name: "text", label: "Text" }, { name: "tags" }]],
    ["p2", [{ name: "summary" }]],
  ]);
  const mapping: Customisation = {
    name: "mapping",
    description: "Which value feeds each field.",
    schema: {
      links: {
        kind: "records",
        fields: {
          field: { kind: "text" },
          from: { kind: "pick", values: { fixed: ["title"], offered: "catalogue" } },
        },
      },
    },
    default: { links: [{ field: "title", from: "title" }] },
    offers: { catalogue: (project) => catalogue.get(project) ?? [] },
  };
  let started: Parameters<NonNullable<Feature["start"]>>[0] | undefined;
  const source = () =>
    defineFeature({
      name: "source",
      description: "A source.",
      verbs: [],
      customisations: [mapping],
      start: (ctx) => void (started = ctx),
    });
  const read = async (h: Awaited<ReturnType<typeof hub>>, project: string) =>
    (
      (await h.ctx.call!("hub.customisations", {
        project,
        feature: "source",
        name: "mapping",
      })) as {
        customisations: CustomisationItem[];
      }
    ).customisations[0]!;
  const write = (h: Awaited<ReturnType<typeof hub>>, project: string, from: string) =>
    h.ctx.call!("hub.customise", {
      project,
      feature: "source",
      name: "mapping",
      document: { links: [{ field: "x", from }] },
    });

  it("serves each project's own names beside the fixed ones, with labels", async () => {
    const h = await hub([source()]);
    const p1 = await read(h, "p1");
    expect(p1.picks?.["links.from"]).toEqual(["title", "text", "tags"]);
    expect(p1.labels).toMatchObject({ text: "Text" });
    expect((await read(h, "p2")).picks?.["links.from"]).toEqual(["title", "summary"]);
  });

  it("refuses a name the project isn't offered on write, naming the choices", async () => {
    const h = await hub([source()]);
    await expect(write(h, "p1", "summary")).rejects.toThrow(
      /"summary" is no choice here \(one of: title, text, tags\)/,
    );
    await expect(write(h, "p2", "summary")).resolves.toBeDefined();
  });

  it("keeps a name no longer offered, marked stale, and reoffer tells open forms", async () => {
    const h = await hub([source()]);
    await write(h, "p1", "tags");
    catalogue.set("p1", [{ name: "text", label: "Text" }]);
    h.events.length = 0;
    started!.reoffer!("mapping", "p1");
    const event = h.events.find((e) => e.type === "hub.customised");
    const item = event?.customisation as CustomisationItem;
    expect(item).toMatchObject({ feature: "source", name: "mapping", project: "p1" });
    expect(item.picks?.["links.from"]).toEqual(["title", "text"]);
    expect(item.stale).toEqual(["tags"]);
    expect(item.document).toEqual({ links: [{ field: "x", from: "tags" }] });
  });
});

// Provided fields (docs/specs/provided-fields.md 2, ADR 0004): a running feature adds records
// to another feature's records field and entries to its default, never to the document.
describe("contributions", () => {
  const giver = (contributes: Feature["contributes"]) =>
    defineFeature({ name: "gh", description: "Adds fields.", verbs: [], contributes });
  const added = [
    { name: "gh.pr", label: "PR", type: "link", options: "" },
    { name: "gh.state", label: "PR state", type: "choice", options: "open, merged" },
  ];
  const full = giver([
    { feature: "demo", customisation: "structure", records: { fields: added } },
    {
      feature: "demo",
      customisation: "card",
      defaults: { below: [{ part: "field.gh.pr", when: [{ on: "field.gh.pr", empty: false }] }] },
    },
  ]);

  it("adds records beside the document while the contributor runs, and offers their names", async () => {
    const h = await hub([demo(), full]);
    const s = await h.read("structure");
    expect(s.document).toEqual(structure.default);
    expect(s.added).toEqual([
      { feature: "gh", list: "fields", record: added[0] },
      { feature: "gh", list: "fields", record: added[1] },
    ]);
    const c = await h.read("card");
    expect(c.parts).toEqual(["key", "state", "field.plan", "field.gh.pr", "field.gh.state"]);
    expect(c.labels).toMatchObject({ "field.gh.pr": "PR", "field.gh.state": "PR state" });
    expect(c.subjects.find((x) => x.name === "field.gh.state")).toEqual({
      name: "field.gh.state",
      type: "choice",
      label: "PR state",
      values: ["open", "merged"],
    });
    // The default gains the contributed entries; a saved document wins whole.
    expect(c.document.below).toEqual([
      "state",
      { part: "field.gh.pr", when: [{ on: "field.gh.pr", empty: false }] },
    ]);
    expect(c.default.below).toEqual(c.document.below);
    await h.write("card", { ...card.default, below: ["field.gh.state"] });
    expect((await h.read("card")).document.below).toEqual(["field.gh.state"]);
  });

  it("drops what the contributor stops offering, and a saved name goes stale", async () => {
    const h = await hub([demo(), full]);
    await h.write("card", { ...card.default, below: ["field.gh.state"] });
    await h.runtime.apply([demo()]);
    const s = await h.read("structure");
    expect(s.added).toBeUndefined();
    const c = await h.read("card");
    expect(c.parts).not.toContain("field.gh.pr");
    expect(c.stale).toEqual(["field.gh.state"]);
    expect(c.default.below).toEqual(["state"]);
    await h.runtime.apply([demo(), full]);
    expect((await h.read("card")).stale).toEqual([]);
  });

  it("never stores contributed records: a write of the structure keeps only its own", async () => {
    const h = await hub([demo(), full]);
    // gh.pr isn't a name a document may hold (it has a dot), so a form can't save it either.
    await expect(h.write("structure", withFields([added[0]!]))).rejects.toThrow(/must be a name/);
    const saved = await h.write("structure", withFields([]));
    expect(saved.document.fields).toEqual([]);
    expect(saved.added).toHaveLength(2);
  });

  it("leaves out a record not named after its contributor or not fitting the record", async () => {
    const h = await hub([
      demo(),
      giver([
        {
          feature: "demo",
          customisation: "structure",
          records: {
            fields: [
              { name: "plan", label: "Mine now", type: "link", options: "" },
              { name: "other.x", label: "X", type: "link", options: "" },
              { name: "gh.bad", label: "Bad", type: "nope", options: "" },
              { name: "gh.short", label: "Short" },
              { name: "gh.ok", label: "OK", type: "text", options: "" },
              { name: "gh.ok", label: "Twice", type: "text", options: "" },
            ],
            states: [{ name: "gh.waiting", category: "open" }],
          },
        },
        { feature: "demo", customisation: "card", defaults: { below: ["nothere"] } },
      ]),
    ]);
    const s = await h.read("structure");
    expect(s.added?.map((a) => [a.list, a.record.name])).toEqual([
      ["fields", "gh.ok"],
      ["states", "gh.waiting"],
    ]);
    // A default entry naming nothing offered is left out.
    expect((await h.read("card")).document.below).toEqual(["state"]);
  });

  it("only a reader that asks for them names added records: a mapping onto fields doesn't", async () => {
    const mapping: Customisation = {
      name: "mapping",
      description: "Which outside value feeds which field.",
      schema: {
        links: {
          kind: "records",
          key: "field",
          fields: {
            field: {
              kind: "pick",
              values: { fromRecords: { ...fromFields, feature: "demo", onlyTypes: ["link"] } },
            },
          },
        },
      },
      default: { links: [] },
    };
    const sync = defineFeature({
      name: "sync",
      description: "An outside tracker.",
      requires: ["demo"],
      verbs: [],
      customisations: [mapping],
    });
    const h = await hub([demo(), full, sync]);
    const out = (await h.ctx.call!("hub.customisations", {
      project: "p1",
      feature: "sync",
      name: "mapping",
    })) as { customisations: CustomisationItem[] };
    expect(out.customisations[0]!.picks).toEqual({ "links.field": ["field.plan"] });
    await expect(
      h.ctx.call!("hub.customise", {
        project: "p1",
        feature: "sync",
        name: "mapping",
        document: { links: [{ field: "field.gh.pr" }] },
      }),
    ).rejects.toThrow(/"field.gh.pr" is no choice here/);
  });

  it("does nothing for a customisation that isn't running", async () => {
    const h = await hub([full]);
    const listed = (await h.ctx.call!("hub.customisations", { project: "p1" })) as {
      customisations: CustomisationItem[];
    };
    expect(listed.customisations).toEqual([]);
  });
});

describe("tone, number and presets (T-51)", () => {
  /** A board shaped like columns: a name, a tone, a number. */
  const board: Customisation = {
    name: "board",
    description: "Columns of items.",
    schema: {
      columns: {
        kind: "records",
        key: "name",
        fields: {
          name: { kind: "text" },
          tone: { kind: "tone" },
          wip: { kind: "number", min: 0, max: 999 },
        },
      },
    },
    default: { columns: [] },
    subjects,
    presets: { verb: "demo.presets" },
  };
  const presets = defineVerb({
    name: "demo.presets",
    description: "Presets.",
    risk: "read",
    scope: { project: "project" },
    input: z.object({ project: z.string() }),
    output: z.object({ presets: z.array(z.unknown()) }),
    run: async () => ({ presets: [] }),
  });
  const feature = (customisations: Customisation[] = [structure, board]) =>
    defineFeature({ name: "demo", description: "A demo.", verbs: [presets], customisations });
  const column = (over: Record<string, unknown> = {}) => ({
    name: "Doing",
    tone: "info",
    wip: 3,
    ...over,
  });

  it("registers them, and serves the presets verb on the item", async () => {
    const { read } = await hub([feature()]);
    const item = await read("board");
    expect(item.presets).toBe("demo.presets");
  });

  it("refuses a presets verb the feature lacks, and a number with min above max", () => {
    const reg = (c: Customisation) => () =>
      createRegistry([
        defineFeature({
          name: "demo",
          description: "d",
          verbs: [],
          customisations: [structure, c],
        }),
      ]);
    expect(reg({ ...board, presets: { verb: "other.presets" } })).toThrow(
      /presets names "other.presets"/,
    );
    const ruleInFlat = {
      ...board,
      schema: { ...board.schema, wip: { kind: "number", min: 5, max: 1 } },
      default: { ...board.default, wip: 5 },
    } as Customisation;
    expect(reg(ruleInFlat)).toThrow(/min above its max/);
  });

  it("checks a tone: none, one of core's tones or the accent", async () => {
    const { write } = await hub([feature()]);
    const put = (tone: unknown) =>
      write("board", { ...board.default, columns: [column({ tone })] });
    for (const ok of ["", "neutral", "waiting", "accent"])
      await expect(put(ok)).resolves.toBeTruthy();
    await expect(put("pink")).rejects.toThrow(/tone: must be one of: , neutral/);
  });

  it("checks a number: a whole number within its range", async () => {
    const { write } = await hub([feature()]);
    const put = (wip: unknown) => write("board", { ...board.default, columns: [column({ wip })] });
    for (const ok of [0, 999]) await expect(put(ok)).resolves.toBeTruthy();
    await expect(put(1000)).rejects.toThrow(/wip: must be a whole number from 0 to 999/);
    await expect(put(1.5)).rejects.toThrow(/whole number/);
    await expect(put("3")).rejects.toThrow(/whole number/);
  });
});

describe("a tree of nodes (ADR 0017)", () => {
  const group = (over: Record<string, unknown> = {}, children: unknown[] = []) => ({
    name: "",
    tone: "",
    collapse: "never",
    children,
    ...over,
  });
  const list = (over: Record<string, unknown> = {}) => ({
    name: "",
    tone: "",
    collapse: "never",
    when: [[]],
    each: "state",
    ...over,
  });
  const tree: Customisation = {
    name: "board",
    description: "A tree.",
    schema: {
      containers: {
        kind: "tree",
        fields: {
          name: { kind: "text" },
          tone: { kind: "tone" },
        },
        branch: { collapse: { kind: "enum", values: ["never", "open"] } },
        leaf: {
          collapse: { kind: "enum", values: ["never", "open", "done"] },
          when: { kind: "rules", always: "Every ticket", never: "No tickets" },
          each: { kind: "pick", values: { fixed: ["", "state", "category"] } },
        },
        key: "name",
        depth: 5,
        max: 8,
        outline: ["tone"],
        add: [
          { label: "Cards", node: list() },
          { label: "Group", node: group() },
        ],
      },
    },
    default: { containers: [list()] },
    subjects,
  };
  const withTree = () => hub([demo([structure, tree])]);
  const put = async (containers: unknown) => {
    const { write } = await withTree();
    return write("board", { containers });
  };
  const nest = (levels: number): unknown => (levels === 1 ? list() : group({}, [nest(levels - 1)]));

  it("registers, and keeps a valid nested tree as written", async () => {
    expect(() => createRegistry([demo([structure, tree])])).not.toThrow();
    const containers = [
      group({ name: "A" }, [list({ name: "x" }), list({ name: "y", collapse: "done" })]),
      list({ name: "B", when: [] }),
    ];
    expect((await put(containers)).document).toEqual({ containers });
  });

  it("holds exact keys: a leaf has no children, a branch has its own fields, nothing unknown", async () => {
    await expect(put([list({ children: [] })])).rejects.toThrow(/unknown key "when"/);
    await expect(put([group({ when: [[]] })])).rejects.toThrow(/unknown key "when"/);
    await expect(put([list({ extra: 1 })])).rejects.toThrow(/unknown key "extra"/);
    await expect(put([{ name: "", tone: "", collapse: "never", when: [[]] }])).rejects.toThrow(
      /needs "each"/,
    );
    await expect(put([list({ collapse: "bogus" })])).rejects.toThrow(/collapse: must be one of/);
    // "done" is a leaf's value only.
    await expect(put([group({ collapse: "done" })])).rejects.toThrow(/collapse: must be one of/);
    await expect(put([list({ collapse: "done" })])).resolves.toBeTruthy();
  });

  it("refuses past the depth before going deeper, and names the path in words", async () => {
    await expect(put([nest(5)])).resolves.toBeTruthy();
    await expect(put([nest(6)])).rejects.toThrow(/nested more than 5 levels deep/);
    await expect(
      put([group({ name: "Other" }, [group({}, [list({ tone: "bad" })])])]),
    ).rejects.toThrow(
      /containers\[0\]\.children\[0\]\.children\[0\]\.tone: .*\(in containers › "Other" › 1st entry \(no name\) › 1st entry \(no name\)\)/,
    );
  });

  it("refuses more nodes than max", async () => {
    await expect(
      put(Array.from({ length: 8 }, (_, i) => list({ name: `n${i}` }))),
    ).resolves.toBeTruthy();
    await expect(put(Array.from({ length: 9 }, (_, i) => list({ name: `n${i}` })))).rejects.toThrow(
      /at most 8 entries in all/,
    );
    await expect(
      put([
        group(
          { name: "g" },
          Array.from({ length: 8 }, (_, i) => list({ name: `n${i}` })),
        ),
      ]),
    ).rejects.toThrow(/at most 8 entries in all/);
  });

  it("keeps non-empty keys unique among siblings only", async () => {
    await expect(put([list({ name: "a" }), list({ name: "a" })])).rejects.toThrow(/used twice/);
    await expect(put([list(), list(), list({ name: "a" })])).resolves.toBeTruthy();
    await expect(
      put([group({ name: "a" }, [list({ name: "a" })]), list({ name: "b" })]),
    ).resolves.toBeTruthy();
  });

  it("marks a rule's gone value stale on read, and refuses it on write", async () => {
    const { read, db, write } = await withTree();
    const containers = [list({ when: [[{ on: "state", is: "gone" }]] })];
    await expect(write("board", { containers })).rejects.toThrow(/"gone" is no value/);
    db.prepare(
      "INSERT INTO hub_customisations (feature, name, project, document, updated_at) VALUES (?, ?, ?, ?, ?)",
    ).run("demo", "board", "p1", JSON.stringify({ containers }), "t");
    expect(await read("board")).toMatchObject({ setAside: null, stale: ["gone"] });
  });

  it("names a pick inside a node `field.nodeField`, refuses an unknown one on write, stale on read", async () => {
    const { read, db, write } = await withTree();
    expect((await read("board")).picks).toMatchObject({
      "containers.each": ["", "state", "category"],
    });
    const containers = [group({}, [list({ each: "nope" })])];
    await expect(write("board", { containers })).rejects.toThrow(/"nope" is no choice/);
    db.prepare(
      "INSERT INTO hub_customisations (feature, name, project, document, updated_at) VALUES (?, ?, ?, ?, ?)",
    ).run("demo", "board", "p1", JSON.stringify({ containers }), "t");
    expect(await read("board")).toMatchObject({ setAside: null, stale: ["nope"] });
  });

  it("checks the add nodes against the schema when the feature registers", () => {
    const bad = (add: unknown) => () =>
      createRegistry([
        demo([
          structure,
          {
            ...tree,
            schema: { containers: { ...tree.schema.containers!, add } as never },
          },
        ]),
      ]);
    expect(bad([{ label: "Cards", node: list({ each: "nope" }) }])).toThrow(
      /add 1 \("Cards"\) doesn't fit.*"nope" is no choice/,
    );
    expect(bad([{ label: "Group", node: group({ when: [] }) }])).toThrow(/unknown key "when"/);
    expect(bad([{ label: "Cards", node: list() }])).not.toThrow();
  });

  it("says the schema's noun for an unnamed node, `entry` when it gives none", async () => {
    const { write } = await hub([
      demo([
        structure,
        {
          ...tree,
          schema: { containers: { ...tree.schema.containers!, noun: "container" } as never },
        },
      ]),
    ]);
    await expect(write("board", { containers: [list({ tone: "bad" })] })).rejects.toThrow(
      /1st container \(no name\)/,
    );
  });

  it("counts ordinals 11th, 12th, 13th, 21st", async () => {
    const big = hub([
      demo([
        structure,
        { ...tree, schema: { containers: { ...tree.schema.containers!, max: 30 } as never } },
      ]),
    ]);
    const { write } = await big;
    for (const [n, word] of [
      [11, "11th"],
      [12, "12th"],
      [13, "13th"],
      [21, "21st"],
    ] as const) {
      const containers = Array.from({ length: n }, (_, i) =>
        list({ tone: i + 1 === n ? "bad" : "" }),
      );
      await expect(write("board", { containers })).rejects.toThrow(`${word} entry (no name)`);
    }
  });

  it("checks depth before shape: a non-object past the limit is a depth problem", async () => {
    const deep = (n: number): unknown => (n === 0 ? "x" : group({}, [deep(n - 1)]));
    await expect(put([deep(5)])).rejects.toThrow(/nested more than 5 levels/);
  });

  it("refuses children that isn't a list", async () => {
    await expect(put([{ ...group(), children: "no" }])).rejects.toThrow(/children: must be a list/);
  });

  it("refuses a field named children, a name in fields and branch or leaf, and a depth or max under 1", () => {
    const field = (over: Record<string, unknown>) => () =>
      createRegistry([
        demo([
          structure,
          { ...tree, schema: { containers: { ...tree.schema.containers!, ...over } as never } },
        ]),
      ]);
    expect(field({ fields: { name: { kind: "text" }, children: { kind: "text" } } })).toThrow(
      /field named "children"/,
    );
    expect(field({ leaf: { name: { kind: "text" } } })).toThrow(/"name" in fields and leaf/);
    expect(field({ branch: { tone: { kind: "tone" } } })).toThrow(/"tone" in fields and branch/);
    for (const over of [{ depth: 0 }, { depth: 1.5 }, { max: 0 }, { max: 2.5 }])
      expect(field(over)).toThrow(/depth and a max of at least 1/);
    expect(
      field({
        add: [
          { label: "A", node: list() },
          { label: "A", node: list() },
        ],
      }),
    ).toThrow(/add label "A" is used twice/);
    expect(field({ add: [{ label: " ", node: list() }] })).toThrow(/add 1 needs a label/);
  });

  it("checks a number's range in branch and leaf separately, even under one name", () => {
    const field = (over: Record<string, unknown>) => () =>
      createRegistry([
        demo([
          structure,
          { ...tree, schema: { containers: { ...tree.schema.containers!, ...over } as never } },
        ]),
      ]);
    expect(
      field({
        branch: { wip: { kind: "number", min: 5, max: 1 } },
        leaf: { wip: { kind: "number", min: 0, max: 9 } },
      }),
    ).toThrow(/min above its max/);
  });

  it("refuses a registration with a key that isn't text, or a pick in both branch and leaf", () => {
    const field = (over: Record<string, unknown>) => () =>
      createRegistry([
        demo([
          structure,
          { ...tree, schema: { containers: { ...tree.schema.containers!, ...over } as never } },
        ]),
      ]);
    expect(field({ key: "tone" })).toThrow(/key "tone" must be a text field/);
    expect(field({ outline: ["nope"] })).toThrow(/outline names "nope"/);
    expect(
      field({ leaf: { desc: { kind: "boolean", disabledWhile: { field: "nope", is: ["x"] } } } }),
    ).toThrow(/disabled while "nope"/);
    expect(
      field({
        branch: { each: { kind: "pick", values: [] } },
        leaf: { each: { kind: "pick", values: [] } },
      }),
    ).toThrow(/pick "each" in branch and leaf/);
  });
});

describe("a rules field's own words for [[]] and []", () => {
  it("registers with always and never, and serves them in the schema", async () => {
    const worded: Customisation = {
      ...filter,
      schema: { show: { kind: "rules", always: "Every ticket", never: "No tickets" } },
      default: { show: [[]] },
    };
    const { read } = await hub([demo([structure, worded])]);
    expect((await read("filter")).schema.show).toMatchObject({
      always: "Every ticket",
      never: "No tickets",
    });
  });
});

describe("the vocabulary the verbs describe", () => {
  it("names the tree kind", () => {
    const verbs = customisationVerbs(() => []);
    for (const name of ["hub.customisations", "hub.customise"])
      expect(verbs.find((v) => v.name === name)!.description).toMatch(/tree \(a list of nested/);
  });
});
