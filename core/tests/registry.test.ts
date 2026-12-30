import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import {
  createEventBus,
  createRegistry,
  createVerbContext,
  defineFeature,
  defineVerb,
  openDatabase,
  type HubEvent,
} from "../index.ts";

const CORE_VERBS = [
  "hub.openView",
  "hub.features",
  "hub.context",
  "hub.customisations",
  "hub.customise",
  "hub.agents",
  "hub.agentTools",
  "hub.agentMakeup",
  "hub.setAgentTool",
  "hub.appearance",
  "hub.setAppearance",
  "hub.undoAppearance",
  "hub.appearanceHistory",
];

const ping = defineVerb({
  name: "demo.ping",
  description: "Answers pong. Used to check that the registry works.",
  input: z.object({}),
  output: z.object({ reply: z.string() }),
  run: async () => ({ reply: "pong" }),
});

describe("createRegistry", () => {
  it("registers each enabled feature's verbs by name", () => {
    const registry = createRegistry([
      defineFeature({ name: "demo", description: "A demo.", verbs: [ping] }),
    ]);
    expect([...registry.verbs.keys()]).toEqual(["demo.ping", ...CORE_VERBS]);
  });

  it("hub.features lists the enabled features with their summaries and descriptions, and only those", async () => {
    const demo = defineFeature({ name: "demo", description: "A demo.", verbs: [ping] });
    const acme = defineFeature({
      name: "acme",
      description: "Acme's widgets, at length.",
      summary: "Widgets.",
      verbs: [],
    });
    const registry = createRegistry([demo, acme]);
    const ctx = createVerbContext({
      registry,
      db: openDatabase(":memory:"),
      bus: createEventBus(),
    });
    expect(ctx.verb?.("hub.features")?.risk).toBe("read");
    // A feature without a summary is summed up by its description.
    expect(await ctx.call?.("hub.features", {})).toEqual({
      features: [
        { name: "demo", summary: "A demo.", description: "A demo." },
        { name: "acme", summary: "Widgets.", description: "Acme's widgets, at length." },
      ],
    });
    expect(await ctx.call?.("hub.features", { names: ["acme", "gone"] })).toEqual({
      features: [{ name: "acme", summary: "Widgets.", description: "Acme's widgets, at length." }],
    });
    expect(ctx.verbs?.().map((v) => v.name)).toEqual(["demo.ping", ...CORE_VERBS]);
  });

  it("keeps the name hub for core's own verbs", () => {
    const feature = defineFeature({ name: "hub", description: "Not allowed.", verbs: [] });
    expect(() => createRegistry([feature])).toThrow(/core's own name/);
  });

  it("hub.openView publishes the view for every open window", async () => {
    const registry = createRegistry([]);
    const bus = createEventBus();
    const seen: HubEvent[] = [];
    bus.subscribe((e) => seen.push(e));
    const ctx = createVerbContext({ registry, db: openDatabase(":memory:"), bus });
    expect(ctx.verb?.("hub.openView")?.risk).toBe("write");
    const out = await ctx.call?.("hub.openView", { kind: "session", params: { id: "s1" } });
    const opened = { kind: "session", params: { id: "s1" }, pane: "right" };
    expect(out).toEqual({ opened });
    expect(seen).toEqual([{ type: "hub.openView", ...opened }]);
  });

  it("rejects a verb not named after its feature", () => {
    const feature = defineFeature({ name: "other", description: "Other.", verbs: [ping] });
    expect(() => createRegistry([feature])).toThrow(/must be named "other.<action>"/);
  });

  it("rejects a feature whose required feature is not enabled", () => {
    const feature = defineFeature({
      name: "demo",
      description: "A demo.",
      verbs: [ping],
      requires: ["sessions"],
    });
    expect(() => createRegistry([feature])).toThrow(/requires "sessions"/);
  });
});

describe("proposable verbs (ADR 0016)", () => {
  const proposable = {
    setting: () => "demo",
    describe: async () => ({ title: "Demo", fields: [] }),
  };
  const verb = (extra: Record<string, unknown>) =>
    defineVerb({
      name: "demo.set",
      description: "Sets a demo value the person chooses.",
      input: z.object({ value: z.string(), id: z.string() }),
      output: z.object({}),
      proposable,
      run: async () => ({}),
      ...extra,
    });
  const load = (v: ReturnType<typeof verb>) =>
    createRegistry([defineFeature({ name: "demo", description: "A demo.", verbs: [v] })]);

  it("accepts a proposable verb kept to a project, free or unscoped", () => {
    expect(() => load(verb({ scope: { project: "id" } }))).not.toThrow();
    expect(() => load(verb({ scope: "free" }))).not.toThrow();
    expect(() => load(verb({}))).not.toThrow();
  });

  it("refuses one that takes a secret, has no object input or is scoped by a session", () => {
    expect(() => load(verb({ secret: ["value"] }))).toThrow(
      /can't be proposable: it takes a secret/,
    );
    expect(() => load(verb({ input: z.string() }))).toThrow(/input isn't an object/);
    expect(() => load(verb({ scope: { session: "id" } }))).toThrow(/scoped by a session/);
    expect(() => load(verb({ scope: { project: "id", beyond: () => true } }))).toThrow(
      /reaches beyond a project/,
    );
  });
});

describe("canonicalJson", () => {
  it("sorts keys, leaves out undefined, and follows toJSON", async () => {
    const { canonicalJson } = await import("../index.ts");
    expect(canonicalJson({ b: 1, a: [undefined, { d: 2, c: undefined }] })).toBe(
      '{"a":[null,{"d":2}],"b":1}',
    );
    expect(canonicalJson({ at: new Date(0) })).toBe('{"at":"1970-01-01T00:00:00.000Z"}');
    expect(() => canonicalJson(new Map())).toThrow(/plain JSON/);
  });
});
