import { join } from "node:path";
import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { checkAgent, dropFields } from "../candidate.ts";
import { Candidate, Destination } from "../contract.ts";
import {
  call,
  candidateIn,
  emit,
  hiringNow,
  inClaudeFolder,
  targetOf,
  tellDecided,
  waiting,
} from "../hiring.ts";
import { createHiringStore } from "../store.ts";

export const hire = defineVerb({
  name: "hiring.hire",
  scope: { project: "projectId" },
  // Writing an agent file every session may load, with what it asks for, is the person's grant.
  risk: "approve",
  description:
    "The person's hire of a waiting candidate: writes it as an agent file into dev-hub's " +
    "library (every project's sessions) or the project's personal library (that project's " +
    "only), never into a .claude folder, and marks it hired. The person may edit the file " +
    "(its name stays) and drop fields it asks for. For an agent already there, replaces that " +
    "file, refused when it changed since the person saw it. Agents can't call it.",
  input: z.object({
    projectId: z.string().min(1).describe("The candidate's project."),
    candidateId: z.string().min(1).describe("The waiting candidate."),
    revision: z
      .number()
      .int()
      .describe("The revision the person reviewed; refused when the candidate changed since."),
    to: Destination.optional().describe("Where it goes; the candidate's suggestion by default."),
    content: z
      .string()
      .min(1)
      .optional()
      .describe("The person's edit of the file; the candidate's own when left out."),
    drop: z
      .array(z.string().min(1))
      .optional()
      .describe("Frontmatter fields to leave out of the hired file."),
    replacing: z
      .string()
      .optional()
      .describe(
        "For a change: the text of the agent file already at the destination, as the person " +
          "saw it (hiring.get's current). Required when that file exists.",
      ),
  }),
  output: z.object({ candidate: Candidate.describe("The candidate, hired.") }),
  run: async (input, ctx) => {
    // Held for the whole hire: a second hire, an update or a decline meanwhile is refused.
    if (!hiringNow.claim(input.candidateId)) {
      throw new VerbFailure("the candidate is being hired already");
    }
    try {
      const store = createHiringStore(ctx.db);
      const candidate = candidateIn(store, input.projectId, input.candidateId);
      waiting(candidate);
      if (candidate.revision !== input.revision) {
        throw new VerbFailure(
          `the candidate ${candidate.name} changed since you reviewed it (revision ` +
            `${candidate.revision}, not ${input.revision}); review it again`,
        );
      }
      const content = dropFields(input.content ?? candidate.content, input.drop ?? []);
      const parsed = checkAgent(content);
      if ("problem" in parsed) throw new VerbFailure(`not hired: ${parsed.problem}`);
      if (parsed.frontmatter.name !== candidate.name) {
        throw new VerbFailure(`the hired file keeps the candidate's name, ${candidate.name}`);
      }
      const kept = (input.drop ?? []).filter((field) => field in parsed.frontmatter);
      if (kept.length > 0) {
        throw new VerbFailure(`not hired: ${kept.join(", ")} would still be in the file`);
      }
      const to = input.to ?? candidate.to;
      const target = await targetOf(ctx, input.projectId, candidate.name, to);
      const path = target.file?.path ?? join(target.plugin.path, "agents", `${candidate.name}.md`);
      if (inClaudeFolder(path)) {
        throw new VerbFailure(`${path} is inside a .claude folder; a hire never goes there`);
      }
      if (target.file) {
        if (input.replacing === undefined) {
          throw new VerbFailure(
            `${target.plugin.name}:${candidate.name} exists at ${target.file.path}: this hire ` +
              "changes it; review the change (hiring.get) and pass the text you saw as replacing",
          );
        }
        await call(ctx, "harness.write", {
          projectId: input.projectId,
          path: target.file.path,
          content,
          previous: input.replacing,
        });
      } else {
        await call(ctx, "harness.create", {
          projectId: input.projectId,
          kind: "agent",
          scope: to,
          name: candidate.name,
          content,
        });
      }
      const hired = store.hired(candidate.id, candidate.revision, {
        content,
        to,
        hiredAs: `${target.plugin.name}:${candidate.name}`,
      });
      if (!hired) throw new VerbFailure(`the candidate ${candidate.name} changed during the hire`);
      emit(ctx, { type: "hiring.upserted", candidate: hired });
      await tellDecided(
        ctx,
        store,
        hired,
        `[hiring] The person hired "${hired.name}" (${hired.id}) as ${hired.hiredAs}.`,
      );
      return { candidate: hired };
    } finally {
      hiringNow.release(input.candidateId);
    }
  },
});
