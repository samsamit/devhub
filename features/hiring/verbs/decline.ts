import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { Candidate } from "../contract.ts";
import { candidateIn, emit, hiringNow, tellDecided, waiting } from "../hiring.ts";
import { createHiringStore } from "../store.ts";

export const decline = defineVerb({
  name: "hiring.decline",
  scope: { project: "projectId" },
  risk: "write",
  // Declining is the person's answer to an agent's proposal, as rooms.decline is.
  agents: false,
  description:
    "The person declines a waiting candidate, with an optional reason. Writes no file. The " +
    "reason stays on the candidate and goes as a message to the session that proposed it, the " +
    "one that asked for it and the recruiter; the candidate's thread ends. " +
    "Agents can't call it.",
  input: z.object({
    projectId: z.string().min(1).describe("The candidate's project."),
    candidateId: z.string().min(1).describe("The waiting candidate."),
    reason: z.string().max(2000).optional().describe("Why, for the agent that proposed it."),
  }),
  output: z.object({ candidate: Candidate.describe("The candidate, declined.") }),
  run: async ({ projectId, candidateId, reason }, ctx) => {
    const store = createHiringStore(ctx.db);
    waiting(candidateIn(store, projectId, candidateId));
    hiringNow.refuse(candidateId);
    const why = reason?.trim() ? reason.trim() : null;
    const candidate = store.declined(candidateId, why);
    if (!candidate) throw new VerbFailure("the candidate is no longer waiting");
    emit(ctx, { type: "hiring.upserted", candidate });
    const text =
      `[hiring] The person declined the candidate "${candidate.name}" (${candidate.id})` +
      (why ? `: ${why}` : ", without a reason.");
    await tellDecided(ctx, store, candidate, text);
    return { candidate };
  },
});
