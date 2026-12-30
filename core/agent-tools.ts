// Tool switches (P4 as amended; tickets spec 9.2). Every dev-hub agent, the
// lead and each role, has a switch per feature for its read verbs and one for
// its write verbs. A verb's feature is the prefix of its name; approve and
// `agents: false` verbs are never an agent's (the floor, `agentRefusal`).
// Core's own `hub.*` verbs are one more group, `hub`; only `hub.openView` is
// fixed: every session may show the user a view.
// Defaults: "all" (the lead) has every switch on, "read" (a role) has read on
// and write off, but for the features its `writes` names (project sessions:
// pages; `docs/specs/session-tools.md`). Only the user's differences from the defaults are stored
// (`hub_agent_tools`); setting a switch back to its default deletes its row.
//
// Features name their agents through the manifest's `agents` hook; core
// names none. Switches apply twice: the sessions feature leaves a switched-off
// verb out of an agent's tools, and `ctx.call` refuses it (`context.ts`).
//
// An agent's make-up (`hub.agentMakeup`): what it is told and what it can do,
// on one read-only page. The feature that creates the agent answers through
// its entry's `makeup` hook, from the code that builds the agent's real
// session; core only serves it.

import { z } from "zod";
import type { Feature } from "./feature.ts";
import type { DatabaseSync } from "./storage.ts";
import { coreTables } from "./tables.ts";
import {
  agentRefusal,
  defineVerb,
  VerbFailure,
  type AgentRef,
  type Verb,
  type VerbContext,
} from "./verbs.ts";

/** An agent a feature offers for switching (the manifest's `agents` hook). */
export type AgentEntry = AgentRef & {
  title: string;
  description: string;
  /**
   * Where it comes from, for people (a library, a project's personal library):
   * Settings groups agents by it. Left out, it is one of dev-hub's built-in agents.
   */
  group?: string;
  /**
   * What the agent is made of now, for `hub.agentMakeup`: built by the code
   * that builds its real session's prompt and tools, never a second copy.
   * Left out, the agent has no make-up to show.
   */
  makeup?: (ctx: VerbContext) => Promise<AgentMakeup>;
};
/** An agent as `hub.agents` lists it. */
export type AgentListing = Omit<AgentEntry, "makeup" | "writes" | "only" | "group"> & {
  group: string;
  hasMakeup: boolean;
  writes: string[];
};

/** One named part of what an agent is told: of its system prompt, or of its first message. */
export const PromptPart = z.object({
  title: z.string().describe("The part's name for people, e.g. Brief or Notes."),
  source: z
    .string()
    .nullable()
    .describe(
      "Where the text comes from (a file's path, a verb), or, with no text, why none is " +
        "shown; or null.",
    ),
  text: z
    .string()
    .nullable()
    .describe(
      "The part's text; null when there is no fixed text to show: Claude Code's own prompt, " +
        "or a part written anew each time.",
    ),
});
export type PromptPart = z.infer<typeof PromptPart>;

/** One dev-hub tool an agent gets: a verb as its session's `devhub` server offers it. */
export const AgentTool = z.object({
  name: z
    .string()
    .describe("The tool's name as the agent calls it: mcp__devhub__<feature>_<action>."),
  verb: z.string().describe("The verb it runs: <feature>.<action>."),
  description: z.string().describe("The description the agent reads."),
  parameters: z
    .record(z.string(), z.unknown())
    .describe("The tool's input as a JSON Schema object; bound fields are left out."),
  risk: z.enum(["read", "write"]).describe("read: it only looks; write: it changes things."),
  bound: z
    .array(z.string())
    .describe("Input fields dev-hub fills in for this agent, which it never sees; usually none."),
});
export type AgentTool = z.infer<typeof AgentTool>;

