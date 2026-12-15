// Runs features while dev-hub runs (D8). `apply` takes the features that
// should run and makes it so: the new ones join the registry, get their
// migrations and their `start` hook; the ones no longer wanted stop as at
// shutdown: only their "read" and `whileClosing` verbs stay reachable while
// their `stop` hook runs (so the user can still end a running turn), then
// they leave the registry. Start-up, a switch in Settings and shutdown all go
// through it, so no change waits for a restart. Each change is published as a
// `hub.features` event, and the browser registers the running features' UI
// from it.
//
// A running feature's `on` handlers hear the bus from its start until its stop
// (a switch-off) or until every feature has stopped (shutdown).
//
// Changes run one at a time, in the order asked. After `stop` (shutdown) the
// runtime refuses every change.

import { featureInfo, type FeaturesEvent } from "./builtins.ts";
import { createVerbContext } from "./context.ts";
import type { EventBus } from "./events.ts";
import { stopFeatures, type Feature } from "./feature.ts";
import type { Registry } from "./registry.ts";
import { migrate, type DatabaseSync } from "./storage.ts";
import { VerbFailure, type Verb } from "./verbs.ts";

export type FeatureRuntime = {
  /**
   * Runs exactly `wanted` (requirements first, the order `hub.features`
   * keeps), starting and stopping the difference. When a feature fails to
   * start, those this call started stop again and the error is thrown.
   * Refused once `stop` has begun.
   */
  apply: (wanted: readonly Feature[]) => Promise<void>;
  /**
   * Stops every running feature (shutdown), after any change under way. The
   * registry stays whole, so read and `whileClosing` verbs answer until exit
   * (the server refuses the rest); nothing is published.
   */
  stop: () => Promise<void>;
};

/** What a feature that is stopping still answers: what the server allows during shutdown. */
const answersWhileClosing = (verb: Verb) => verb.risk === "read" || verb.whileClosing === true;

export function createFeatureRuntime(deps: {
  registry: Registry;
  db: DatabaseSync;
  bus: EventBus;
}): FeatureRuntime {
  const { registry, db, bus } = deps;
  /** Each feature's own context (`start`, `on`): its `ctx.secrets` are that feature's. */
  const ctxFor = (feature: Feature) => createVerbContext({ ...deps, feature: feature.name });
  let stopped = false;
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const done = queue.then(work);
    queue = done.catch(() => {});
    return done;
  };
  /** Per running feature with `on` handlers, how to stop hearing. */
  const hearing = new Map<string, () => void>();
  const hear = (feature: Feature) => {
    const on = feature.on;
    if (!on) return;
    const ctx = ctxFor(feature);
    hearing.set(
      feature.name,
      bus.subscribe((event) => {
        const handler = Object.hasOwn(on, event.type) ? on[event.type] : undefined;
        if (!handler) return;
        void Promise.resolve()
          .then(() => handler(event, ctx))
          .catch((error: unknown) =>
            console.error(`feature "${feature.name}" failed on "${event.type}"`, error),
          );
      }),
    );
  };
  const deafen = (features: readonly Feature[]) => {
    for (const f of features) {
      hearing.get(f.name)?.();
      hearing.delete(f.name);
    }
  };
  const publish = () => {
    const event: FeaturesEvent = {
      type: "hub.features",
      features: featureInfo([...registry.features.values()]),
    };
    bus.emit(event);
  };
  const apply = async (wanted: readonly Feature[]) => {
    if (stopped) throw new VerbFailure("dev-hub is shutting down");
    const names = new Set(wanted.map((f) => f.name));
    // Dependents before what they require: the running order, reversed.
    const leaving = [...registry.features.values()].filter((f) => !names.has(f.name)).reverse();
    const joining = wanted.filter((f) => !registry.features.has(f.name));
    if (leaving.length === 0 && joining.length === 0) return;

    if (leaving.length > 0) {
      deafen(leaving);
      const drop = registry.remove(
        leaving.map((f) => f.name),
        answersWhileClosing,
      );
      try {
        await stopFeatures(leaving, "switch");
      } finally {
        drop();
      }
    }
    if (joining.length > 0) {
      // All join before any starts, so a start hook can call a feature that joins with it.
      registry.add(
        joining,
        wanted.map((f) => f.name),
      );
      const started: Feature[] = [];
      try {
        migrate(db, joining);
        for (const feature of joining) {
          started.push(feature);
          await feature.start?.(ctxFor(feature));
          hear(feature);
        }
      } catch (error) {
        deafen(started);
        registry.remove(joining.map((f) => f.name))();
        await stopFeatures(started.toReversed(), "switch");
        publish(); // A window may have read the list while they were starting.
        throw error;
      }
    }
    publish();
  };

  return {
    apply: (wanted) => inTurn(() => apply(wanted)),
    stop: () =>
      inTurn(async () => {
        if (stopped) return;
        stopped = true;
        const running = [...registry.features.values()];
        // Heard until all have stopped: work that ends while dev-hub closes still counts.
        await stopFeatures(running.toReversed(), "shutdown");
        deafen(running);
      }),
  };
}
