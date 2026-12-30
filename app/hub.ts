// The composition root (D8). It is the one place that turns feature names
// into feature packages; core only receives the manifests. Every feature is
// installed: a workspace dependency of this package. What runs is the repo's
// default list (`features.json` at the root) with the user's own choices
// (DEV_HUB_HOME/features.json) applied.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createEventBus,
  createFileStore,
  createFeatureRuntime,
  createFeatureSwitches,
  createRegistry,
  openDatabase,
  readChoices,
  readEnabledList,
  resolveEnabled,
  userFeaturesFile,
  wantedFeatures,
  type Feature,
} from "@dev-hub/core";
import type { SecretBackend } from "@dev-hub/core/server";

/** The repo's default enabled list, which the user's choices change. */
export const FEATURES_FILE = join(import.meta.dirname, "..", "features.json");
const APP_PACKAGE = join(import.meta.dirname, "package.json");
const PREFIX = "@dev-hub/feature-";

/** The names in the repo's default enabled list. */
export function readEnabled(file: string = FEATURES_FILE): string[] {
  const names = readEnabledList(file);
  if (!names) throw new Error(`${file}: the default enabled list is missing`);
  return names;
}

/** Every installed feature: each `@dev-hub/feature-<name>` this package depends on. */
export function installedNames(pkgFile: string = APP_PACKAGE): string[] {
  const pkg = JSON.parse(readFileSync(pkgFile, "utf8")) as { dependencies?: object };
  return Object.keys(pkg.dependencies ?? {})
    .filter((d) => d.startsWith(PREFIX))
    .map((d) => d.slice(PREFIX.length));
}

export async function loadFeatures(names: readonly string[]): Promise<Feature[]> {
  return Promise.all(
    names.map(async (name) => {
      const mod = (await import(`@dev-hub/feature-${name}`)) as { default?: Feature };
      if (mod.default?.name !== name) {
        throw new Error(`@dev-hub/feature-${name} must default-export the "${name}" manifest`);
      }
      return mod.default;
    }),
  );
}

/**
 * Everything the server needs, wired from the default list and the user's choices, with each
 * feature started. `features` is what ran at start-up; the registry follows later switches.
 * Call `stop` before exiting so features end what they run.
 */
export async function createHub(
  options: {
    dbPath?: string;
    /** The default list (default: the repo's `features.json`). */
    featuresFile?: string;
    /** The user's choices over it (default: `features.json` in DEV_HUB_HOME). */
    enabledFile?: string;
    /** The installed manifests instead of app/'s dependencies (the stress scenario's fakes). */
    installed?: Feature[];
    /**
     * Where secrets are kept (ADR 0001). Default: in memory, so tests, the demo and the
     * stress scenario never touch the Keychain; the real server (server.ts) opens its own.
     */
    secrets?: SecretBackend;
    /** The file store's folder (`core/files.ts`). Default: none, so only the real server keeps files. */
    filesRoot?: string;
  } = {},
) {
  const installed = options.installed ?? (await loadFeatures(installedNames()));
  const enabledFile = options.enabledFile ?? userFeaturesFile();
  const defaults = readEnabled(options.featuresFile);
  const wanted = wantedFeatures(defaults, readChoices(enabledFile, defaults, installed));
  const { features, warnings } = resolveEnabled(installed, wanted);
  for (const warning of warnings) console.warn(`dev-hub: ${warning}`);
  const db = openDatabase(options.dbPath);
  const bus = createEventBus();
  // The runtime starts and stops features as the user switches them; the
  // switches reach it through `apply`, called only once it exists.
  const switches = createFeatureSwitches({
    installed,
    defaults,
    file: enabledFile,
    apply: (wanted) => runtime.apply(wanted),
  });
  const files = options.filesRoot ? createFileStore({ root: options.filesRoot, db }) : undefined;
  await files?.check();
  const registry = createRegistry([], { switches, secrets: options.secrets, files });
  const runtime = createFeatureRuntime({ registry, db, bus });
  await runtime.apply(features);
  return { features, registry, db, bus, stop: runtime.stop };
}

/**
 * Sets DEV_HUB_URL to the server actually listening. Sessions inherit the
 * environment, so a `devhub` or `devhub mcp` Claude runs in one reaches this
 * dev-hub (e.g. `pnpm dev` on 5274), not the daily instance it defaults to.
 */
export function publishUrl(
  port: number,
  env: Record<string, string | undefined> = process.env,
): void {
  env.DEV_HUB_URL = `http://127.0.0.1:${port}`;
}
