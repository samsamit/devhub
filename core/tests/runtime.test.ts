import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import {
  createEventBus,
  createFeatureRuntime,
  createFeatureSwitches,
  createRegistry,
  createVerbContext,
  defineFeature,
  defineVerb,
  openDatabase,
  type Feature,
  type HubEvent,
} from "../index.ts";
import { createApp } from "../server.ts";

const verb = (name: string) =>
  defineVerb({
    name,
    scope: "free",
    risk: "read",
    description: `The ${name} verb.`,
    input: z.object({}),
    output: z.object({ from: z.string() }),
    run: async () => ({ from: name }),
  });

/** A feature with one verb, `<name>.ping`, its own table, and hooks that log to `calls`. */
function feature(name: string, calls: string[], requires?: string[]): Feature {
  return defineFeature({
    name,
    description: `The ${name} feature.`,
    verbs: [verb(`${name}.ping`)],
    requires,
    migrations: [{ id: "001", sql: `CREATE TABLE ${name}_rows (id TEXT)` }],
    start: (ctx) => {
      calls.push(`start ${name}`);
      // A start hook can reach a feature that joins with it.
      if (requires?.length) void ctx.call!(`${requires[0]}.ping`, {});
    },
    stop: async () => void calls.push(`stop ${name}`),
  });
}

/** A hub wired as the composition root wires it, running `defaults` at first. */
async function hub(installed: Feature[], defaults: string[]) {
  const file = join(mkdtempSync(join(tmpdir(), "dev-hub-runtime-")), "features.json");
  const db = openDatabase(":memory:");
  const bus = createEventBus();
  const events: HubEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const switches = createFeatureSwitches({
    installed,
    defaults,
    file,
    apply: (wanted) => runtime.apply(wanted),
  });
  const registry = createRegistry([], { switches });
  const runtime = createFeatureRuntime({ registry, db, bus });
  await runtime.apply(installed.filter((f) => defaults.includes(f.name)));
  const ctx = createVerbContext({ registry, db, bus });
  const call = (name: string, input: object = {}) => ctx.call!(name, input);
  const running = async () =>
    ((await call("hub.features")) as { features: { name: string }[] }).features.map((f) => f.name);
  const verbNames = () => [...registry.verbs.keys()].filter((n) => !n.startsWith("hub."));
  const featureEvents = () => events.filter((e) => e.type === "hub.features");
  return { file, db, bus, registry, runtime, events, featureEvents, call, running, verbNames };
}

