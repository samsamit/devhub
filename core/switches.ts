// The user's feature switches (D8). Every feature folder is installed; what
// runs is the repo's default list (`features.json` at the root) plus the
// features the user turned on, minus those they turned off. The user's
// choices alone are saved, `{ "on": [...], "off": [...] }` in DEV_HUB_HOME's
// `features.json`, so a feature later added to or dropped from the default
// follows the default unless the user switched it. A change applies at once
// (`runtime.ts` starts or stops the features) and is saved once it has.
//
// The choices are a small JSON file rather than a table in dev-hub.db because
// they decide what starts: when a feature breaks start-up, the user can still
// read and fix them by hand.
//
// The `requires` rules: a feature runs with what it requires, so turning one
// on turns those on, and turning it off turns off those that ran only for it.
// Turning off one that an enabled feature requires is refused, naming them.
// A switch is saved as the user's choice even where it matches the default,
// so it holds whatever the default later says.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Feature } from "./feature.ts";
import { devHubHome } from "./storage.ts";
import { VerbFailure } from "./verbs.ts";

/** `${DEV_HUB_HOME ?? ~/.dev-hub}/features.json` */
export function userFeaturesFile(): string {
  return join(devHubHome(), "features.json");
}

/** The names in an enabled list file (`{ "enabled": [...] }`), or undefined when there is none. */
export function readEnabledList(file: string): string[] | undefined {
  if (!existsSync(file)) return undefined;
  const list = JSON.parse(readFileSync(file, "utf8")) as { enabled?: unknown };
  if (!Array.isArray(list.enabled) || !list.enabled.every((n) => typeof n === "string")) {
    throw new Error(`${file}: "enabled" must be a list of feature names`);
  }
  return list.enabled;
}

/** The features the user turned on and off, over the default list. */
export type FeatureChoices = { on: string[]; off: string[] };

const names = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((n) => typeof n === "string");

/**
 * The user's choices in `file` (`{ "on": [...], "off": [...] }`), or none
 * when there is no file. A file in LOCAL-11's shape, the whole enabled list
 * (`{ "enabled": [...] }`), is rewritten once as its differences from
 * `defaults` (start-up reads it first). Those differences are exactly what
 * the user switched only while the default is the one the list was written
 * against, as it is at LOCAL-14: the default must not change before every
 * home has started once on this version.
 *
 * A name an `installed` feature replaces (its manifest's `replaces`) is
 * rewritten once too, as that feature's.
 */
export function readChoices(
  file: string,
  defaults: readonly string[],
  installed: readonly Feature[] = [],
): FeatureChoices {
  const saved = readSaved(file, defaults);
  const choices = withoutReplaced(saved, installed);
  if (choices !== saved) writeChoices(file, choices);
  return choices;
}

/** The choices with each replaced name gone, its choice passed on unless its replacement has one. */
function withoutReplaced(saved: FeatureChoices, installed: readonly Feature[]): FeatureChoices {
  let choices = saved;
  for (const { name, replaces = [] } of installed) {
    for (const old of replaces) {
      const { on, off } = choices;
      if (!on.includes(old) && !off.includes(old)) continue;
      const chosen = on.includes(name) || off.includes(name);
      const pass = (list: string[]) =>
        list.flatMap((n) => (n !== old ? [n] : chosen ? [] : [name]));
      choices = { on: pass(on), off: pass(off) };
    }
  }
  return choices;
}

