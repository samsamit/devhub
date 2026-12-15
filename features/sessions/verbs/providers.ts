// The Claude providers (docs/specs/providers.md): listing them is anyone's;
// adding, changing, making one the default, removing and moving a session
// to one are the person's alone. A provider holds no credential.

import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { SessionSummary } from "../chat.ts";
import { AutoSwitchSettings } from "../auto-switch.ts";
import { ProviderSettings, ProviderSummary } from "../providers.ts";
import type { HostOf } from "../host.ts";

const ProviderId = z.string().min(1).describe("The provider's id, from sessions.providers.");
const Settings = ProviderSettings.extend({
  name: z.string().min(1).describe("The person's name for the provider, e.g. Work."),
  binary: ProviderSettings.shape.binary.describe(
    "The `claude` to run as a full path (~ allowed), e.g. a wrapper script that exports a " +
      'token from the keychain and ends with `exec claude "$@"`; null or empty: `claude`.',
  ),
  directory: ProviderSettings.shape.directory.describe(
    "Its Claude config folder as a full path (~ allowed), e.g. ~/.claude-work; null or empty: " +
      "Claude's own folder, which can't be named explicitly.",
  ),
  env: ProviderSettings.shape.env.describe(
    "Environment values that aren't secret. Credentials (CLAUDE_CODE_OAUTH_TOKEN, " +
      "ANTHROPIC_AUTH_TOKEN, ANTHROPIC_API_KEY or anything token-shaped) are refused: they " +
      "belong in a wrapper script named as the binary.",
  ),
}).partial();
const Output = z.object({ provider: ProviderSummary.describe("The provider as it is now.") });

export const providers = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.providers",
    scope: "free",
    risk: "read",
    description:
      "Every Claude provider dev-hub can run sessions on (ways to run `claude`: a binary, a " +
      "config folder, launch flags, environment values; no credential). For each: whether it " +
      "is the default (new sessions start on it), who `claude` there is signed in as, its " +
      "version, models, usage windows, how many sessions run on it, and what is wrong with it. " +
      "Sessions switch only between providers on the same config folder. Only the user adds, " +
      "changes or removes providers or moves a session; an agent that sees a limit reached can " +
      "tell the user. Also auto-switch's settings: whether dev-hub moves a session off a " +
      "provider closing on a usage limit by itself (at its next turn, to a provider in the " +
      "order on its folder with room), the threshold and the order. Reads only.",
    input: z.object({
      refresh: z
        .boolean()
        .optional()
        .describe("Ask `claude` again (a start-up check, no model request)."),
      id: ProviderId.optional().describe("With refresh: ask about this provider only."),
    }),
    output: z.object({
      providers: z.array(ProviderSummary).describe("Every provider, the first-made first."),
      autoSwitch: AutoSwitchSettings.describe("Auto-switch's settings."),
    }),
    run: async ({ refresh, id }, ctx) => ({
      providers: await hostOf(ctx).providers(refresh ?? false, id),
      autoSwitch: hostOf(ctx).autoSwitchSettings(),
    }),
  });

export const setAutoSwitch = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.setAutoSwitch",
    scope: "free",
    risk: "write",
    agents: false,
    description:
      "Changes auto-switch (leave a field out to keep it). On, a session whose provider has a " +
      "usage window at the threshold or reached moves by itself before its next turn to the " +
      "default, else the first provider in the order, that shares its config folder, is signed " +
      "in, has room and offers its model family; the chat says so. New sessions start on the " +
      "first of them with room. A running turn always finishes where it is, and nothing moves " +
      "back after a reset. `order` is the whole list of provider ids after the default; a " +
      "provider not in it is never used automatically, so an empty order changes nothing. The " +
      "user's alone: it decides whose plan is spent.",
    input: AutoSwitchSettings.partial().extend({
      order: AutoSwitchSettings.shape.order.optional(),
    }),
    output: z.object({ autoSwitch: AutoSwitchSettings.describe("The settings as they are now.") }),
    run: async (patch, ctx) => ({ autoSwitch: hostOf(ctx).setAutoSwitch(patch) }),
  });

export const addProvider = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.addProvider",
    scope: "free",
    risk: "write",
    agents: false,
    description:
      "Adds a Claude provider: a name, and how to run `claude` (binary, config folder, launch " +
      "flags, environment). The person signs it in themselves (e.g. `CLAUDE_CONFIG_DIR=<folder> " +
      "claude auth login` in a terminal); dev-hub never does. It is checked, then asked who it " +
      "is (no model request). Not made the default. The user's alone.",
    input: Settings.required({ name: true }),
    output: Output,
    run: async (input, ctx) => ({ provider: await hostOf(ctx).addProvider(input) }),
  });

export const updateProvider = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.updateProvider",
    scope: "free",
    risk: "write",
    agents: false,
    description:
      "Changes a provider's settings (leave a field out to keep it). Idle sessions on it restart " +
      "with the new settings at their next message; a turn under way finishes as it is. A " +
      "changed config folder leaves its sessions' history in the old one: they go on with " +
      "another provider there, or wait for one. The user's alone.",
    input: Settings.extend({ id: ProviderId }),
    output: Output,
    run: async ({ id, ...patch }, ctx) => ({
      provider: await hostOf(ctx).updateProvider(id, patch),
    }),
  });

export const setDefaultProvider = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.setDefaultProvider",
    scope: "free",
    risk: "write",
    agents: false,
    description:
      "Makes a provider the default: new sessions, scheduled runs, the lead's first start and " +
      "room members start on it. No running session moves. The user's alone: it decides whose " +
      "plan is spent.",
    input: z.object({ id: ProviderId }),
    output: Output,
    run: async ({ id }, ctx) => ({ provider: hostOf(ctx).setDefaultProvider(id) }),
  });

export const removeProvider = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.removeProvider",
    scope: "free",
    risk: "approve",
    agents: false,
    description:
      "Removes a provider from dev-hub (never the default). It touches no config folder and " +
      "signs nothing out. Its sessions go on with the default when it shares their folder, " +
      "else with another provider there, else wait for one.",
    input: z.object({ id: ProviderId }),
    output: z.object({ id: z.string().describe("The removed provider's id.") }),
    run: async ({ id }, ctx) => {
      hostOf(ctx).removeProvider(id);
      return { id };
    },
  });

export const setProvider = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.setProvider",
    scope: { session: "id" },
    risk: "write",
    agents: false,
    description:
      "Moves a session to another provider, keeping its conversation: its next message resumes " +
      "the transcript there (a turn under way finishes first). Only to a provider on the " +
      "session's home config folder; refused otherwise with what would allow it. When the " +
      "provider doesn't offer the session's model, give `model`. The user's alone: it decides " +
      "whose plan is spent. Not for a subagent running inside its parent.",
    input: z.object({
      id: z.string().min(1).describe("The session's id."),
      providerId: ProviderId,
      model: z
        .string()
        .min(1)
        .nullable()
        .optional()
        .describe("The model to use there, or null for that provider's default."),
    }),
    output: z.object({ session: SessionSummary.describe("The session on its new provider.") }),
    run: async ({ id, providerId, model }, ctx) => ({
      session: hostOf(ctx).setProvider(id, providerId, model),
    }),
  });
