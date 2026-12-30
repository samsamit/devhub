// The one VerbContext a hub hands to every verb, whichever transport called
// it. `call` lets a verb use another feature's verb without importing it (D8).

import { AsyncLocalStorage } from "node:async_hooks";
import { switchRefusal } from "./agent-tools.ts";
import { HUB } from "./builtins.ts";
import { reofferEvent } from "./customisations.ts";
import type { EventBus } from "./events.ts";
import type { FileStore } from "./files.ts";
import type { Registry } from "./registry.ts";
import { redact, REDACTED, scopedSecrets, secretValues, type SecretBackend } from "./secrets.ts";
import type { DatabaseSync } from "./storage.ts";
import {
  agentRefusal,
  VerbFailure,
  type AgentRef,
  type Caller,
  type Verb,
  type VerbContext,
} from "./verbs.ts";

/**
 * The secret input values of the verb calls under way in this async flow.
 * Every context's `emit` hides them, so an event is clean whichever context
 * emits it: the verb's own, one from `as`, a called verb's, or the one a
 * feature kept from `start`, and also work the verb started and didn't wait for.
 */
const hiding = new AsyncLocalStorage<readonly string[]>();

/**
 * Runs a verb on parsed input, as every transport and `ctx.call` do: in a
 * context holding the secrets of the verb's own feature (its name's first
 * part, which the registry checks), and with `hide` (`secretValues` of its
 * input) replaced by `[secret]` in the events emitted meanwhile and in its
 * output. What it throws goes through `redactError` at the caller.
 */
export async function runVerb(
  stores: { secrets: SecretBackend; files?: FileStore },
  verb: Verb,
  input: unknown,
  ctx: VerbContext,
  hide: readonly string[],
): Promise<unknown> {
  const owner = verb.name.slice(0, verb.name.indexOf("."));
  const runIn: VerbContext = {
    ...ctx,
    secrets: owner === HUB ? undefined : scopedSecrets(stores.secrets, owner),
    files: owner === HUB ? undefined : stores.files?.of(owner),
  };
  // A verb called by a verb that took a secret hides that one too.
  const all = [...(hiding.getStore() ?? []), ...hide];
  const run = () => verb.run(input, runIn);
  const output = await (all.length > 0 ? hiding.run(all, run) : run());
  return redact(verb.output.parse(output), all);
}

/**
 * What a verb that took a secret threw, as a new error of the same kind with
 * the redacted message and stack and nothing else: its other properties (a
 * cause, a request it carries) could hold the value.
 */
export function redactError(error: unknown, hide: readonly string[]): unknown {
  if (hide.length === 0) return error;
  if (!(error instanceof Error)) return redact(typeof error === "string" ? error : REDACTED, hide);
  const message = redact(error.message, hide);
  const clean = error instanceof VerbFailure ? new VerbFailure(message) : new Error(message);
  clean.stack = redact(error.stack ?? message, hide);
  return clean;
}

export function createVerbContext(deps: {
  registry: Registry;
  db: DatabaseSync;
  bus: EventBus;
  /** Who calls (default "user"); `ctx.call` passes it on to the verbs it calls. */
  caller?: Caller;
  /** The dev-hub session whose in-session tools call (`ctx.session`); `ctx.call` passes it on. */
  session?: string;
  /** The dev-hub agent whose tools call (`ctx.agent`); `ctx.call` checks its switches, never passes it on. */
  agent?: AgentRef;
  /** The feature this context is handed to (its `start` hook, its `on` handlers): `ctx.secrets` is its own. */
  feature?: string;
  /** The feature whose own context called the verb this context runs (`ctx.from`); set by `call` only. */
  from?: string;
  /** The agent whose switches let the call through (`ctx.switchedOff`); set by `call` only. */
  switchedFor?: AgentRef;
}): VerbContext {
  // `feature` stays here: no context made from this one (for `as`, for a called verb) carries its secrets.
  const { agent, feature, from, switchedFor, ...rest } = deps;
  // The context a switched call's verb runs in: the same caller and session, no switches
  // (it can ask which verbs the agent has off, `switchedOff`).
  let unswitched: VerbContext | undefined;
  // What a called verb gets to spread: this context without the feature's secrets, naming the
  // feature as `from`; for a context that has `from`, one without it (it isn't carried on).
  let bare: VerbContext | undefined;
  const ctx: VerbContext = {
    caller: deps.caller ?? "user",
    ...(deps.session ? { session: deps.session } : {}),
    ...(from ? { from } : {}),
    ...(agent ? { agent } : {}),
    ...(switchedFor
      ? {
          switchedOff: (name: string) => {
            const verb = deps.registry.verbs.get(name);
            return verb === undefined || switchRefusal(deps.db, switchedFor, verb) !== undefined;
          },
        }
      : {}),
    db: deps.db,
    emit: (event) => deps.bus.emit(redact(event, hiding.getStore() ?? [])),
    ...(feature
      ? {
          secrets: scopedSecrets(deps.registry.secrets, feature),
          ...(deps.registry.files ? { files: deps.registry.files.of(feature) } : {}),
          reoffer: (name: string, project: string) => {
            const running = [...deps.registry.features.values()];
            const event = reofferEvent(deps.db, running, feature, name, project);
            if (event) deps.bus.emit(event);
          },
        }
      : {}),
    call: async (name, input) => {
      const verb = deps.registry.verbs.get(name);
      if (!verb) throw new VerbFailure(`no verb "${name}"`);
      // An agent's call is refused here as the server refuses it (D17), then by its switches.
      const refused =
        (ctx.caller === "agent" ? agentRefusal(verb) : undefined) ??
        (agent ? switchRefusal(deps.db, agent, verb) : undefined);
      if (refused) throw new VerbFailure(refused);
      const runIn = agent
        ? (unswitched ??= createVerbContext({ ...rest, switchedFor: agent }))
        : feature
          ? (bare ??= createVerbContext({ ...rest, from: feature }))
          : from
            ? (bare ??= createVerbContext(rest))
            : ctx;
      let hide = secretValues(verb, input);
      try {
        const parsed = verb.input.parse(input);
        hide = secretValues(verb, input, parsed);
        return await runVerb(deps.registry, verb, parsed, runIn, hide);
      } catch (error) {
        throw redactError(error, hide);
      }
    },
    verb: (name) => deps.registry.verbs.get(name),
    verbs: () => [...deps.registry.verbs.values()],
    as: (caller, options = {}) =>
      !feature &&
      !from &&
      caller === ctx.caller &&
      options.session === ctx.session &&
      options.agent === agent
        ? ctx
        : createVerbContext({ ...rest, caller, session: options.session, agent: options.agent }),
  };
  return ctx;
}
