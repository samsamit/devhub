import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { ACTION_INFO, KIND_INFO, LIMITS, PLACEHOLDERS, PRESETS, classOf } from "../catalogue.ts";
import { ACTION_CLASS, KINDS } from "../contract.ts";
import { mustNameProject, projectId } from "../triggers.ts";
import { projectEnv } from "../env.ts";
import { subjectsFor } from "../validate.ts";

const Subject = z.object({
  name: z.string().describe("What a condition names: `on`."),
  label: z.string().describe("What people call it."),
  type: z.string().describe("enum, choice, text, link or presence; it decides the operators."),
  values: z.array(z.string()).optional().describe("For an enum or choice: the values it takes."),
});

export const catalogue = defineVerb({
  name: "triggers.catalogue",
  scope: { project: "projectId" },
  risk: "read",
  description:
    "What a trigger can be made of: the item kinds with the subjects conditions may name in " +
    "a project (a project's states, fields and the previous.state and previous.category of " +
    "its tickets; all-projects triggers get only category, sessions and previous.category; a session's status, who, mode, ticket, ticket.category, archived and previous.status), " +
    "the actions with their class (safe tells someone, changes can be undone, yours only the " +
    "user switches on), the placeholders texts may use, the limits, and presets to start " +
    "from. Read it before triggers.create. Reads only.",
  input: z.object({
    projectId: projectId
      .optional()
      .describe(
        "The project whose subjects to list; null or left out: those every project shares.",
      ),
  }),
  output: z.object({
    kinds: z
      .array(
        z.object({
          kind: z.string().describe("The item kind."),
          label: z.string().describe("What people call it."),
          description: z.string().describe("What it is and when it is looked at again."),
          subjects: z
            .array(Subject)
            .describe("What conditions may name, in the project asked for."),
          placeholders: z
            .array(
              z.object({
                name: z.string(),
                description: z.string(),
                agentWritable: z
                  .boolean()
                  .optional()
                  .describe("Text an agent can write: a risk in a looser-mode job's prompt."),
              }),
            )
            .describe("The names a text may put in braces, e.g. {ticket.key}."),
        }),
      )
      .describe("The item kinds."),
    actions: z
      .array(
        z.object({
          type: z.string().describe("The action's type."),
          label: z.string().describe("What people call it."),
          class: z.enum(["safe", "changes", "yours"]).describe("Who may switch it on."),
          description: z.string().describe("What it does."),
          options: z.string().describe("Its options."),
        }),
      )
      .describe("The actions this version has."),
    states: z
      .array(z.string())
      .describe("The project's ticket states, in order, for moveTicket; none without a project."),
    presets: z
      .array(
        z.object({
          id: z.string().describe("The preset's id."),
          name: z.string().describe("What it does, as a sentence."),
          description: z.string().describe("The rule in words."),
          draft: z
            .record(z.string(), z.unknown())
            .describe("kind, conditions, heldForMin and actions to pass to triggers.create."),
        }),
      )
      .describe("Starting points; each is created off."),
    limits: z
      .object({
        maxHeldForMin: z.number().describe("The longest held-for time, in minutes."),
        runsPerHour: z.number().describe("A trigger's runs in a rolling hour, at most."),
        actionsPerHour: z.number().describe("All triggers' actions together in a rolling hour."),
      })
      .describe("The pacing limits (a run over one waits for the next window)."),
  }),
  run: async ({ projectId }, ctx) => {
    mustNameProject(ctx, projectId);
    return {
      kinds: await Promise.all(
        KINDS.map(async (kind) => ({
          kind,
          ...KIND_INFO[kind],
          subjects: (await subjectsFor(ctx, projectId ?? null, kind)).map((s) => ({
            name: s.name,
            label: s.label ?? s.name,
            type: s.type,
            ...(s.values ? { values: s.values } : {}),
          })),
          placeholders: PLACEHOLDERS[kind],
        })),
      ),
      actions: Object.entries(ACTION_INFO).map(([type, info]) => ({
        type,
        ...info,
        class: classOf(type as keyof typeof ACTION_CLASS),
      })),
      states: projectId
        ? (await projectEnv(ctx, projectId)).structure.states.map((s) => s.name)
        : [],
      presets: PRESETS.map(({ id, name, description, ...draft }) => ({
        id,
        name,
        description,
        draft,
      })),
      limits: LIMITS,
    };
  },
});