/** Which of Claude Code's built-in tools (Read, Edit, Bash...) an agent keeps. */
export const BuiltInTools = z.object({
  only: z
    .array(z.string())
    .nullable()
    .describe("The only built-in tools it has (empty: none); null: all of Claude Code's."),
  except: z.array(z.string()).describe("Built-in tools taken away from it."),
});
export type BuiltInTools = z.infer<typeof BuiltInTools>;

/** What an agent is made of (`hub.agentMakeup`). */
export const AgentMakeup = z.object({
  prompt: z
    .object({
      mode: z
        .enum(["append", "replace"])
        .describe(
          "append: the parts come after Claude Code's own system prompt; replace: they are " +
            "the whole system prompt.",
        ),
      parts: z
        .array(PromptPart)
        .describe("The parts in order; their texts joined by a blank line are what it is told."),
    })
    .describe("The system prompt as assembled for the agent's next launch."),
  firstMessage: z
    .array(PromptPart)
    .describe(
      "The parts of the first message dev-hub itself writes to the agent when it starts, in " +
        "order; empty when dev-hub writes none. It is a message, not part of the system prompt.",
    ),
  tools: z
    .array(AgentTool)
    .describe(
      "The dev-hub tools it gets now: after its tool switches, never approve or user-only verbs.",
    ),
  builtIn: BuiltInTools.describe("The built-in tools it keeps."),
  model: z.string().nullable().describe("Its model (alias or id); null: the user's default."),
  effort: z.string().nullable().describe("Its reasoning effort; null: the model's default."),
  notes: z.array(z.string()).describe("Short remarks on how to read this."),
});
export type AgentMakeup = z.infer<typeof AgentMakeup>;

/** How a prompt's parts are joined into the text the agent gets: a blank line. */
export const PROMPT_PART_SEPARATOR = "\n\n";

/** Stands for Claude Code's own system prompt: first when an agent's prompt is appended to it. */
const CLAUDE_CODE_PART: PromptPart = {
  title: "Claude Code's system prompt",
  source: "Claude Code's own text; dev-hub doesn't hold it",
  text: null,
};
/** One feature's switches for one agent: on or off, null where it has no such verbs for it. */
export type FeatureTools = { feature: string; read: boolean | null; write: boolean | null };
/** One agent's switches, the item `hub.agentTools` answers and `hub.agentToolsChanged` carries. */
export type AgentTools = {
  agent: string;
  defaults: AgentRef["defaults"];
  /** The features whose write switch is on by default for "read" defaults. */
  writes: string[];
  features: FeatureTools[];
};
export type AgentToolsEvent = { type: "hub.agentToolsChanged"; agent: AgentTools };

type Risk = "read" | "write";

/** Core's verb every agent keeps, outside the switches: it only changes what the window shows. */
const SHOWS_ONLY = "hub.openView";

/** Whether a verb's calls are kept to projects: its scope names a project or session, or lists projects. */
export const keptToProjects = ({ scope }: Verb) =>
  typeof scope === "object" && Boolean(scope.project || scope.session || scope.lists);

const featureOf = (verb: Verb) => verb.name.slice(0, verb.name.indexOf("."));
const riskOf = (verb: Verb): Risk => (verb.risk === "read" ? "read" : "write");
/** Whether an agent's switch for one feature's verbs of a risk is on when the user hasn't set it. */
export const onByDefault = (
  agent: Pick<AgentRef, "defaults" | "writes">,
  feature: string,
  risk: Risk,
) => agent.defaults === "all" || risk === "read" || (agent.writes ?? []).includes(feature);

/**
 * The verbs an agent with these defaults may be offered as tools, before
 * switches: every verb an agent may call with an object input; for "read",
 * only those kept to projects, and opening a view.
 */
export function offeredVerbs(
  verbs: readonly Verb[],
  defaults: AgentRef["defaults"],
  only?: AgentRef["only"],
): Verb[] {
  return verbs.filter(
    (verb) =>
      agentRefusal(verb) === undefined &&
      withinCeiling(only, verb) &&
      verb.input instanceof z.ZodObject &&
      (defaults === "all" || verb.name === SHOWS_ONLY || keptToProjects(verb)),
  );
}

