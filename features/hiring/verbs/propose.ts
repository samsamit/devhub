import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { checkAgent } from "../candidate.ts";
import { Candidate, Destination } from "../contract.ts";
import { candidateIn, emit, hiringNow, waiting } from "../hiring.ts";
import { isRecruiter, send } from "../recruiter.ts";
import { createHiringStore } from "../store.ts";

const content = z
  .string()
  .min(1)
  .describe(
    "The whole agent file: YAML frontmatter between --- lines (name, description, and model, " +
      "effort, systemPrompt, tools, permissionMode, hooks, mcpServers or skills as wanted), " +
      "then the prompt in markdown. harness.read's content of a draft passes as it is.",
  );
const reason = z
  .string()
  .min(1)
  .max(2000)
  .describe("Why the agent should be hired: what it does that the team is missing.");

/** What an agent gets back for a candidate it proposed or revised: not the file it sent. */
const short = ({ id, name, status, revision }: Candidate) => ({ id, name, status, revision });

export const propose = defineVerb({
  name: "hiring.propose",
  scope: { project: "projectId" },
  risk: "write",
  description:
    "Proposes an agent for the person to hire: a candidate. Writes no file: the candidate " +
    "waits, inert and loaded by no session, until the person hires it (hiring.hire, theirs " +
    "alone) into dev-hub's library or the project's personal library, or declines it, in " +
    "which case their reason comes back to you as a message. Fields that widen what agents " +
    "may do (tools, permissionMode, hooks, mcpServers, skills, any other besides name, " +
    "description, model, effort, systemPrompt and color) are called out to the person, who " +
    "may drop them. A name already in the destination proposes a change to that agent, shown " +
    "to the person as a diff. One waiting candidate per name: revise it with hiring.update. " +
    "The chat shows the person the candidate with Hire, Review and Decline. Agents get " +
    "back { id, name, status, revision } (status waiting), not the file they sent; the UI " +
    "and the CLI get the candidate.",
  input: z.object({
    projectId: z
      .string()
      .min(1)
      .describe(
        "The project it is proposed for; a hire to the personal library goes to this one's.",
      ),
    content,
    reason,
    to: Destination.optional().describe(
      "Where you suggest it goes: library (default, every project) or personal (this " +
        "project's sessions only). The person chooses at hire.",
    ),
    requestId: z
      .string()
      .min(1)
      .optional()
      .describe(
        "The recruiter's only: the brief it answers (hiring.requests), in this project; its " +
          "requester hears.",
      ),
  }),
  output: z.object({ candidate: Candidate.describe("The candidate, waiting.") }),
  agentReply: ({ candidate }) => short(candidate),
  run: async ({ projectId, content, reason, to, requestId }, ctx) => {
    const parsed = checkAgent(content);
    if ("problem" in parsed) throw new VerbFailure(`not proposed: ${parsed.problem}`);
    const name = parsed.frontmatter.name as string;
    const store = createHiringStore(ctx.db);
    if (requestId && !isRecruiter(ctx)) {
      throw new VerbFailure("only the recruiter answers a brief; leave requestId out");
    }
    const brief = requestId ? store.request(requestId) : null;
    if (requestId && (!brief || brief.projectId !== projectId)) {
      throw new VerbFailure(`there is no brief "${requestId}" in project ${projectId}`);
    }
    if (brief && brief.status !== "open") {
      throw new VerbFailure(
        `the brief ${brief.id} is ${brief.status} already` +
          (brief.candidateId
            ? ` (candidate ${brief.candidateId}; revise it with hiring.update)`
            : ""),
      );
    }
    const other = store.waitingNamed(name);
    if (other) {
      throw new VerbFailure(
        other.projectId === projectId
          ? `a candidate named ${name} is waiting already (${other.id}); revise it with hiring.update`
          : `a candidate named ${name} is waiting already, in another project`,
      );
    }
    const candidate = store.create({
      projectId,
      name,
      content,
      reason,
      to: to ?? "library",
      proposedBy: ctx.caller === "agent" ? "agent" : "user",
      proposerSession: ctx.session ?? null,
      requestId: brief?.id ?? null,
    });
    emit(ctx, { type: "hiring.upserted", candidate });
    if (brief) {
      const moved = store.setRequest(brief.id, "proposed", candidate.id);
      if (moved) emit(ctx, { type: "hiring.requestUpserted", request: moved });
      if (brief.requesterSession && brief.requesterSession !== ctx.session) {
        await send(
          ctx,
          brief.requesterSession,
          `[hiring] For your brief ${brief.id}, the recruiter proposed "${name}" ` +
            `(${candidate.id}); it waits for the person.`,
        );
      }
    }
    return { candidate };
  },
});

export const update = defineVerb({
  name: "hiring.update",
  scope: { project: "projectId" },
  risk: "write",
  description:
    "Revises a waiting candidate: its file, reason or suggested destination. The name stays. " +
    "Each revision bumps its revision number, and a hire the person started on an earlier " +
    "one is refused, so they always hire what they saw. `note` says what you changed and why: " +
    "the candidate keeps it with the revision, for the person. Agents get back { id, " +
    "name, status, revision }; the UI and the CLI get the candidate.",
  input: z.object({
    projectId: z.string().min(1).describe("The candidate's project."),
    candidateId: z.string().min(1).describe("The waiting candidate (hiring.list)."),
    content: content.optional(),
    reason: reason.optional(),
    to: Destination.optional(),
    note: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .describe('What you changed and why, in a line or two, e.g. "Dropped Bash: it only edits."'),
  }),
  output: z.object({ candidate: Candidate.describe("The candidate, revised.") }),
  agentReply: ({ candidate }) => short(candidate),
  run: async ({ projectId, candidateId, content, reason, to, note }, ctx) => {
    const store = createHiringStore(ctx.db);
    const before = candidateIn(store, projectId, candidateId);
    waiting(before);
    hiringNow.refuse(candidateId);
    if (content !== undefined) {
      const parsed = checkAgent(content);
      if ("problem" in parsed) throw new VerbFailure(`not revised: ${parsed.problem}`);
      if (parsed.frontmatter.name !== before.name) {
        throw new VerbFailure(
          `a candidate keeps its name (${before.name}); propose another for a new name`,
        );
      }
    }
    if (content === undefined && reason === undefined && to === undefined) {
      throw new VerbFailure("nothing to revise: give content, reason or to");
    }
    const candidate = store.revise(candidateId, before.revision, { content, reason, to, note });
    if (!candidate) {
      throw new VerbFailure(`the candidate ${before.name} changed meanwhile; try again`);
    }
    emit(ctx, { type: "hiring.upserted", candidate });
    return { candidate };
  },
});
