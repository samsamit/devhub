// A feature lives in its own folder and describes itself here (D8). The core
// never names a feature: it only loads the manifests it is given.

import type { AgentEntry } from "./agent-tools.ts";
import type { ContextProvider } from "./context-verb.ts";
import type { Contribution, Customisation } from "./customisation.ts";
import type { HubEvent } from "./events.ts";
import type { Verb, VerbContext } from "./verbs.ts";

/** One forward-only schema step. See `storage.ts` for the rules. */
export type Migration = {
  /** Unique within the feature and never reused, e.g. `001-create-list`. */
  id: string;
  sql: string;
};

export type Feature = {
  /** The folder name under `features/`, e.g. `sessions`. */
  name: string;
  /** What the feature adds, written for the lead agent to read. */
  description: string;
  /**
   * One plain line, shown in Settings and as the feature's line in the lead's
   * brief (the lead reads `description` through `hub.features` when it needs
   * it); the description stands in when absent.
   */
  summary?: string;
  verbs: Verb[];
  /** Names of other features that must be enabled for this one to work. */
  requires?: string[];
  /**
   * Names this feature had before. A user's saved choice for one becomes the
   * choice for this feature (unless they made one), once, as it is read.
   */
  replaces?: string[];
  /**
   * Part of building dev-hub, not the user's to switch (e.g. the template
   * feature): Settings leaves it out and `hub.setFeature` refuses it. It runs
   * only when an enabled list names it.
   */
  internal?: boolean;
  /** Applied in order when the feature first runs; tables are named `<feature>_...`. */
  migrations?: Migration[];
  /**
   * Runs when the feature starts (at start-up, or when the user switches it
   * on while dev-hub runs), after migrations. Its verbs are registered by
   * then, so a start hook may call them and those of features joining with it.
   * For work a feature must do before its verbs run, e.g. marking sessions
   * that were live when dev-hub last stopped as stopped. It may run again
   * after `stop`, in the same process.
   */
  start?: (ctx: VerbContext) => void | Promise<void>;
  /**
   * Runs when the feature stops: the server shuts down ("shutdown") or the
   * user switches it off ("switch"). Meanwhile only its "read" and
   * `whileClosing` verbs answer, so the user can still end its work. Ends
   * what the feature keeps running (child processes, timers) and resolves
   * when they are gone; a later `start` begins afresh.
   */
  stop?: (reason: StopReason) => void | Promise<void>;
  /**
   * Events this feature hears on the server while it runs: one handler per
   * event type (e.g. `sessions.upserted`), called with the event and the
   * context its `start` hook gets. Heard from after `start` until before
   * `stop` on a switch-off; at shutdown until every feature has stopped, so
   * work that ends while dev-hub closes (a turn finishing) is still heard. A
   * handler that fails is logged, and the emitter never waits for one.
   */
  on?: Record<string, EventHandler>;
  /**
   * What a project may shape of this feature's data and views (Liquid UI,
   * P8): data only, no callbacks. Core stores one document per name and
   * project and serves them through `hub.customisations` and `hub.customise`
   * while the feature runs; see `customisation.ts`.
   */
  customisations?: Customisation[];
  /**
   * What this feature adds to other features' customisations while it runs
   * (ADR 0004): records beside a document's own (a ticket field it provides,
   * named `<this feature>.<name>`) and entries in a default. Core applies them
   * in `hub.customisations` only while both run; a project's saved document
   * never holds them.
   */
  contributes?: Contribution[];
  /**
   * The dev-hub agents this feature creates (the lead, its roles), whose
   * tools the user switches in Settings (`agent-tools.ts`): asked anew by
   * each `hub.agents` and `hub.agentTools` call while the feature runs.
   */
  agents?: (ctx: VerbContext) => Promise<AgentEntry[]>;
  /**
   * How a chat message carries this feature's items when the person attaches
   * them (docs/specs/context-picker.md): one reader per kind it owns, run by
   * core's `hub.context` while the feature runs.
   */
  context?: ContextProvider[];
};

export type EventHandler = (event: HubEvent, ctx: VerbContext) => void | Promise<void>;

export function defineFeature(feature: Feature): Feature {
  return feature;
}

/** Why a feature stops: dev-hub shuts down, or the user switched it off while dev-hub runs. */
export type StopReason = "shutdown" | "switch";

/** Calls every feature's `stop` at once; one failing does not keep the others running. */
export async function stopFeatures(
  features: readonly Feature[],
  reason: StopReason,
): Promise<void> {
  const results = await Promise.allSettled(features.map(async (f) => f.stop?.(reason)));
  for (const [i, result] of results.entries()) {
    if (result.status === "rejected") {
      console.error(`feature "${features[i]?.name}" failed to stop`, result.reason);
    }
  }
}
