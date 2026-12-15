import { AgentTool, BuiltInTools, defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { BoundVerb, Contact, Effort, SessionProfile, SessionRole } from "../chat.ts";
import type { HostOf } from "../host.ts";

// It shows prompts and every tool description, whoever the session belongs to, and
// features call it for the user's "what is this agent" page: the user's alone.

export const makeup = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.makeup",
    agents: false,
    risk: "read",
    description:
      "What a session is made of, without starting anything: the system prompt text it is " +
      "launched with (appended to Claude Code's own, or replacing it), the dev-hub tools its " +
      "`devhub` server serves (each with the description and parameters the model reads, " +
      "after tool switches and bound verbs), the built-in tools it keeps, and its model and " +
      "effort. Built by the code a launch runs. Name a session to read its stored profile, " +
      "role, bound verbs, model and effort; give a profile or role to see what a session " +
      "started that way would get; given fields replace the stored ones. For features that " +
      "show what their agent is (hub.agentMakeup). Only the user may call it, never an agent.",
    input: z.object({
      sessionId: z
        .string()
        .min(1)
        .optional()
        .describe("A dev-hub session whose stored settings are the starting point."),
      profile: SessionProfile.optional().describe("Describe a session with this profile."),
      role: SessionRole.optional().describe("Describe a session started as this role."),
      boundVerbs: z
        .array(BoundVerb)
        .optional()
        .describe("Verbs bound into its tools; their bound fields are left out of the tools."),
      model: z.string().min(1).nullable().optional().describe("Its model; null: the default."),
      effort: Effort.nullable().optional().describe("Its reasoning effort; null: the default."),
      contact: Contact.optional().describe(
        "How it may reach the person; permissions takes AskUserQuestion off. Omitted: stored or all.",
      ),
    }),
    output: z.object({
      systemPrompt: z
        .object({
          mode: z
            .enum(["append", "replace"])
            .describe("append: after Claude Code's own prompt; replace: the whole prompt."),
          text: z.string().describe("The text dev-hub passes; empty when it adds nothing."),
        })
        .describe("The system prompt the session is launched with."),
      tools: z.array(AgentTool).describe("Its dev-hub tools, in the order they are served."),
      builtIn: BuiltInTools.describe("The built-in tools it keeps."),
      model: z.string().nullable().describe("Its model; null: the user's default."),
      effort: z.string().nullable().describe("Its reasoning effort; null: the model's default."),
    }),
    run: async (input, ctx) => hostOf(ctx).makeup(input),
  });