/** Whether a ceiling (`AgentRef.only`) leaves the verb in; opening a view always stays. */
const withinCeiling = (only: AgentRef["only"], verb: Verb) =>
  !only || verb.name === SHOWS_ONLY || only.includes(verb.name);

/** The agent's stored choices, by `<feature>.<risk>`. */
function choices(db: DatabaseSync, agent: string): Map<string, boolean> {
  const rows = coreTables(db)
    .prepare(`SELECT feature, risk, "on" FROM hub_agent_tools WHERE agent = ?`)
    .all(agent) as { feature: string; risk: Risk; on: number }[];
  return new Map(rows.map((r) => [`${r.feature}.${r.risk}`, r.on === 1]));
}

function isOn(chosen: Map<string, boolean>, agent: AgentRef, verb: Verb): boolean {
  if (verb.name === SHOWS_ONLY) return true;
  const risk = riskOf(verb);
  const feature = featureOf(verb);
  return chosen.get(`${feature}.${risk}`) ?? onByDefault(agent, feature, risk);
}

/** The verbs offered to this agent that its switches leave on. */
export function agentToolVerbs(db: DatabaseSync, agent: AgentRef, verbs: readonly Verb[]): Verb[] {
  const chosen = choices(db, agent.key);
  return offeredVerbs(verbs, agent.defaults, agent.only).filter((v) => isOn(chosen, agent, v));
}

/** Why this agent's switches refuse the verb, or undefined when they leave it on. */
export function switchRefusal(db: DatabaseSync, agent: AgentRef, verb: Verb): string | undefined {
  if (!withinCeiling(agent.only, verb)) {
    return `${verb.name} is outside what this agent may use; no switch adds it`;
  }
  if (isOn(choices(db, agent.key), agent, verb)) return undefined;
  return (
    `${verb.name} is switched off for this agent (${featureOf(verb)}, ${riskOf(verb)}); ` +
    "the user switches an agent's tools in dev-hub's Settings"
  );
}

/**
 * One agent's switches, per running feature in the registry's order. Counted
 * are the verbs it is offered that a session's tools can keep in scope
 * (scope "free" or kept to projects); a feature with none of a risk has no
 * switch for it.
 */
export function agentTools(db: DatabaseSync, agent: AgentRef, verbs: readonly Verb[]): AgentTools {
  const chosen = choices(db, agent.key);
  const counts = new Map<string, Record<Risk, number>>();
  for (const verb of offeredVerbs(verbs, agent.defaults, agent.only)) {
    const feature = featureOf(verb);
    if (verb.name === SHOWS_ONLY || !(verb.scope === "free" || keptToProjects(verb))) continue;
    const count = counts.get(feature) ?? { read: 0, write: 0 };
    count[riskOf(verb)] += 1;
    counts.set(feature, count);
  }
  const one = (feature: string, risk: Risk, verbs: number): boolean | null =>
    verbs === 0 ? null : (chosen.get(`${feature}.${risk}`) ?? onByDefault(agent, feature, risk));
  return {
    agent: agent.key,
    defaults: agent.defaults,
    writes: [...(agent.writes ?? [])],
    features: [...counts].map(([feature, n]) => ({
      feature,
      read: one(feature, "read", n.read),
      write: one(feature, "write", n.write),
    })),
  };
}

const Defaults = z
  .enum(["all", "read"])
  .describe("The agent's defaults: all (every switch on, the lead) or read (read on, write off).");
const Writes = z
  .array(z.string())
  .describe("With read defaults: the features whose write switch is on by default too.");
const Switch = z
  .boolean()
  .nullable()
  .describe("Whether the agent gets these verbs; null: the feature has none for it.");
const Item = z
  .object({
    agent: z.string().describe("The agent's key."),
    defaults: Defaults,
    writes: Writes,
    features: z
      .array(z.object({ feature: z.string(), read: Switch, write: Switch }))
      .describe("Per running feature, its read and write switch."),
  })
  .describe("One agent's tool switches.");
