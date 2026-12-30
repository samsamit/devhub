// Core's own verbs, named `hub.<action>`. They act on the shell itself, so
// they belong to no feature; the registry adds them next to the enabled
// features' verbs, and no feature may be called "hub".

import { z } from "zod";
import { agentToolsVerbs } from "./agent-tools.ts";
import { appearanceVerbs } from "./appearance/verbs.ts";
import { contextVerb } from "./context-verb.ts";
import { customisationVerbs } from "./customisations.ts";
import type { Feature } from "./feature.ts";
import type { FeatureSwitches } from "./switches.ts";
import { defineVerb, type Verb } from "./verbs.ts";

/** The name prefix of core's built-in verbs and events. */
export const HUB = "hub";

export const ViewRequest = z.object({
  kind: z
    .string()
    .min(1)
    .describe(
      "The view's kind, as an enabled feature's UI registers it " +
        "(e.g. the kind a session's chat uses).",
    ),
  params: z
    .record(z.string(), z.string())
    .default({})
    .describe("The view's string params, e.g. { id } for a view that shows one item."),
  pane: z
    .enum(["center", "right"])
    .default("right")
    .describe("Where to show it: right (default), beside what the user works on, or center."),
});
export type ViewRequest = z.infer<typeof ViewRequest>;

/** The event `hub.openView` publishes; every open dev-hub window shows the view. */
export type OpenViewEvent = { type: "hub.openView" } & ViewRequest;

export const openView = defineVerb({
  name: "hub.openView",
  scope: "free",
  risk: "write",
  description:
    "Shows a view to the user in every open dev-hub window, in the right pane (default) or the " +
    "center, replacing what that pane showed. Use it to put something in front of the user, " +
    "e.g. a session they should look at. A kind no enabled feature knows shows as not " +
    "available. Changes only what the window shows. An agent's view always opens in the " +
    "right pane: the center is what the user works on, theirs to change.",
  input: ViewRequest,
  output: z.object({ opened: ViewRequest.describe("The view as it was sent to the windows.") }),
  run: async (asked, ctx) => {
    const request: ViewRequest = ctx.caller === "agent" ? { ...asked, pane: "right" } : asked;
    const event: OpenViewEvent = { type: "hub.openView", ...request };
    ctx.emit(event);
    return { opened: request };
  },
});

/** The event core publishes when the running features change; the browser registers their UI anew. */
export type FeaturesEvent = { type: "hub.features"; features: FeatureInfo[] };
export type FeatureInfo = { name: string; summary: string; description: string };

/** The running features as `hub.features` and its event list them; the description sums up one without a summary. */
export const featureInfo = (features: readonly Feature[]): FeatureInfo[] =>
  features.map(({ name, summary, description }) => ({
    name,
    summary: summary ?? description,
    description,
  }));

/** `hub.features`: the running features as their manifests describe them. */
export function featuresVerb(running: () => readonly Feature[]) {
  return defineVerb({
    name: "hub.features",
    scope: "free",
    risk: "read",
    description:
      "Lists the features enabled in this dev-hub, each with its name, a one-line summary and " +
      "its whole description: what it adds and how its verbs work together. Name features to " +
      "read only those. A feature's verbs are named `<feature>.<action>`; a feature not listed " +
      "is turned off and has no verbs. The user can switch features while dev-hub runs, so the " +
      "list can change.",
    input: z.object({
      names: z
        .array(z.string())
        .optional()
        .describe('Only these features (e.g. ["<feature>"]); a name not running is left out.'),
    }),
    output: z.object({
      features: z
        .array(
          z.object({
            name: z.string().describe("The feature's name, the prefix of its verbs."),
            summary: z.string().describe("What the feature adds, in one line."),
            description: z.string().describe("What the feature adds, in full."),
          }),
        )
        .describe("The enabled features, in the enabled list's order."),
    }),
    run: async ({ names }) => ({
      features: featureInfo(running()).filter((f) => !names || names.includes(f.name)),
    }),
  });
}

const FeatureSwitch = z.object({
  name: z.string().describe("The feature's name, the prefix of its verbs."),
  description: z.string().describe("What the feature adds."),
  summary: z.string().describe("One line for people, as Settings shows it."),
  requires: z.array(z.string()).describe("Features it needs; turning it on turns them on."),
  enabled: z.boolean().describe("Runs in this dev-hub: on by default or turned on by the user."),
});
const SwitchList = z
  .array(FeatureSwitch)
  .describe(
    "Every installed feature the user can switch: the default ones first, then the others.",
  );

/** `hub.installedFeatures`: every installed feature, on or off. */
export function installedFeaturesVerb(switches: FeatureSwitches) {
  return defineVerb({
    name: "hub.installedFeatures",
    scope: "free",
    risk: "read",
    description:
      "Lists every feature installed in this dev-hub, on or off, with what it adds, the " +
      "features it requires and whether it runs. Only the user switches features " +
      "(hub.setFeature); a switch applies at once.",
    input: z.object({}),
    output: z.object({ features: SwitchList }),
    run: async () => ({ features: switches.list() }),
  });
}

/** `hub.setFeature`: the user turns one feature on or off, at once. */
export function setFeatureVerb(switches: FeatureSwitches) {
  return defineVerb({
    name: "hub.setFeature",
    risk: "write",
    agents: false,
    description:
      "Turns one installed feature on or off while dev-hub runs: its verbs, tools and UI " +
      "come or go at once. Saved as the user's own choice over the default list " +
      "(DEV_HUB_HOME), so it holds across restarts and when the default changes. Turning one on turns on what it requires, and turning it off turns those off " +
      "again unless they run anyway; turning off one that an enabled feature requires is " +
      "refused, naming them. Only the user may call it, not an agent.",
    input: z.object({
      name: z.string().min(1).describe("The feature's name, as hub.installedFeatures lists it."),
      on: z.boolean().describe("true turns it on, false off."),
    }),
    output: z.object({
      changed: z
        .array(z.string())
        .describe("The features that started or stopped (it and any it required)."),
      features: SwitchList,
    }),
    run: async ({ name, on }) => {
      const changed = await switches.set(name, on);
      return { changed, features: switches.list() };
    },
  });
}

/** Core's verbs for a hub running these features, with the switches when it has them. */
export function builtinVerbs(
  running: () => readonly Feature[],
  switches?: FeatureSwitches,
): Verb[] {
  const verbs: Verb[] = [openView, featuresVerb(running), contextVerb(running)];
  if (switches) verbs.push(installedFeaturesVerb(switches), setFeatureVerb(switches));
  verbs.push(...customisationVerbs(running), ...agentToolsVerbs(running), ...appearanceVerbs());
  return verbs;
}