function readSaved(file: string, defaults: readonly string[]): FeatureChoices {
  if (!existsSync(file)) return { on: [], off: [] };
  const saved = JSON.parse(readFileSync(file, "utf8")) as unknown;
  if (typeof saved !== "object" || saved === null || Array.isArray(saved)) {
    throw new Error(`${file}: must be an object like { "on": [...], "off": [...] }`);
  }
  if ("enabled" in saved && !("on" in saved) && !("off" in saved)) {
    const enabled = saved.enabled;
    if (!names(enabled)) throw new Error(`${file}: "enabled" must be a list of feature names`);
    const choices = {
      on: enabled.filter((n) => !defaults.includes(n)),
      off: defaults.filter((n) => !enabled.includes(n)),
    };
    writeChoices(file, choices);
    return choices;
  }
  const { on = [], off = [] } = saved as { on?: unknown; off?: unknown };
  if (!names(on) || !names(off)) {
    throw new Error(`${file}: "on" and "off" must be lists of feature names`);
  }
  return { on, off };
}

function writeChoices(file: string, choices: FeatureChoices): void {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  writeFileSync(temp, `${JSON.stringify(choices)}\n`);
  renameSync(temp, file);
}

/** The names to run: the default list without what the user turned off, then what they turned on. */
export function wantedFeatures(defaults: readonly string[], choices: FeatureChoices): string[] {
  const kept = defaults.filter((n) => !choices.off.includes(n));
  return [...kept, ...choices.on.filter((n) => !kept.includes(n) && !choices.off.includes(n))];
}

/**
 * The installed features to run for the wanted names: unknown names are
 * dropped and missing requirements added (each with a warning), so a stale
 * or hand-edited list still starts. Keeps the wanted order, a requirement
 * before the feature that needed it.
 */
export function resolveEnabled(
  installed: readonly Feature[],
  wanted: readonly string[],
): { features: Feature[]; warnings: string[] } {
  const byName = new Map(installed.map((f) => [f.name, f]));
  const warnings: string[] = [];
  const names: string[] = [];
  for (const name of wanted) {
    if (!byName.has(name)) {
      warnings.push(`feature "${name}" is in the enabled list but not installed; skipped`);
      continue;
    }
    const missing = withRequirements(byName, name).filter((n) => !names.includes(n));
    const absent = missing.find((n) => !byName.has(n));
    if (absent) {
      warnings.push(`feature "${name}" requires "${absent}", which is not installed; skipped`);
      continue;
    }
    for (const added of missing.filter((n) => n !== name && !wanted.includes(n))) {
      warnings.push(`feature "${name}" requires "${added}"; turned it on`);
    }
    names.push(...missing);
  }
  return { features: names.map((n) => byName.get(n)!), warnings };
}

/** `name` after everything it requires (transitively), requirements first. */
function withRequirements(byName: ReadonlyMap<string, Feature>, name: string): string[] {
  const order: string[] = [];
  const seen = new Set<string>(); // Marked before its requirements: a cycle stops here.
  const visit = (n: string) => {
    if (seen.has(n)) return;
    seen.add(n);
    for (const need of byName.get(n)?.requires ?? []) visit(need);
    order.push(n);
  };
  visit(name);
  return order;
}

/** The enabled list after switching `name` on or off; throws `VerbFailure` when it can't. */
export function switchFeature(
  installed: readonly Feature[],
  enabled: readonly string[],
  name: string,
  on: boolean,
): string[] {
  const byName = new Map(installed.map((f) => [f.name, f]));
  const feature = byName.get(name);
  if (!feature) throw new VerbFailure(`no installed feature is called "${name}"`);
  if (feature.internal) throw new VerbFailure(`"${name}" is internal to dev-hub, not switchable`);
  if (on) {
    const needed = withRequirements(byName, name);
    const absent = needed.find((n) => !byName.has(n));
    if (absent) throw new VerbFailure(`"${name}" requires "${absent}", which is not installed`);
    return [...enabled, ...needed.filter((n) => !enabled.includes(n))];
  }
  const neededBy = enabled.filter((n) => byName.get(n)?.requires?.includes(name));
  if (neededBy.length > 0) {
    throw new VerbFailure(
      `"${name}" is needed by ${neededBy.map((n) => `"${n}"`).join(", ")}; turn ` +
        `${neededBy.length > 1 ? "those" : "it"} off first`,
    );
  }
  return enabled.filter((n) => n !== name);
}

