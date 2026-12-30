// The verb registry of the running features. The UI, CLI and MCP server all
// read verbs from here, so a feature that isn't running leaves no trace: no
// verbs, no commands, no tools. Core's built-in `hub.*` verbs are always
// there. Features join and leave while dev-hub runs (`runtime.ts` applies a
// switch), so readers look verbs up at each call rather than keeping a copy.

import { z } from "zod";
import { builtinVerbs, HUB } from "./builtins.ts";
import { checkRegistrations } from "./customisation.ts";
import type { Feature } from "./feature.ts";
import type { FileStore } from "./files.ts";
import { memorySecretBackend, type SecretBackend } from "./secrets.ts";
import type { FeatureSwitches } from "./switches.ts";
import type { Verb } from "./verbs.ts";

export type Registry = {
  /** The running features, requirements first. */
  features: ReadonlyMap<string, Feature>;
  verbs: ReadonlyMap<string, Verb>;
  /**
   * The hub's secret store (ADR 0001), here because everything that makes a
   * context already holds the registry. Core hands each feature its own part
   * as `ctx.secrets`; nothing else reads it.
   */
  secrets: SecretBackend;
  /** The hub's file store (`files.ts`), when it has one; core hands each feature its part as `ctx.files`. */
  files?: FileStore;
  /**
   * Adds these features and their verbs, all or none; throws when one doesn't
   * fit. `order` (feature names) puts the running features in that order, as
   * a start with that list would.
   */
  add: (features: readonly Feature[], order?: readonly string[]) => void;
  /**
   * Drops these features, and their verbs but those `keep` picks; throws when
   * a running feature still requires one. Returns the function that drops the
   * kept verbs too (a stopping feature answers some until its `stop` ends).
   */
  remove: (names: readonly string[], keep?: (verb: Verb) => boolean) => () => void;
};

export function createRegistry(
  features: readonly Feature[],
  options: {
    /** The user's switches over every installed feature (`hub.installedFeatures`, `hub.setFeature`). */
    switches?: FeatureSwitches;
    /** Where secrets are kept (default: in memory, so only the real server touches the Keychain or a file). */
    secrets?: SecretBackend;
    /** The file store (default: none, so only a hub given a folder writes files). */
    files?: FileStore;
  } = {},
): Registry {
  const byName = new Map<string, Feature>();
  const verbs = new Map<string, Verb>();

  const add = (batch: readonly Feature[], order?: readonly string[]) => {
    const joined = new Map(byName);
    for (const feature of batch) {
      if (feature.name === HUB) throw new Error(`"${HUB}" is core's own name, not a feature's`);
      // A name is the feature's space for verbs, tables and secrets: no `.` or `/` to reach into another's.
      if (!FEATURE_NAME.test(feature.name)) {
        throw new Error(
          `feature "${feature.name}": a name is lowercase letters, digits and hyphens, starting with a letter`,
        );
      }
      if (joined.has(feature.name)) throw new Error(`feature "${feature.name}" is enabled twice`);
      joined.set(feature.name, feature);
    }
    const added = new Map<string, Verb>();
    for (const feature of batch) {
      for (const need of feature.requires ?? []) {
        if (!joined.has(need))
          throw new Error(`feature "${feature.name}" requires "${need}", which is not enabled`);
      }
      checkRegistrations(feature.name, feature.customisations ?? [], {
        requires: feature.requires ?? [],
        registrations: (name) => joined.get(name)?.customisations,
        verbs: feature.verbs.map((v) => v.name),
      });
      for (const verb of feature.verbs) {
        if (!verb.name.startsWith(`${feature.name}.`)) {
          throw new Error(`verb "${verb.name}" must be named "${feature.name}.<action>"`);
        }
        if (verbs.has(verb.name) || added.has(verb.name))
          throw new Error(`verb "${verb.name}" is registered twice`);
        checkSecretFields(verb);
        checkProposable(verb);
        added.set(verb.name, verb);
      }
    }
    for (const feature of batch) byName.set(feature.name, feature);
    if (order) {
      const rank = (name: string) => (order.includes(name) ? order.indexOf(name) : order.length);
      const sorted = [...byName.values()].toSorted((a, b) => rank(a.name) - rank(b.name));
      byName.clear();
      for (const feature of sorted) byName.set(feature.name, feature);
    }
    for (const [name, verb] of added) verbs.set(name, verb);
    // Core's own verbs stay last in listings.
    for (const verb of builtins) verbs.delete(verb.name);
    for (const verb of builtins) verbs.set(verb.name, verb);
  };

  const remove = (names: readonly string[], keep: (verb: Verb) => boolean = () => false) => {
    for (const [name, feature] of byName) {
      if (names.includes(name)) continue;
      const need = feature.requires?.find((n) => names.includes(n));
      if (need) throw new Error(`feature "${name}" requires "${need}", which would stop`);
    }
    const kept: Verb[] = [];
    for (const name of names) {
      for (const verb of byName.get(name)?.verbs ?? []) {
        if (keep(verb)) kept.push(verb);
        else verbs.delete(verb.name);
      }
      byName.delete(name);
    }
    return () => {
      // Only if still the same verb: the feature may have joined again since.
      for (const verb of kept) {
        if (verbs.get(verb.name) === verb && !byName.has(verb.name.split(".")[0]!)) {
          verbs.delete(verb.name);
        }
      }
    };
  };

  // Core's own verbs (`hub.*`) act on the shell, whichever features are on.
  const builtins = builtinVerbs(() => [...byName.values()], options.switches);
  add(features);
  const secrets = options.secrets ?? memorySecretBackend();
  return { features: byName, verbs, add, remove, secrets, files: options.files };
}

/**
 * A proposable verb (ADR 0016) must be one a proposal can hold and keep to a
 * project: no secret (it would sit in the proposal), an object input, and no
 * session scope or `beyond`.
 */
function checkProposable(verb: Verb) {
  if (!verb.proposable) return;
  const refuse = (why: string) => {
    throw new Error(`verb "${verb.name}" can't be proposable: ${why}`);
  };
  if (verb.secret?.length) refuse("it takes a secret");
  if (!(verb.input instanceof z.ZodObject)) refuse("its input isn't an object");
  if (typeof verb.scope === "object" && verb.scope.session) refuse("it is scoped by a session");
  // A call reaching past its project would be refused to the session, but not as a proposal.
  if (typeof verb.scope === "object" && verb.scope.beyond)
    refuse("its scope reaches beyond a project");
}

const FEATURE_NAME = /^[a-z][a-z0-9-]*$/;

/**
 * A verb's `secret` names fields of its input object, each a plain string
 * (optional at most): a default is no secret, and a value that isn't a string
 * could not be recognised and hidden.
 */
function checkSecretFields(verb: Verb) {
  for (const field of verb.secret ?? []) {
    const schema =
      verb.input instanceof z.ZodObject
        ? (verb.input.shape as Record<string, z.ZodType | undefined>)[field]
        : undefined;
    if (!schema) {
      throw new Error(`verb "${verb.name}" marks "${field}" secret, but its input has no ${field}`);
    }
    const inner = schema instanceof z.ZodOptional ? (schema.unwrap() as z.ZodType) : schema;
    if (!(inner instanceof z.ZodString)) {
      throw new Error(
        `verb "${verb.name}": the secret input "${field}" must be a plain string (z.string(), optional at most)`,
      );
    }
  }
}
