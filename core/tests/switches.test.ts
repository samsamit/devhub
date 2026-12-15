import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  createEventBus,
  createFeatureSwitches,
  createRegistry,
  createVerbContext,
  defineFeature,
  openDatabase,
  readChoices,
  readEnabledList,
  resolveEnabled,
  userFeaturesFile,
  VerbFailure,
  wantedFeatures,
  type Feature,
} from "../index.ts";
import { createApp } from "../server.ts";

const feature = (name: string, requires?: string[], internal?: boolean): Feature =>
  defineFeature({ name, description: `The ${name} feature.`, verbs: [], requires, internal });

// base <- mid <- top, plus a free-standing one and an internal template.
const installed = [
  feature("base"),
  feature("mid", ["base"]),
  feature("top", ["mid"]),
  feature("solo"),
  feature("template", [], true),
];

const scratchFile = () => join(mkdtempSync(join(tmpdir(), "dev-hub-switches-")), "features.json");
/** The user's saved choices, or undefined when nothing is saved. */
const savedChoices = (file: string) =>
  existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as unknown) : undefined;

/**
 * A hub whose registry holds `running`, the default list unless `defaults` is
 * given. No runtime: these tests read the choices (see "applying a switch").
 */
function hub(running: string[], defaults = running, file = scratchFile()) {
  const features = installed.filter((f) => running.includes(f.name));
  const switches = createFeatureSwitches({ installed, defaults, file });
  const registry = createRegistry(features, { switches });
  const ctx = createVerbContext({ registry, db: openDatabase(":memory:"), bus: createEventBus() });
  const set = (name: string, on: boolean) =>
    ctx.call!("hub.setFeature", { name, on }) as Promise<{
      changed: string[];
      features: { name: string; enabled: boolean }[];
    }>;
  return { file, ctx, registry, set };
}

describe("hub.installedFeatures", () => {
  it("lists every installed feature but internal ones, the default ones first", async () => {
    const { ctx } = hub(["base", "solo"]);
    const { features } = (await ctx.call!("hub.installedFeatures", {})) as { features: unknown[] };
    const entry = (name: string, requires: string[], on: boolean) => ({
      name,
      description: `The ${name} feature.`,
      summary: `The ${name} feature.`,
      requires,
      enabled: on,
    });
    expect(features).toEqual([
      entry("base", [], true),
      entry("solo", [], true),
      entry("mid", ["base"], false),
      entry("top", ["mid"], false),
    ]);
  });

  it("gives people the manifest's one-line summary, the description when it has none", async () => {
    const withSummary = defineFeature({
      name: "brief",
      description: "A long text for the lead agent.",
      summary: "Short, for people.",
      verbs: [],
    });
    const plain = feature("plain");
    const switches = createFeatureSwitches({
      installed: [withSummary, plain],
      defaults: ["brief", "plain"],
      file: scratchFile(),
    });
    expect(switches.list().map((f) => [f.description, f.summary])).toEqual([
      ["A long text for the lead agent.", "Short, for people."],
      ["The plain feature.", "The plain feature."],
    ]);
  });
});