/** One installed feature as Settings shows it. The shell imports it from `@dev-hub/core/client`. */
export type FeatureSwitch = {
  name: string;
  description: string;
  /** One line for people: the manifest's summary, or its description. */
  summary: string;
  requires: string[];
  /** Runs in this dev-hub: on by default or by the user's choice. */
  enabled: boolean;
};

export type FeatureSwitches = {
  /**
   * Every installed feature the user may switch (internal ones left out): the
   * default list's first, in its order, then the rest in installed order.
   */
  list: () => FeatureSwitch[];
  /**
   * Switches one feature on or off now and saves the user's choice once it
   * applied; returns the names that started or stopped.
   */
  set: (name: string, on: boolean) => Promise<string[]>;
};

/**
 * The switches over `installed`. `set` hands what should run to `apply` (the
 * runtime's), then saves the user's choice over `defaults` to `file`. The
 * file is read on every call, so a hand edit while dev-hub runs is kept, as
 * are names it holds that aren't installed here; what runs follows it on the
 * next switch or start.
 */
export function createFeatureSwitches(deps: {
  installed: readonly Feature[];
  /** The repo's default list. */
  defaults: readonly string[];
  file: string;
  /** Makes exactly these features run; without it (tests), only the choice is saved. */
  apply?: (features: readonly Feature[]) => Promise<void>;
}): FeatureSwitches {
  const saved = (): FeatureChoices => {
    try {
      return readChoices(deps.file, deps.defaults, deps.installed);
    } catch (error) {
      throw new VerbFailure(error instanceof Error ? error.message : String(error));
    }
  };
  // What runs for these choices, requirements included.
  const runWith = (choices: FeatureChoices): Feature[] =>
    resolveEnabled(deps.installed, wantedFeatures(deps.defaults, choices)).features;
  const enabledWith = (choices: FeatureChoices): string[] => runWith(choices).map((f) => f.name);
  // One switch at a time: each reads the choices the one before saved.
  let queue: Promise<unknown> = Promise.resolve();
  const set = async (name: string, on: boolean): Promise<string[]> => {
    const choices = saved();
    const enabled = enabledWith(choices);
    switchFeature(deps.installed, enabled, name, on); // Throws when the switch is refused.
    const without = (list: string[]) => list.filter((n) => n !== name);
    const next = on
      ? { on: [...without(choices.on), name], off: without(choices.off) }
      : { on: without(choices.on), off: [...without(choices.off), name] };
    const run = runWith(next);
    const after = run.map((f) => f.name);
    const changed = [
      ...after.filter((n) => !enabled.includes(n)),
      ...enabled.filter((n) => !after.includes(n)),
    ];
    // Applied even when the saved state doesn't change, so what runs catches
    // up with a hand edit; throws when a feature fails to start, saving nothing.
    await deps.apply?.(run);
    // Also saved when it only clears a contrary choice (a feature turned off
    // but running for one that requires it), so that choice can't return.
    const contrary = (on ? choices.off : choices.on).includes(name);
    if (changed.length > 0 || contrary) writeChoices(deps.file, next);
    return changed;
  };
  return {
    list: () => {
      const enabled = enabledWith(saved());
      const rank = (f: Feature) => {
        const at = deps.defaults.indexOf(f.name);
        return at < 0 ? deps.defaults.length : at;
      };
      return deps.installed
        .filter((f) => !f.internal)
        .toSorted((a, b) => rank(a) - rank(b))
        .map((f) => ({
          name: f.name,
          description: f.description,
          summary: f.summary ?? f.description,
          requires: f.requires ?? [],
          enabled: enabled.includes(f.name),
        }));
    },
    set: (name, on) => {
      const done = queue.then(() => set(name, on));
      queue = done.catch(() => {});
      return done;
    },
  };
}
