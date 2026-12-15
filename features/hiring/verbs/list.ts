import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { Candidate, CandidateStatus, Destination } from "../contract.ts";
import { candidateIn, targetOf } from "../hiring.ts";
import { createHiringStore } from "../store.ts";

export const list = defineVerb({
  name: "hiring.list",
  scope: { project: "projectId" },
  risk: "read",
  description:
    "Candidates for hire, newest first: waiting for the person, hired (with the name " +
    "sessions load it by) or declined (with the person's reason). Each with its file, " +
    "reason, destination, revision and the fields it asks for. Reads only.",
  input: z.object({
    projectId: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Only this project's candidates; left out, every project's (a session's tools must " +
          "name a project it may see).",
      ),
    status: CandidateStatus.optional().describe("Only candidates in this status."),
  }),
  output: z.object({ candidates: z.array(Candidate).describe("Newest first.") }),
  run: async ({ projectId, status }, ctx) => ({
    candidates: createHiringStore(ctx.db).list({ projectId, status }),
  }),
});

export const get = defineVerb({
  name: "hiring.get",
  scope: { project: "projectId" },
  risk: "read",
  description:
    "One candidate, with `current`: the agent file of the same name already at its " +
    "destination (a hire would change that agent), or null for a new agent. Reads only.",
  input: z.object({
    projectId: z.string().min(1).describe("The candidate's project."),
    candidateId: z.string().min(1).describe("The candidate (hiring.list)."),
    to: Destination.optional().describe(
      "Look at this destination instead of the candidate's suggested one.",
    ),
  }),
  output: z.object({
    candidate: Candidate.describe("The candidate."),
    current: z
      .object({
        path: z.string().describe("The agent file a hire would replace."),
        content: z.string().describe("Its text now."),
      })
      .nullable()
      .describe("The file already at the destination; null when the agent is new there."),
    problem: z
      .string()
      .nullable()
      .describe("Why the destination can't be read now (e.g. the library is off)."),
  }),
  run: async ({ projectId, candidateId, to }, ctx) => {
    const candidate = candidateIn(createHiringStore(ctx.db), projectId, candidateId);
    try {
      const target = await targetOf(ctx, projectId, candidate.name, to ?? candidate.to);
      return { candidate, current: target.file, problem: null };
    } catch (error) {
      const problem = error instanceof Error ? error.message : String(error);
      return { candidate, current: null, problem };
    }
  },
});
