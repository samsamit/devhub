import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { Proposal, Status } from "../contract.ts";
import {
  forCaller,
  asOfNow,
  proposableVerbs,
  proposalIn,
  storeOf,
  type SettingsRuntime,
} from "../proposals.ts";

const Proposable = z.object({
  verb: z.string().describe("The verb's name, as a call's verb."),
  description: z.string().describe("What it does, as its feature describes it."),
  input: z.record(z.string(), z.unknown()).describe("Its input's JSON schema: a call's input."),
});

export const proposable = defineVerb({
  name: "settings.proposable",
  scope: "free",
  risk: "read",
  description:
    "The verbs a proposal (settings.propose) may call: settings only the person may make, " +
    "each with its description and input JSON schema, which you can't call yourself. Reads only.",
  input: z.object({}),
  output: z.object({ verbs: z.array(Proposable).describe("Every proposable verb running now.") }),
  run: async (_input, ctx) => ({
    verbs: proposableVerbs(ctx).map((v) => {
      let input: Record<string, unknown> = {};
      try {
        input = z.toJSONSchema(v.input, { io: "input", unrepresentable: "any" }) as Record<
          string,
          unknown
        >;
      } catch {
        // A schema JSON can't say stays open; the verb still checks the call.
      }
      return { verb: v.name, description: v.description, input };
    }),
  }),
});

export const proposals = (rt: SettingsRuntime) =>
  defineVerb({
    name: "settings.proposals",
    scope: { project: "projectId" },
    risk: "read",
    description:
      "Setting proposals, newest first, optionally by status (waiting, approved, declined, " +
      "withdrawn, expired, superseded), with what each changes, the person's decline reason " +
      "and an approval's result per call. Without projectId, every project's (a session's " +
      "tools must name a project they may see). Reads only.",
    input: z.object({
      projectId: z.string().min(1).optional().describe("Only this project's proposals."),
      status: Status.optional().describe("Only proposals in this state."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(1000)
        .optional()
        .describe(
          "At most this many decided ones, newest first (default 200); every waiting one comes.",
        ),
    }),
    output: z.object({ proposals: z.array(Proposal).describe("The proposals, newest first.") }),
    // Reads only: a proposal whose time is up reads expired; the sweep stores it.
    run: async (input, ctx) => {
      const status = input.status;
      const all = storeOf(ctx)
        .list({ projectId: input.projectId })
        .map((p) => asOfNow(rt, p))
        .filter((p) => !status || p.status === status);
      let decided = input.limit ?? 200;
      const kept = all.filter((p) => p.status === "waiting" || decided-- > 0);
      return { proposals: kept.map((p) => forCaller(ctx, p)) };
    },
  });

export const proposal = (rt: SettingsRuntime) =>
  defineVerb({
    name: "settings.proposal",
    scope: { project: "projectId" },
    risk: "read",
    description: "One setting proposal by id, as settings.proposals gives it. Reads only.",
    input: z.object({
      projectId: z.string().min(1).describe("The proposal's project."),
      proposalId: z.string().min(1).describe("The proposal."),
    }),
    output: z.object({ proposal: Proposal.describe("The proposal.") }),
    run: async (input, ctx) => ({
      proposal: forCaller(
        ctx,
        asOfNow(rt, proposalIn(storeOf(ctx), input.projectId, input.proposalId)),
      ),
    }),
  });