describe("a feature switched while dev-hub runs", () => {
  it("starts on at once: verbs, migrations, start hook, hub.features and an event", async () => {
    const calls: string[] = [];
    const base = feature("base", calls);
    const top = feature("top", calls, ["base"]);
    const h = await hub([base, top], []);
    expect(await h.running()).toEqual([]);
    calls.length = 0;

    const out = (await h.call("hub.setFeature", { name: "top", on: true })) as {
      changed: string[];
      features: { name: string; enabled: boolean }[];
    };
    expect(out.changed).toEqual(["base", "top"]);
    expect(out.features.every((f) => f.enabled)).toBe(true);
    expect(calls).toEqual(["start base", "start top"]);
    expect(h.verbNames()).toEqual(["base.ping", "top.ping"]);
    expect(await h.call("top.ping")).toEqual({ from: "top.ping" });
    expect(h.db.prepare("SELECT name FROM sqlite_master WHERE name = 'top_rows'").get()).toEqual({
      name: "top_rows",
    });
    expect(await h.running()).toEqual(["base", "top"]);
    const features = [
      { name: "base", summary: "The base feature.", description: "The base feature." },
      { name: "top", summary: "The top feature.", description: "The top feature." },
    ];
    expect(h.featureEvents().at(-1)).toEqual({ type: "hub.features", features });
    expect(JSON.parse(readFileSync(h.file, "utf8"))).toEqual({ on: ["top"], off: [] });
  });

  it("stops off at once: verbs gone first, then its stop hook, and an event", async () => {
    const calls: string[] = [];
    const h = await hub([feature("base", calls), feature("solo", calls)], ["base", "solo"]);
    const before = h.featureEvents().length;
    calls.length = 0;
    await h.call("hub.setFeature", { name: "solo", on: false });
    expect(calls).toEqual(["stop solo"]);
    expect(h.verbNames()).toEqual(["base.ping"]);
    await expect(h.call("solo.ping")).rejects.toThrow(/no verb "solo.ping"/);
    expect(await h.running()).toEqual(["base"]);
    expect(h.featureEvents().slice(before)).toEqual([
      {
        type: "hub.features",
        features: [
          { name: "base", summary: "The base feature.", description: "The base feature." },
        ],
      },
    ]);
  });

  it("can go off and on again, its data kept", async () => {
    const calls: string[] = [];
    const h = await hub([feature("solo", calls)], ["solo"]);
    h.db.prepare("INSERT INTO solo_rows VALUES ('kept')").run();
    await h.call("hub.setFeature", { name: "solo", on: false });
    await h.call("hub.setFeature", { name: "solo", on: true });
    expect(calls).toEqual(["start solo", "stop solo", "start solo"]);
    expect(h.db.prepare("SELECT id FROM solo_rows").all()).toEqual([{ id: "kept" }]);
    expect(await h.call("solo.ping")).toEqual({ from: "solo.ping" });
  });

  it("lists the new verbs over HTTP without a restart", async () => {
    const h = await hub([feature("solo", [])], []);
    const { app } = createApp({ registry: h.registry, db: h.db, bus: createEventBus() });
    const names = async () =>
      ((await (await app.request("/api/verbs")).json()) as { verbs: { name: string }[] }).verbs
        .map((v) => v.name)
        .filter((n) => !n.startsWith("hub."));
    expect(await names()).toEqual([]);
    await h.call("hub.setFeature", { name: "solo", on: true });
    expect(await names()).toEqual(["solo.ping"]);
  });

  it("stays off and saves nothing when its start hook fails", async () => {
    const calls: string[] = [];
    const broken = defineFeature({
      name: "broken",
      description: "Fails to start.",
      verbs: [verb("broken.ping")],
      requires: ["base"],
      start: () => {
        throw new Error("no luck");
      },
    });
    const h = await hub([feature("base", calls), broken], []);
    calls.length = 0;
    await expect(h.call("hub.setFeature", { name: "broken", on: true })).rejects.toThrow(/no luck/);
    expect(calls).toEqual(["start base", "stop base"]);
    expect(h.verbNames()).toEqual([]);
    expect(await h.running()).toEqual([]);
    expect(() => readFileSync(h.file)).toThrow(); // Nothing saved.
  });

  it("runs one switch at a time, each on the one before", async () => {
    const calls: string[] = [];
    const h = await hub([feature("a", calls), feature("b", calls)], []);
    await Promise.all([
      h.call("hub.setFeature", { name: "a", on: true }),
      h.call("hub.setFeature", { name: "b", on: true }),
    ]);
    expect(await h.running()).toEqual(["a", "b"]);
    expect(JSON.parse(readFileSync(h.file, "utf8"))).toEqual({ on: ["a", "b"], off: [] });
  });

  it("waits for its stop hook, answering only read and whileClosing verbs meanwhile", async () => {
    let finish = () => {};
    const slow = defineFeature({
      name: "slow",
      description: "Stops when its work is done.",
      verbs: [
        verb("slow.read"),
        { ...verb("slow.change"), risk: "write" },
        { ...verb("slow.end"), risk: "write", whileClosing: true },
      ],
      stop: (reason) => {
        expect(reason).toBe("switch");
        return new Promise<void>((resolve) => (finish = resolve));
      },
    });
    const h = await hub([slow], ["slow"]);
    let answered = false;
    const switching = h
      .call("hub.setFeature", { name: "slow", on: false })
      .then(() => (answered = true));
    // No new work reaches it; the user can still read and end what runs.
    await vi.waitFor(() => expect(h.verbNames()).toEqual(["slow.read", "slow.end"]));
    expect(await h.call("slow.end")).toEqual({ from: "slow.end" });
    expect(await h.running()).toEqual([]);
    expect(answered).toBe(false);
    finish();
    await switching;
    expect(answered).toBe(true);
    expect(h.verbNames()).toEqual([]);
  });

  it("keeps the running order a start would give when a feature comes back", async () => {
    const h = await hub([feature("a", []), feature("b", []), feature("c", [])], ["a", "b", "c"]);
    await h.call("hub.setFeature", { name: "a", on: false });
    await h.call("hub.setFeature", { name: "a", on: true });
    expect(await h.running()).toEqual(["a", "b", "c"]);
  });

  it("stays off when its migration fails, announcing the list again", async () => {
    const bad = defineFeature({
      name: "bad",
      description: "Its migration fails.",
      verbs: [verb("bad.ping")],
      migrations: [{ id: "001", sql: "NOT SQL" }],
    });
    const h = await hub([bad], []);
    const before = h.featureEvents().length;
    await expect(h.call("hub.setFeature", { name: "bad", on: true })).rejects.toThrow();
    expect(h.verbNames()).toEqual([]);
    expect(h.featureEvents().slice(before)).toEqual([{ type: "hub.features", features: [] }]);
  });
});

