// End to end through the real installed features, the user's enabled list,
// the registry and the HTTP app.

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveEnabled, type Feature } from "@dev-hub/core";
import { createApp } from "@dev-hub/core/server";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import {
  createHub,
  FEATURES_FILE,
  installedNames,
  loadFeatures,
  publishUrl,
  readEnabled,
} from "./hub.ts";

const installed = await loadFeatures(installedNames());
/** The feature and everything it requires are installed. */
const runs = (name: string) =>
  resolveEnabled(installed, [name]).features.some((f) => f.name === name);

let home: string;
beforeEach(() => {
  // Start-up writes features' data (the library's folder): keep it in a scratch home.
  home = mkdtempSync(join(tmpdir(), "dev-hub-home-"));
  vi.stubEnv("DEV_HUB_HOME", home);
});
afterEach(() => vi.unstubAllEnvs());

async function hub() {
  const h = await createHub({ dbPath: ":memory:" });
  const call = h.registry.verbs;
  const run = (name: string, input: unknown) => {
    const verb = call.get(name);
    if (!verb) throw new Error(`no verb ${name}`);
    return verb.run(verb.input.parse(input), { db: h.db, emit: h.bus.emit });
  };
  return { ...h, run };
}

it("runs the repo's default list on a new home, with the lead off", async () => {
  const h = await hub();
  const defaults = resolveEnabled(installed, readEnabled()).features.map((f) => f.name);
  expect([...h.registry.features.keys()]).toEqual(defaults);
  expect(h.registry.features.has("lead")).toBe(false);
  const { features } = (await h.run("hub.installedFeatures", {})) as {
    features: { name: string; enabled: boolean }[];
  };
  expect(features.find((f) => f.name === "lead")?.enabled ?? false).toBe(false);
  expect(features.map((f) => f.name)).not.toContain("hello"); // the template is internal
  await h.stop();
});

it.skipIf(!runs("lead"))(
  "turns the lead on and off at once, kept across a restart in the home, never the repo's list",
  async () => {
    const repoList = readFileSync(FEATURES_FILE, "utf8");
    const first = await hub();
    expect(await first.run("hub.setFeature", { name: "lead", on: true })).toMatchObject({
      changed: ["lead"],
    });
    expect(first.registry.verbs.has("lead.start")).toBe(true); // At once, no restart.
    await first.stop();

    const second = await hub();
    expect(second.registry.verbs.has("lead.start")).toBe(true);
    const { features } = (await second.run("hub.features", {})) as { features: { name: string }[] };
    expect(features.map((f) => f.name)).toContain("lead");
    await second.run("hub.setFeature", { name: "lead", on: false });
    expect(second.registry.verbs.has("lead.start")).toBe(false);
    await second.stop();

    const third = await hub();
    expect(third.registry.verbs.has("lead.start")).toBe(false);
    await third.stop();
    expect(readFileSync(FEATURES_FILE, "utf8")).toBe(repoList);
    expect(JSON.parse(readFileSync(join(home, "features.json"), "utf8"))).toEqual({
      on: [],
      off: ["lead"],
    });
  },
);

it.skipIf(!runs("connectors"))(
  "a home that still names linear starts without a warning and saves connectors in its place",
  async () => {
    const file = join(home, "features.json");
    writeFileSync(file, '{ "on": ["linear"] }');
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const h = await hub();
    await h.stop();
    const warnings = warn.mock.calls.flat().join("\n");
    warn.mockRestore();
    expect(warnings).not.toContain("linear");
    expect(h.registry.features.has("connectors")).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ on: ["connectors"], off: [] });
  },
);

it.skipIf(!installedNames().includes("hello"))(
  "serves hello.greet over HTTP when the user's choices turn the template on",
  async () => {
    writeFileSync(join(home, "features.json"), '{ "on": ["hello"] }');
    const h = await createHub({ dbPath: ":memory:" });
    const { app } = createApp(h);
    const res = await app.request("/api/verbs/hello.greet", {
      method: "POST",
      body: JSON.stringify({ name: "Ada" }),
      headers: { "content-type": "application/json" },
    });
    expect(await res.json()).toEqual({ ok: true, output: { text: "Hello, Ada!" } });
    await h.stop();
  },
);

it("migrates and starts only the enabled features", async () => {
  const started: string[] = [];
  const fake = (name: string): Feature => ({
    name,
    description: `The ${name} feature.`,
    verbs: [],
    migrations: [{ id: "001", sql: `CREATE TABLE ${name}_items (id TEXT)` }],
    start: () => void started.push(name),
  });
  const featuresFile = join(home, "default.json");
  writeFileSync(featuresFile, '{ "enabled": ["on", "off"] }');
  writeFileSync(join(home, "features.json"), '{ "off": ["off"] }');
  const installed = [fake("on"), fake("off")];
  const h = await createHub({ dbPath: ":memory:", featuresFile, installed });
  const tables = h.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
  expect(tables.map((t) => t.name)).toContain("on_items");
  expect(tables.map((t) => t.name)).not.toContain("off_items");
  expect(started).toEqual(["on"]);
  expect([...h.registry.features.keys()]).toEqual(["on"]);
  await h.stop();
});

it("starts a home with a LOCAL-11 enabled list as the same choices over the default", async () => {
  const fake = (name: string): Feature => ({ name, description: `The ${name}.`, verbs: [] });
  const installed = [fake("a"), fake("b"), fake("c"), fake("d")];
  const featuresFile = join(home, "default.json");
  writeFileSync(featuresFile, '{ "enabled": ["a", "b"] }');
  writeFileSync(join(home, "features.json"), '{ "enabled": ["a", "c"] }');
  const first = await createHub({ dbPath: ":memory:", featuresFile, installed });
  expect([...first.registry.features.keys()]).toEqual(["a", "c"]);
  await first.stop();
  expect(JSON.parse(readFileSync(join(home, "features.json"), "utf8"))).toEqual({
    on: ["c"],
    off: ["b"],
  });
  // The default later gains "d": it runs, the user's choices still hold.
  writeFileSync(featuresFile, '{ "enabled": ["a", "b", "d"] }');
  const second = await createHub({ dbPath: ":memory:", featuresFile, installed });
  expect([...second.registry.features.keys()]).toEqual(["a", "d", "c"]);
  await second.stop();
});

it("installs every feature app/ depends on", () => {
  const pkg = JSON.parse(readFileSync(join(import.meta.dirname, "package.json"), "utf8"));
  const deps = Object.keys(pkg.dependencies).filter((d) => d.startsWith("@dev-hub/feature-"));
  expect(installedNames().map((n) => `@dev-hub/feature-${n}`)).toEqual(deps);
});

it("rejects an enabled list that is not a list of names", () => {
  const file = join(mkdtempSync(join(tmpdir(), "dev-hub-")), "features.json");
  writeFileSync(file, '{ "enabled": "hello" }');
  expect(() => readEnabled(file)).toThrow(/list of feature names/);
});

it("tells every session's `devhub` this server's URL, not the daily instance's", () => {
  const env: Record<string, string | undefined> = { DEV_HUB_URL: "http://127.0.0.1:5280" };
  publishUrl(5274, env);
  expect(env.DEV_HUB_URL).toBe("http://127.0.0.1:5274");
});