const AgentKey = z.string().min(1).describe("The agent's key, as hub.agents lists it.");

const USERS_ONLY = "Only the user may call it, not an agent.";
/** The group of an agent that names none: one of dev-hub's own. */
const BUILT_IN = "Built in";

/** `hub.agents`, `hub.agentTools`, `hub.agentMakeup` and `hub.setAgentTool`: the user's alone (`agents: false`). */
export function agentToolsVerbs(running: () => readonly Feature[]): Verb[] {
  async function entries(ctx: VerbContext): Promise<AgentEntry[]> {
    const found = new Map<string, AgentEntry>();
    for (const feature of running()) {
      if (!feature.agents) continue;
      try {
        for (const entry of await feature.agents(ctx))
          if (!found.has(entry.key)) found.set(entry.key, entry);
      } catch (error) {
        console.error(`feature "${feature.name}" failed to list its agents`, error);
      }
    }
    return [...found.values()];
  }
  async function entry(ctx: VerbContext, key: string): Promise<AgentEntry> {
    const found = (await entries(ctx)).find((e) => e.key === key);
    if (!found) throw new VerbFailure(`no agent "${key}"; hub.agents lists them`);
    return found;
  }
  const itemOf = (ctx: VerbContext, agent: AgentRef) => agentTools(ctx.db, agent, ctx.verbs!());

  const list = defineVerb({
    name: "hub.agents",
    risk: "read",
    agents: false,
    description:
      "Lists the dev-hub agents whose tools the user switches: the built-in ones (the lead, " +
      "project sessions...) and the others the running features offer, with title, " +
      "description, group (where it comes from) and defaults. Subagents a session runs (a " +
      "project's or the user's .claude/agents) use that session's tools and aren't listed. " +
      USERS_ONLY,
    input: z.object({}),
    output: z.object({
      agents: z
        .array(
          z.object({
            key: AgentKey,
            title: z.string().describe("Its name for people."),
            description: z.string().describe("What it is."),
            group: z
              .string()
              .describe(`Where it comes from, for people: "${BUILT_IN}" or a library's name.`),
            defaults: Defaults,
            writes: Writes,
            hasMakeup: z.boolean().describe("Whether hub.agentMakeup can show what it is made of."),
          }),
        )
        .describe("The agents: the built-in ones first, then in the running features' order."),
    }),
    run: async (_, ctx) => {
      const all = await entries(ctx);
      return {
        agents: [...all.filter((a) => !a.group), ...all.filter((a) => a.group)].map(
          ({ makeup, only: _only, ...agent }) => ({
            ...agent,
            group: agent.group ?? BUILT_IN,
            writes: [...(agent.writes ?? [])],
            hasMakeup: makeup !== undefined,
          }),
        ),
      };
    },
  });

  const makeup = defineVerb({
    name: "hub.agentMakeup",
    risk: "read",
    agents: false,
    description:
      "What one dev-hub agent (the lead, a role) is made of right now, read-only: its system " +
      "prompt as named parts in order (and whether they replace Claude Code's own prompt or " +
      "come after it), the parts of the first message dev-hub writes to it when it starts, " +
      "the exact dev-hub tools it gets after its tool switches, each with " +
      "the description and parameters it reads, the built-in tools it keeps, and its model " +
      "and effort. Answered by the feature that creates the agent, from the code that builds " +
      "its real session. To change it: hub.setAgentTool for tools, the agent's own files or " +
      `notes for the prompt. ${USERS_ONLY}`,
    input: z.object({ agent: AgentKey }),
    output: z.object({ makeup: AgentMakeup.describe("The agent's make-up.") }),
    run: async ({ agent }, ctx) => {
      const found = await entry(ctx, agent);
      if (!found.makeup) throw new VerbFailure(`${found.title} has no make-up to show`);
      const made = await found.makeup(ctx);
      const { mode } = made.prompt;
      const parts =
        mode === "append" ? [CLAUDE_CODE_PART, ...made.prompt.parts] : made.prompt.parts;
      return { makeup: { ...made, prompt: { mode, parts } } };
    },
  });

  const read = defineVerb({
    name: "hub.agentTools",
    risk: "read",
    agents: false,
    description:
      "One agent's tool switches: per running feature (and `hub`, core's own verbs), a read " +
      "and a write switch, each on, off, or null when the feature has no such verbs for it. " +
      `Approve verbs and hub.openView are never switched. ${USERS_ONLY}`,
    input: z.object({ agent: AgentKey }),
    output: z.object({ agent: Item }),
    run: async ({ agent }, ctx) => ({ agent: itemOf(ctx, await entry(ctx, agent)) }),
  });

  const write = defineVerb({
    name: "hub.setAgentTool",
    risk: "write",
    agents: false,
    description:
      "Switches one agent's read or write verbs of one feature on or off; null sets it back " +
      "to the default. No restart: a switched-off verb is refused at once, and the agent's " +
      `tools are rebuilt between turns. ${USERS_ONLY}`,
    input: z.object({
      agent: AgentKey,
      feature: z.string().min(1).describe("The feature, as hub.agentTools lists it."),
      risk: z.enum(["read", "write"]).describe("Which of its switches."),
      on: z.boolean().nullable().describe("true on, false off, null back to the default."),
    }),
    output: z.object({ agent: Item }),
    // An agent may propose a switch (settings.propose, ADR 0016); turning one on widens.
    proposable: {
      setting: ({ agent, feature, risk }) => `hub.agentTool:${agent}:${feature}:${risk}`,
      describe: async ({ agent, feature, risk, on }, ctx) => {
        const found = await entry(ctx, agent);
        const now = itemOf(ctx, found).features.find((f) => f.feature === feature)?.[risk];
        if (now === null || now === undefined) {
          throw new VerbFailure(`${agent} has no ${risk} verbs of "${feature}" to switch`);
        }
        const next = on ?? onByDefault(found, feature, risk);
        const word = (v: boolean) => (v ? "on" : "off");
        return {
          title: `${found.title}: tool switches`,
          fields: [
            {
              label: `${feature} ${risk}`,
              current:
                word(now) + (choices(ctx.db, agent).has(`${feature}.${risk}`) ? "" : " (default)"),
              // Set to its default, a switch's row goes (as run does): it reads as the default.
              proposed:
                word(next) + (next === onByDefault(found, feature, risk) ? " (default)" : ""),
              widens: next && !now,
              // Another agent's switches are the person's to see (hub.agentTools is theirs).
              private: true,
            },
          ],
        };
      },
    },
    run: async ({ agent, feature, risk, on }, ctx) => {
      const found = await entry(ctx, agent);
      const db = coreTables(ctx.db);
      if (on === null || on === onByDefault(found, feature, risk)) {
        db.prepare("DELETE FROM hub_agent_tools WHERE agent = ? AND feature = ? AND risk = ?").run(
          agent,
          feature,
          risk,
        );
      } else {
        const now = itemOf(ctx, found).features.find((f) => f.feature === feature)?.[risk];
        if (now === null || now === undefined) {
          throw new VerbFailure(`${agent} has no ${risk} verbs of "${feature}" to switch`);
        }
        db.prepare(
          `INSERT INTO hub_agent_tools (agent, feature, risk, "on") VALUES (?, ?, ?, ?)
           ON CONFLICT (agent, feature, risk) DO UPDATE SET "on" = excluded."on"`,
        ).run(agent, feature, risk, on ? 1 : 0);
      }
      const item = itemOf(ctx, found);
      const event: AgentToolsEvent = { type: "hub.agentToolsChanged", agent: item };
      ctx.emit(event);
      return { agent: item };
    },
  });

  return [list, read, makeup, write];
}