describe("the runtime", () => {
  it("keeps read and whileClosing verbs through shutdown, then refuses any switch", async () => {
    let finish: (() => void) | undefined;
    const sessions = defineFeature({
      name: "work",
      description: "Lets running work finish.",
      verbs: [verb("work.list"), { ...verb("work.interrupt"), risk: "write", whileClosing: true }],
      stop: (reason) => {
        expect(reason).toBe("shutdown");
        return new Promise<void>((resolve) => (finish = resolve));
      },
    });
    const h = await hub([sessions, feature("later", [])], ["work"]);
    const stopping = h.runtime.stop();
    await vi.waitFor(() => expect(finish).not.toBe(undefined));
    expect(await h.call("work.interrupt")).toEqual({ from: "work.interrupt" });
    expect(await h.call("work.list")).toEqual({ from: "work.list" });
    // A switch asked during shutdown runs after it, and is refused: nothing starts or is saved.
    const late = h.call("hub.setFeature", { name: "later", on: true });
    finish!();
    await stopping;
    await expect(late).rejects.toThrow(/shutting down/);
    expect(h.verbNames()).not.toContain("later.ping");
    expect(() => readFileSync(h.file)).toThrow();
  });

  it("stops every feature at shutdown without announcing it", async () => {
    const calls: string[] = [];
    const h = await hub([feature("base", calls), feature("top", calls, ["base"])], ["base", "top"]);
    const before = h.featureEvents().length;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await h.runtime.stop();
    error.mockRestore();
    expect(calls.toSorted()).toEqual(["start base", "start top", "stop base", "stop top"]);
    expect(h.featureEvents().length).toBe(before); // Open windows keep their UI.
  });

  it("logs a failing stop hook and stops the others", async () => {
    const calls: string[] = [];
    const bad = defineFeature({
      name: "bad",
      description: "Fails to stop.",
      verbs: [],
      stop: async () => {
        throw new Error("boom");
      },
    });
    const h = await hub([bad, feature("solo", calls)], ["bad", "solo"]);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await h.runtime.stop();
    expect(calls).toEqual(["start solo", "stop solo"]);
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });
});

describe("a feature's on handlers", () => {
  /** A feature that writes down each `other.happened` it hears, and who heard it. */
  function listener(heard: string[]) {
    return defineFeature({
      name: "ears",
      description: "Hears events.",
      verbs: [],
      on: {
        "other.happened": (event, ctx) => void heard.push(`${String(event.n)} as ${ctx.caller}`),
      },
    });
  }
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("hear events of their type while the feature runs, as the user", async () => {
    const heard: string[] = [];
    const h = await hub([listener(heard)], ["ears"]);
    h.bus.emit({ type: "other.happened", n: 1 });
    h.bus.emit({ type: "other.ignored", n: 2 });
    await tick();
    expect(heard).toEqual(["1 as user"]);
  });

  it("hear nothing before the feature starts, after a switch-off, or after shutdown", async () => {
    const heard: string[] = [];
    const h = await hub([listener(heard)], []);
    h.bus.emit({ type: "other.happened", n: 1 });
    await h.call("hub.setFeature", { name: "ears", on: true });
    h.bus.emit({ type: "other.happened", n: 2 });
    await h.call("hub.setFeature", { name: "ears", on: false });
    h.bus.emit({ type: "other.happened", n: 3 });
    await h.call("hub.setFeature", { name: "ears", on: true });
    h.bus.emit({ type: "other.happened", n: 4 });
    await h.runtime.stop();
    h.bus.emit({ type: "other.happened", n: 5 });
    await tick();
    expect(heard).toEqual(["2 as user", "4 as user"]);
  });

  it("keep hearing while features stop at shutdown, then hear nothing", async () => {
    const heard: string[] = [];
    let finish!: () => void;
    const slow = defineFeature({
      name: "slow",
      description: "Ends its work at shutdown.",
      verbs: [],
      stop: () => new Promise<void>((resolve) => (finish = resolve)),
    });
    const h = await hub([slow, listener(heard)], ["slow", "ears"]);
    const stopping = h.runtime.stop();
    await tick();
    h.bus.emit({ type: "other.happened", n: 1 });
    finish();
    await stopping;
    h.bus.emit({ type: "other.happened", n: 2 });
    await tick();
    expect(heard).toEqual(["1 as user"]);
  });

  it("stop hearing when a feature starting with them fails, so a retry hears once", async () => {
    const heard: string[] = [];
    const broken = defineFeature({
      name: "broken",
      description: "Fails to start.",
      verbs: [],
      start: () => {
        throw new Error("no");
      },
    });
    const h = await hub([listener(heard), broken], []);
    await expect(h.runtime.apply([listener(heard), broken])).rejects.toThrow("no");
    h.bus.emit({ type: "other.happened", n: 1 });
    await h.runtime.apply([listener(heard)]);
    h.bus.emit({ type: "other.happened", n: 2 });
    await tick();
    expect(heard).toEqual(["2 as user"]);
  });

  it("log a failing handler without troubling the emitter", async () => {
    const failing = defineFeature({
      name: "bad",
      description: "Fails on events.",
      verbs: [],
      on: {
        "other.happened": async () => {
          throw new Error("boom");
        },
      },
    });
    const h = await hub([failing], ["bad"]);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => h.bus.emit({ type: "other.happened" })).not.toThrow();
    await tick();
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });
});