describe("hub.setFeature", () => {
  it("turns a feature on with everything it requires, saved", async () => {
    const { set, file } = hub(["solo"]);
    const { changed, features } = await set("top", true);
    expect(changed).toEqual(["base", "mid", "top"]);
    expect(features.find((f) => f.name === "top")).toMatchObject({ enabled: true });
    expect(savedChoices(file)).toEqual({ on: ["top"], off: [] }); // Its requirements follow.
  });

  it("refuses to turn off a feature an enabled one requires, naming it", async () => {
    const { set, file } = hub(["base", "mid", "top"]);
    await expect(set("mid", false)).rejects.toThrow(/"mid" is needed by "top"; turn it off first/);
    await expect(set("base", false)).rejects.toThrow(/needed by "mid"/);
    expect(savedChoices(file)).toBeUndefined();
    expect((await set("top", false)).changed).toEqual(["top"]);
    expect((await set("mid", false)).changed).toEqual(["mid"]);
    expect(savedChoices(file)).toEqual({ on: [], off: ["top", "mid"] });
  });

  it("writes nothing when the state doesn't change", async () => {
    const { set, file } = hub(["solo"]);
    expect((await set("solo", true)).changed).toEqual([]);
    expect(savedChoices(file)).toBeUndefined();
  });

  it("refuses unknown and internal features", async () => {
    const { set } = hub([]);
    await expect(set("nope", true)).rejects.toBeInstanceOf(VerbFailure);
    await expect(set("template", true)).rejects.toThrow(/internal/);
  });

  it("is the user's alone: an agent is refused in-process and over HTTP", async () => {
    const { ctx, registry, file } = hub(["solo"]);
    expect(registry.verbs.get("hub.setFeature")).toMatchObject({ agents: false });
    await expect(
      ctx.as!("agent").call!("hub.setFeature", { name: "top", on: true }),
    ).rejects.toThrow(/user's to call/);
    const { app } = createApp({ registry, db: openDatabase(":memory:"), bus: createEventBus() });
    const res = await app.request("/api/verbs/hub.setFeature", {
      method: "POST",
      body: JSON.stringify({ name: "top", on: true }),
      headers: { "content-type": "application/json" },
    });
    expect(res.status).toBe(403);
    expect(savedChoices(file)).toBeUndefined();
  });

  it("is absent when the hub has no switches", () => {
    expect(createRegistry([]).verbs.has("hub.setFeature")).toBe(false);
  });
});

describe("resolveEnabled", () => {
  it("runs the wanted list, requirements first, skipping what isn't installed", () => {
    const { features, warnings } = resolveEnabled(installed, ["top", "gone", "solo"]);
    expect(features.map((f) => f.name)).toEqual(["base", "mid", "top", "solo"]);
    expect(warnings).toEqual([
      'feature "top" requires "base"; turned it on',
      'feature "top" requires "mid"; turned it on',
      'feature "gone" is in the enabled list but not installed; skipped',
    ]);
  });

  it("skips a feature whose requirement isn't installed", () => {
    const { features, warnings } = resolveEnabled([feature("lone", ["missing"])], ["lone"]);
    expect(features).toEqual([]);
    expect(warnings).toEqual([
      'feature "lone" requires "missing", which is not installed; skipped',
    ]);
  });

  it("runs an internal feature the list names", () => {
    expect(resolveEnabled(installed, ["template"]).features.map((f) => f.name)).toEqual([
      "template",
    ]);
  });
});

describe("the default list file", () => {
  it("is read as a list of names", () => {
    const file = scratchFile();
    expect(readEnabledList(file)).toBeUndefined();
    writeFileSync(file, '{ "enabled": "solo" }');
    expect(() => readEnabledList(file)).toThrow(/list of feature names/);
    writeFileSync(file, '{ "enabled": ["solo"] }');
    expect(readEnabledList(file)).toEqual(["solo"]);
  });
});

/** The names the saved choices enable, sorted. */
async function nextStart(h: ReturnType<typeof hub>): Promise<string[]> {
  const { features } = (await h.ctx.call!("hub.installedFeatures", {})) as {
    features: { name: string; enabled: boolean }[];
  };
  return features
    .filter((f) => f.enabled)
    .map((f) => f.name)
    .sort();
}

describe("the user's choices over the default", () => {
  it("live in DEV_HUB_HOME and are read as lists of names", () => {
    const home = mkdtempSync(join(tmpdir(), "dev-hub-home-"));
    vi.stubEnv("DEV_HUB_HOME", home);
    expect(userFeaturesFile()).toBe(join(home, "features.json"));
    vi.unstubAllEnvs();
    const file = join(home, "features.json");
    expect(readChoices(file, ["base"])).toEqual({ on: [], off: [] });
    writeFileSync(file, '{ "on": "solo" }');
    expect(() => readChoices(file, ["base"])).toThrow(/lists of feature names/);
    writeFileSync(file, '{ "on": ["solo"] }');
    expect(readChoices(file, ["base"])).toEqual({ on: ["solo"], off: [] });
    for (const bad of ["null", '"solo"', "[]"]) {
      writeFileSync(file, bad);
      expect(() => readChoices(file, ["base"]), bad).toThrow(/must be an object/);
    }
    // A name in both lists: off wins.
    expect(wantedFeatures(["base"], { on: ["solo", "base"], off: ["solo", "base"] })).toEqual([]);
  });

  it("pass from a replaced feature to its replacement once, saved; other unknown names stay", () => {
    const features = [...installed, { ...feature("new"), replaces: ["old"] }];
    const cases = [
      // Switched already: the old name only goes.
      [{ on: ["solo", "old", "new", "gone"] }, { on: ["solo", "new", "gone"], off: [] }],
      [
        { on: ["old"], off: ["new"] },
        { on: [], off: ["new"] },
      ],
      [
        { on: ["new"], off: ["old"] },
        { on: ["new"], off: [] },
      ],
      // Never switched: it takes the old one's choice.
      [{ on: ["old", "solo"] }, { on: ["new", "solo"], off: [] }],
      [{ off: ["old"] }, { on: [], off: ["new"] }],
      [{ enabled: ["base", "old"] }, { on: ["new"], off: [] }],
    ] as const;
    for (const [before, after] of cases) {
      const file = scratchFile();
      writeFileSync(file, JSON.stringify(before));
      expect(readChoices(file, ["base"], features)).toEqual(after);
      expect(savedChoices(file)).toEqual(after);
    }
  });

  it("run a feature added to the default for a user who switched another one", async () => {
    const file = scratchFile();
    await hub(["base"], ["base"], file).set("solo", true);
    // The default gained "mid".
    expect(await nextStart(hub(["base", "solo"], ["base", "mid"], file))).toEqual([
      "base",
      "mid",
      "solo",
    ]);
  });

  it("keep a feature the user turned off off, and one turned on on, when the default changes", async () => {
    const file = scratchFile();
    const first = hub(["base", "solo"], ["base", "solo"], file);
    await first.set("solo", false);
    await first.set("top", true);
    // The default gained "mid"; "solo" stays off and "top" on, though the default lacks it.
    expect(await nextStart(hub(["base"], ["base", "mid", "solo"], file))).toEqual([
      "base",
      "mid",
      "top",
    ]);
  });

  it("keep the requires rules: a requirement the user turned off runs while it is needed", async () => {
    const file = scratchFile();
    await hub(["base", "solo"], ["base", "solo"], file).set("base", false);
    // The default gained "mid", which requires "base".
    const later = hub(["solo"], ["solo", "mid"], file);
    expect(await nextStart(later)).toEqual(["base", "mid", "solo"]);
    await expect(later.set("base", false)).rejects.toThrow(/"base" is needed by "mid"/);
    // Turned on now, the stale "off" is cleared, so base stays when mid goes.
    expect((await later.set("base", true)).changed).toEqual([]);
    await later.set("mid", false);
    expect(await nextStart(later)).toEqual(["base", "solo"]);
  });

  it("turn off with a feature what ran only for it", async () => {
    const { set } = hub(["solo"]);
    await set("top", true);
    expect((await set("top", false)).changed).toEqual(["base", "mid", "top"]);
    const withBase = hub(["base"]); // base is on by default: it stays.
    await withBase.set("top", true);
    expect((await withBase.set("top", false)).changed).toEqual(["mid", "top"]);
  });

  it("migrate a LOCAL-11 file, the whole enabled list, into its differences from the default", () => {
    const file = scratchFile();
    writeFileSync(file, '{ "enabled": ["base", "top", "elsewhere"] }');
    const choices = { on: ["top", "elsewhere"], off: ["solo"] };
    expect(readChoices(file, ["base", "solo"])).toEqual(choices);
    // Rewritten once, so a later default no longer reads it as a whole list.
    expect(savedChoices(file)).toEqual(choices);
    expect(
      wantedFeatures(["base", "solo", "mid"], readChoices(file, ["base", "solo", "mid"])),
    ).toEqual(["base", "mid", "top", "elsewhere"]);
  });

  it("build on the file as it is now: a hand edit and names not installed here stay", async () => {
    const { set, file } = hub(["solo"]);
    writeFileSync(file, '{ "on": ["elsewhere"] }');
    expect((await set("base", true)).changed).toEqual(["base"]);
    expect(savedChoices(file)).toEqual({ on: ["elsewhere", "base"], off: [] });
  });
});
